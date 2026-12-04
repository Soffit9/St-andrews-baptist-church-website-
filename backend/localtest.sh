#!/bin/bash
# ---------------------------------------------------------------------------
# Run the whole site on your own computer, for testing.
#
# This is the one to use on a laptop or desktop. staging.sh is for the Pi —
# it expects to find the live site to copy content from, and refuses
# without it.
#
# What you get: the site on a local port, with its own empty content, the
# real Content-Security-Policy, a TEST COPY badge in the corner, and every
# page marked "do not index". Then one cloudflared command gives you a
# public link you can open on your phone.
#
# Nothing here touches the church's Pi or the live site. They are different
# machines; this script has no way to reach them.
#
#   bash backend/localtest.sh            # start it
#   bash backend/localtest.sh --stop     # stop it
#   bash backend/localtest.sh --reset    # throw away the test content
#
# First run takes a couple of minutes (it makes a virtualenv and installs
# Flask and Pillow). After that it is a few seconds.
# ---------------------------------------------------------------------------
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND="$ROOT/backend"
PORT="${SABC_PORT:-8080}"
API_PORT="${SABC_API_PORT:-5000}"
PIDFILE="$BACKEND/.localtest.pids"
LOGDIR="$BACKEND/.localtest-logs"

cd "$ROOT" || exit 1

log()  { echo "[$(date '+%H:%M:%S')] $*"; }
fail() { echo; echo "FAILED: $*" >&2; exit 1; }

# --phone opens it to the local network so a phone on the same wifi can
# reach it. Nothing goes on the internet: it is your router handing one
# device on your own network to another. The backend stays on loopback.
PHONE=0
if [ "${1:-}" = "--phone" ]; then
    PHONE=1
    export SABC_BIND=0.0.0.0
    shift
fi

# The address a phone would use. Picks the first real LAN address rather
# than loopback or a docker/virtual bridge.
lan_ip() {
    ip -4 -o addr show scope global 2>/dev/null \
        | awk '{print $4}' | cut -d/ -f1 \
        | grep -vE '^(127\.|172\.1[7-9]\.|172\.2[0-9]\.|172\.3[01]\.)' \
        | head -1
}

# --- Stop -------------------------------------------------------------------
if [ "${1:-}" = "--stop" ]; then
    stopped=0
    if [ -f "$PIDFILE" ]; then
        while read -r pid; do
            if [ -n "$pid" ] && kill "$pid" 2>/dev/null; then
                log "stopped pid $pid"
                stopped=$((stopped+1))
            fi
        done < "$PIDFILE"
        rm -f "$PIDFILE"
    fi

    # The pidfile is not enough on its own. Starting a second time truncates
    # it, so any processes from an earlier run become invisible to --stop and
    # sit there holding the ports — which then refuses the next start with
    # "something is already listening", and no amount of --stop helps.
    #
    # So also sweep anything running out of THIS project's backend folder.
    # Matching on the full path means a copy of the site in another folder,
    # and anything else on the machine, is left alone.
    # Match on this project's own virtualenv interpreter, not on the folder
    # path. Both things we start run through it, and nothing else on the
    # machine does — whereas matching the folder would also catch a `tail -f`
    # on the log, an editor with a file open, or this script itself when run
    # by its full path. Skipping our own PID is belt and braces on top.
    sleep 0.5
    sweep() {
        local sig="${1:-}" found=0 p
        for p in $(pgrep -f "$BACKEND/venv/bin/python" 2>/dev/null); do
            [ "$p" = "$$" ] && continue
            [ "$p" = "$PPID" ] && continue
            if [ -n "$sig" ]; then
                kill "$sig" "$p" 2>/dev/null && found=1
            else
                kill "$p" 2>/dev/null && found=1
            fi
        done
        return $((1 - found))
    }
    if sweep; then
        sleep 1
        sweep -9
        log "cleared leftovers from an earlier run"
        stopped=$((stopped+1))
    fi

    [ "$stopped" -eq 0 ] && log "Nothing was running."
    echo
    echo "If you had a cloudflared tunnel open, close that terminal too."
    exit 0
fi

if [ "${1:-}" = "--reset" ]; then
    read -rp "Delete the test content and photos in $BACKEND? (y/N): " yn
    [ "$yn" = "y" ] || { echo "Nothing changed."; exit 0; }
    rm -rf "$BACKEND/data" "$BACKEND/uploads"
    log "Test content cleared. Your login stays — delete config.json to reset that too."
    exit 0
fi

# --- Refuse to run as the real thing ---------------------------------------
# If this somehow ended up on the Pi, running it would start a second copy
# of the site against the live content. Stop.
if [ -d "/home/church/st-andrews-baptist-church-website-" ] \
   && [ "$ROOT" = "/home/church/st-andrews-baptist-church-website-" ]; then
    fail "This is the live site directory on the Pi.
       This script is for testing on your own computer. On the Pi, use:
         sudo backend/staging.sh"
fi

echo
echo "============================================================"
echo "  Test copy of the church site"
echo "  folder:  $ROOT"
echo "  version: $(cat VERSION 2>/dev/null || echo unknown)"
echo "============================================================"
echo

# --- Python, and the two libraries it needs --------------------------------
command -v python3 >/dev/null || fail "python3 is not installed."

# Port checks go through python rather than bash's /dev/tcp.
#
# The version before this one opened the port with /dev/tcp and then tidied
# up with `exec 3<&- 2>/dev/null`. When `exec` is given only redirections
# and one of them fails — and closing a descriptor that was never opened
# counts — a non-interactive bash exits on the spot. With the error sent to
# /dev/null, that is a script that stops dead having printed nothing: no
# message, no hint, just the prompt back. It took a `bash -x` trace to find.
#
# /dev/tcp is also a bash build-time option, so it is not guaranteed
# everywhere. python3 is already required two lines up, which makes this
# both safer and no less portable.
port_busy() {
    python3 - "$1" <<'PY'
import socket, sys
s = socket.socket()
s.settimeout(0.5)
sys.exit(0 if s.connect_ex(("127.0.0.1", int(sys.argv[1]))) == 0 else 1)
PY
}

# --- Already running? -------------------------------------------------------
# The ports are the honest test: a stale pidfile proves nothing, and a
# second copy bound to the same port is the confusing failure to avoid.
for p in "$PORT" "$API_PORT"; do
    if port_busy "$p"; then
        fail "Something is already listening on port $p.
       If it is an older copy of this:  bash backend/localtest.sh --stop
       Or pick another port:            SABC_PORT=8090 bash backend/localtest.sh"
    fi
done

VENV="$BACKEND/venv"
if [ ! -x "$VENV/bin/python" ]; then
    log "Making a virtualenv (one time, takes a minute)"
    python3 -m venv "$VENV" || fail "Could not make a virtualenv.
       On Fedora:  sudo dnf install python3-virtualenv
       On Debian/Ubuntu/Pi OS:  sudo apt install python3-venv"
fi
PY="$VENV/bin/python"
if ! "$PY" -c "import flask, PIL" 2>/dev/null; then
    log "Installing Flask and Pillow"
    "$VENV/bin/pip" install -q --upgrade pip
    "$VENV/bin/pip" install -q -r "$BACKEND/requirements.txt" \
        || fail "Could not install the dependencies. The error is above."
fi

# --- A login to get in with -------------------------------------------------
if [ ! -f "$BACKEND/config.json" ]; then
    echo
    echo "------------------------------------------------------------"
    echo "  No config.json here yet, so let's make one."
    echo
    echo "  This is a test copy on your own machine. Pick any password"
    echo "  you like — it is NOT the church's and has nothing to do"
    echo "  with the live site."
    echo
    echo "  Skip the Gmail part by pressing Enter. Login codes will"
    echo "  then just show on the screen, which is what you want for"
    echo "  testing."
    echo "------------------------------------------------------------"
    echo
    (cd "$BACKEND" && "$PY" setup_admin.py)
    # setup_admin.py prints its own reason when it stops early — a password
    # that was too short, or mistyped twice. Repeating that as a bare
    # "FAILED: config.json still isn't there" made a normal retry look like
    # something was broken. Say what to do instead.
    if [ ! -f "$BACKEND/config.json" ]; then
        echo
        echo "Setup didn't finish, so nothing was started. The reason is just"
        echo "above. Run the same command again to have another go:"
        echo "    bash backend/localtest.sh"
        exit 1
    fi
fi

# Local HTTP, so a Secure-only cookie would never be sent back and you
# could never stay logged in. The tunnel is https, but it talks to this
# over plain http.
"$PY" - "$BACKEND/config.json" <<'PY'
import json, sys
p = sys.argv[1]
cfg = json.load(open(p))
changed = False
if cfg.get("cookie_secure") is not False:
    cfg["cookie_secure"] = False; changed = True
if not cfg.get("secret_key"):
    import secrets; cfg["secret_key"] = secrets.token_hex(32); changed = True
if changed:
    json.dump(cfg, open(p, "w"), indent=2)
    print("    adjusted config.json for local testing (cookie_secure off)")
PY

# --- Somebody to log in as --------------------------------------------------
if [ ! -f "$BACKEND/admins.local.json" ] && [ ! -f "$BACKEND/admins.json" ]; then
    fail "No admins.json in $BACKEND — is this a complete copy of the site?"
fi

mkdir -p "$BACKEND/data" "$BACKEND/uploads" "$LOGDIR"

# --- Start the two halves ---------------------------------------------------
: > "$PIDFILE"
log "Starting the backend on port $API_PORT"
(cd "$BACKEND" && SABC_PORT="$API_PORT" nohup "$PY" app.py > "$LOGDIR/backend.log" 2>&1 &
 echo $! >> "$PIDFILE")

for _ in $(seq 1 60); do
    port_busy "$API_PORT" && break
    sleep 0.25
done
if ! port_busy "$API_PORT"; then
    echo
    log "The backend did not start. The end of its log:"
    tail -25 "$LOGDIR/backend.log" | sed 's/^/     /'
    bash "$0" --stop >/dev/null 2>&1
    fail "Nothing is running."
fi

log "Starting the front end on port $PORT"
nohup "$PY" "$BACKEND/localtest-server.py" "$PORT" "$API_PORT" \
      > "$LOGDIR/frontend.log" 2>&1 &
echo $! >> "$PIDFILE"
sleep 2

if ! curl -fsS -o /dev/null "http://127.0.0.1:$PORT/index.html" 2>/dev/null; then
    echo
    log "The front end did not start. The end of its log:"
    tail -25 "$LOGDIR/frontend.log" | sed 's/^/     /'
    bash "$0" --stop >/dev/null 2>&1
    fail "Nothing is running."
fi

# The endpoint answers with JSON; pull the version out of it rather than
# printing {"version":"..."} at somebody.
VER="$(curl -fsS "http://127.0.0.1:$PORT/api/version" 2>/dev/null \
       | sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p')"
[ -n "$VER" ] && VER=" $VER" || VER=" (couldn't read it)"

echo
echo "============================================================"
log "Running. Version$VER"
echo
echo "  On this computer:   http://127.0.0.1:$PORT"
if [ "$PHONE" -eq 1 ]; then
    MYIP="$(lan_ip)"
    echo
    if [ -n "$MYIP" ]; then
        echo "  On your phone:      http://$MYIP:$PORT"
        echo "    (same wifi as this computer. Nothing is on the internet —"
        echo "     this is one device on your network reaching another.)"
    else
        echo "  --phone was asked for, but no network address was found."
        echo "  Check you are on wifi or ethernet, then: ip -4 addr"
    fi
    echo
    echo "  While this runs, anyone else on your wifi can open it too."
    echo "  Ctrl+C or --stop closes it."
else
    echo
    echo "  To see it on your phone, stop this and start it with --phone:"
    echo "      bash backend/localtest.sh --stop"
    echo "      bash backend/localtest.sh --phone"
    echo "    That puts it on your home wifi only. Nothing on the internet,"
    echo "    no Cloudflare, no account, nothing to close afterwards."
fi
echo
echo "  Log in at:  http://127.0.0.1:$PORT/admin/login.html"
echo "  The second-step code prints in the backend log:"
# Quoted, because the project folder may well contain a space —
# "CHURCH WEBSITE" did — and an unquoted path pasted into a
# terminal fails in a way that looks like the log is missing.
echo "      tail -f \"$LOGDIR/backend.log\""
echo
echo "  API keys go in \"$BACKEND/config.json\" on THIS machine."
echo "  That file is gitignored, so it cannot be committed by accident."
echo
echo "  Stop it:   bash backend/localtest.sh --stop"
echo "  Start over: bash backend/localtest.sh --reset"
echo "============================================================"
echo
