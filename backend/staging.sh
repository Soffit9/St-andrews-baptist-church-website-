#!/bin/bash
# ---------------------------------------------------------------------------
# St. Andrews Baptist Church — run a throwaway staging copy
#
# Puts a NEW version of the site on port 5001 with its OWN copy of the
# content, so you can click through it on a real URL before letting it
# anywhere near the live site. Then a Cloudflare quick tunnel gives you a
# link you can open on your phone.
#
# The live site keeps running on port 5000 throughout and is never written
# to. The script refuses to start if it would end up pointing at the live
# content, which is the one mistake that would actually matter.
#
# How you'd use it:
#
#   1. Upload the new zip to GitHub (uploading deploys nothing)
#   2. On the Pi, clone a SECOND copy of the repo:
#        cd /home/church
#        sudo -u church git clone <your repo url> sabc-staging
#   3. Run this script from that second copy:
#        sudo /home/church/sabc-staging/backend/staging.sh
#   4. In another terminal, open the tunnel it tells you to open
#   5. Look at it. When you're happy, stop it and update the real site.
#
# Run:  sudo /home/church/sabc-staging/backend/staging.sh
#       sudo /home/church/sabc-staging/backend/staging.sh --stop
# ---------------------------------------------------------------------------
set -uo pipefail

LIVE_DIR="/home/church/st-andrews-baptist-church-website-"
STAGING_PORT=5001
RUN_AS="church"

# Where this script lives — that is the staging copy, whatever it's called.
STAGING_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGING_BACKEND="$STAGING_DIR/backend"
PIDFILE="$STAGING_BACKEND/.staging.pid"
LOGFILE="$STAGING_BACKEND/.staging.log"

log()  { echo "[$(date '+%H:%M:%S')] $*"; }
fail() { echo; echo "FAILED: $*" >&2; exit 1; }

# --- Stop mode --------------------------------------------------------------
if [ "${1:-}" = "--stop" ]; then
    if [ -f "$PIDFILE" ]; then
        PID="$(cat "$PIDFILE")"
        if kill -0 "$PID" 2>/dev/null; then
            kill "$PID" 2>/dev/null
            sleep 1
            kill -9 "$PID" 2>/dev/null
            log "Stopped the staging site (was pid $PID)."
        else
            log "Nothing running under pid $PID."
        fi
        rm -f "$PIDFILE"
    else
        log "No staging site appears to be running."
    fi
    echo
    echo "The live site was never touched. To remove the staging copy entirely:"
    echo "  sudo rm -rf $STAGING_DIR"
    exit 0
fi

[ "$(id -u)" -eq 0 ] || fail "Run this with sudo."

echo
echo "============================================================"
echo "  Staging copy"
echo "  from:  $STAGING_DIR"
echo "  live:  $LIVE_DIR  (left alone)"
echo "============================================================"
echo

# --- The check that matters -------------------------------------------------
# If this is the live directory, everything below would overwrite the real
# site's settings and then serve the real content on a second port. Stop.
LIVE_REAL="$(cd "$LIVE_DIR" 2>/dev/null && pwd || echo "__no_live__")"
if [ "$STAGING_DIR" = "$LIVE_REAL" ]; then
    fail "This IS the live site directory.
       Clone a second copy and run the script from there:
         cd /home/church
         sudo -u church git clone <repo url> sabc-staging
         sudo /home/church/sabc-staging/backend/staging.sh"
fi
[ -d "$LIVE_DIR" ] || fail "Can't find the live site at $LIVE_DIR — nothing to copy content from."
[ -f "$STAGING_BACKEND/app.py" ] || fail "No app.py in $STAGING_BACKEND. Is this a full copy of the site?"

# --- Already running? -------------------------------------------------------
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    fail "A staging site is already running (pid $(cat "$PIDFILE")).
       Stop it first:  sudo $0 --stop"
fi
if ss -ltn 2>/dev/null | grep -q ":$STAGING_PORT "; then
    fail "Something is already listening on port $STAGING_PORT."
fi

# --- Copy the content across ------------------------------------------------
# A COPY, so anything you change while testing is thrown away with the
# staging folder and never reaches the real site.
log "Copying the live content into the staging copy"
rm -rf "$STAGING_BACKEND/data"
if [ -d "$LIVE_DIR/backend/data" ]; then
    cp -r "$LIVE_DIR/backend/data" "$STAGING_BACKEND/data" || fail "Could not copy the content."
    log "  content:     $(find "$STAGING_BACKEND/data" -type f | wc -l) files"
else
    mkdir -p "$STAGING_BACKEND/data"
    log "  content:     none on the live site yet, starting empty"
fi

# The photos, so staging looks like the real site rather than an empty shell.
rm -rf "$STAGING_BACKEND/uploads"
if [ -d "$LIVE_DIR/backend/uploads" ]; then
    cp -r "$LIVE_DIR/backend/uploads" "$STAGING_BACKEND/uploads"
    log "  photos:      $(find "$STAGING_BACKEND/uploads" -type f | wc -l) files"
fi

for f in credentials.json admins.local.json; do
    if [ -f "$LIVE_DIR/backend/$f" ]; then
        cp "$LIVE_DIR/backend/$f" "$STAGING_BACKEND/$f"
        log "  $f copied, so you can sign in as yourself"
    fi
done

# --- Its own settings -------------------------------------------------------
# A different secret_key on purpose: it means a staging session is not a
# live session, so testing here can never leave you logged in there.
log "Writing staging settings (its own secret, so sessions don't cross over)"
"$LIVE_DIR/backend/venv/bin/python" - "$LIVE_DIR/backend/config.json" \
                                      "$STAGING_BACKEND/config.json" <<'PY'
import json, secrets, sys
live_path, staging_path = sys.argv[1], sys.argv[2]
try:
    cfg = json.load(open(live_path))
except Exception:
    cfg = {}
cfg["secret_key"] = secrets.token_hex(32)      # NOT the live one
cfg["cookie_secure"] = True                     # the tunnel is https
cfg.pop("ai_api_key", None)                     # don't spend money while testing
staging = dict(cfg)
staging["is_staging"] = True
json.dump(staging, open(staging_path, "w"), indent=2)
print("    kept the shared password, dropped the AI key, new session secret")
PY
[ -f "$STAGING_BACKEND/config.json" ] || fail "Could not write the staging settings."

chown -R "$RUN_AS:$RUN_AS" "$STAGING_DIR" 2>/dev/null
chmod 600 "$STAGING_BACKEND/config.json" 2>/dev/null
for f in credentials.json admins.local.json; do
    [ -f "$STAGING_BACKEND/$f" ] && chmod 600 "$STAGING_BACKEND/$f"
done

# --- Mark every page, so you can't mistake it for the live site -------------
# Only the tab title and a small corner badge: enough to be obvious, not
# enough to change the layout you're here to look at.
log "Marking the pages as staging"
MARKED=0
for page in "$STAGING_DIR"/*.html "$STAGING_DIR"/admin/*.html; do
    [ -f "$page" ] || continue
    grep -q "sabc-staging-badge" "$page" && continue
    # noindex matters more than it looks. A staging copy on a stable
    # subdomain is a second site with the same words on it, and Google
    # will happily index it and then treat the two as duplicates of each
    # other. This tells it not to look.
    sed -i 's|<title>|<meta name="robots" content="noindex, nofollow"><title>[STAGING] |' "$page"
    sed -i 's|</body>|<div id="sabc-staging-badge" style="position:fixed;right:10px;bottom:10px;z-index:9999;background:#a62929;color:#fff;font:700 11px -apple-system,Arial,sans-serif;letter-spacing:.08em;padding:6px 10px;border-radius:6px;opacity:.92;pointer-events:none">STAGING \&mdash; NOT LIVE</div></body>|' "$page"
    MARKED=$((MARKED+1))
done
log "  marked $MARKED pages"

# --- Start it ---------------------------------------------------------------
log "Starting the staging site on port $STAGING_PORT"
cd "$STAGING_BACKEND" || fail "Could not enter $STAGING_BACKEND"
sudo -u "$RUN_AS" nohup "$LIVE_DIR/backend/venv/bin/gunicorn" \
     -w 1 --threads 4 -b "127.0.0.1:$STAGING_PORT" app:app \
     > "$LOGFILE" 2>&1 &
echo $! > "$PIDFILE"
sleep 4

if ! curl -fsS "http://127.0.0.1:$STAGING_PORT/api/version" >/dev/null 2>&1; then
    echo
    log "It did not come up. The last few lines of its log:"
    tail -20 "$LOGFILE" | sed 's/^/     /'
    rm -f "$PIDFILE"
    fail "Staging site would not start. The live site is unaffected."
fi

VERSION="$(curl -fsS "http://127.0.0.1:$STAGING_PORT/api/version" 2>/dev/null)"
LIVE_VERSION="$(curl -fsS "http://127.0.0.1:5000/api/version" 2>/dev/null || echo '(not answering)')"

echo
echo "============================================================"
log "Staging is up."
echo
echo "  staging:  $VERSION   on port $STAGING_PORT"
echo "  live:     $LIVE_VERSION   on port 5000, untouched"
echo
echo "Now open a link to it, in a SECOND terminal:"
echo
echo "    cloudflared tunnel --url http://localhost:$STAGING_PORT"
echo
echo "That prints a https://....trycloudflare.com address. Open it on your"
echo "phone. Every page will say STAGING in the corner and in the tab title."
echo
echo "That address is public while the tunnel is open, so close it when you're"
echo "done rather than leaving it running."
echo
echo "When you've finished:"
echo "    Ctrl+C the tunnel, then"
echo "    sudo $0 --stop"
echo
echo "Anything you edit in staging is thrown away. To push the same version"
echo "to the real site afterwards:"
echo "    cd $LIVE_DIR && git pull && sudo systemctl restart sabc-backend"
echo "============================================================"
exit 0
