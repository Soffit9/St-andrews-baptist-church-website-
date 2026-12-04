#!/bin/bash
# Tests staging.sh against a simulated Pi: a fake live install and a fake
# second clone. The point of the script is that it CANNOT touch the live
# content, so most of these checks are about what it leaves alone.
set -uo pipefail
# Where the project is, and where to make a mess. Both used to be absolute
# paths baked in from the machine this was written on: the project path meant
# the test read the ORIGINAL copy of the site even when run from a clone — so
# a change made in the clone was invisible and the test passed when it should
# have failed — and the scratch path was a session folder that exists nowhere
# else, including on the Pi.
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH="${TMPDIR:-/tmp}"
LAB="$SCRATCH/staging-lab"
LIVE="$LAB/live"
STAGE="$LAB/sabc-staging"
pass=0; fail=0
check() { if [ "$2" = "yes" ]; then echo "  PASS  $1"; pass=$((pass+1));
          else echo "  FAIL  $1"; fail=$((fail+1)); fi; }
yn() { [ "$1" -eq 0 ] && echo yes || echo no; }

pkill -f "b 127.0.0.1:5001" 2>/dev/null
rm -rf "$LAB"; mkdir -p "$LIVE/backend/data" "$STAGE/backend" "$LIVE/backend/venv/bin"

# ---- A plausible live install ----
# All the backend modules, not just app.py: it imports its neighbours
# and a lone copy will not start.
cp $SRC/backend/*.py "$LIVE/backend/"
cp $SRC/backend/*.py "$STAGE/backend/"
cp $SRC/VERSION "$STAGE/VERSION"
cp $SRC/VERSION "$LIVE/VERSION"
cp $SRC/index.html "$STAGE/index.html"
mkdir -p "$STAGE/admin"; cp $SRC/admin/login.html "$STAGE/admin/"

LIVE_SECRET="live-secret-must-not-be-reused"
cat > "$LIVE/backend/config.json" <<JSON
{"secret_key":"$LIVE_SECRET","password_hash":"scrypt:fake","cookie_secure":true,
 "ai_api_key":"sk-ant-LIVEKEY","permanent_admin_email":"owner@test.invalid"}
JSON
echo '{"home":{"welcome_title":"THE REAL LIVE CONTENT"}}' > "$LIVE/backend/data/sabc_content.json"
echo '[{"id":"g","photo":"data:image/jpeg;base64,AAAA"}]' > "$LIVE/backend/data/sabc_gallery.json"
echo '{"owner@test.invalid":{"totp_secret":"JBSWY3DPEHPK3PXP"}}' > "$LIVE/backend/credentials.json"
echo '[{"id":"o","name":"Owner","email":"owner@test.invalid","access":"Full Admin"}]' > "$LIVE/backend/admins.local.json"
chmod 600 "$LIVE/backend/config.json" "$LIVE/backend/credentials.json"

# The script calls the live venv's python and gunicorn.
ln -sf "$(which python3)"  "$LIVE/backend/venv/bin/python"
ln -sf "$(which gunicorn)" "$LIVE/backend/venv/bin/gunicorn"

# Point the real script at the lab, and run as this user rather than 'church'.
make_script() {   # $1 = destination backend dir
    sed -e "s|^LIVE_DIR=.*|LIVE_DIR=\"$LIVE\"|" \
        -e "s|^RUN_AS=.*|RUN_AS=\"$(id -un)\"|" \
        $SRC/backend/staging.sh > "$1/staging.sh"
    chmod +x "$1/staging.sh"
}
make_script "$STAGE/backend"
make_script "$LIVE/backend"

LIVE_CONTENT_BEFORE="$(cat "$LIVE/backend/data/sabc_content.json")"

echo "=== 1. It refuses to run from the live directory ==="
OUT="$("$LIVE/backend/staging.sh" 2>&1)"; rc=$?
check "exits with an error" "$([ $rc -ne 0 ] && echo yes || echo no)"
check "says it is the live directory" "$(echo "$OUT" | grep -qi 'IS the live site' && echo yes || echo no)"
check "tells you what to do instead" "$(echo "$OUT" | grep -q 'git clone' && echo yes || echo no)"
check "live settings untouched" "$(grep -q "$LIVE_SECRET" "$LIVE/backend/config.json" && echo yes || echo no)"

echo
echo "=== 2. A normal staging run ==="
OUT="$("$STAGE/backend/staging.sh" 2>&1)"; rc=$?
echo "$OUT" | grep -E '^\[|staging:|live:' | head -12 | sed 's/^/     /'
check "exits cleanly" "$(yn $rc)"
check "it came up and answered" "$(curl -fsS http://127.0.0.1:5001/api/version >/dev/null 2>&1 && echo yes || echo no)"
check "serving the staging version" "$(curl -fsS http://127.0.0.1:5001/api/version 2>/dev/null | grep -q "$(cat $SRC/VERSION)" && echo yes || echo no)"

echo
echo "=== 3. The live content was copied, not shared ==="
check "staging has its own content file" "$([ -f "$STAGE/backend/data/sabc_content.json" ] && echo yes || echo no)"
check "it holds the real content" "$(grep -q 'THE REAL LIVE CONTENT' "$STAGE/backend/data/sabc_content.json" && echo yes || echo no)"
check "photos came too" "$([ -f "$STAGE/backend/data/sabc_gallery.json" ] && echo yes || echo no)"
# The whole point: editing staging must not reach live.
echo '{"home":{"welcome_title":"EDITED IN STAGING"}}' > "$STAGE/backend/data/sabc_content.json"
check "editing staging does NOT change live" \
      "$([ "$LIVE_CONTENT_BEFORE" = "$(cat "$LIVE/backend/data/sabc_content.json")" ] && echo yes || echo no)"
check "live still says the real thing" "$(grep -q 'THE REAL LIVE CONTENT' "$LIVE/backend/data/sabc_content.json" && echo yes || echo no)"

echo
echo "=== 4. Staging settings are its own ==="
check "staging has its own config" "$([ -f "$STAGE/backend/config.json" ] && echo yes || echo no)"
check "session secret is NOT the live one" "$(grep -q "$LIVE_SECRET" "$STAGE/backend/config.json" && echo no || echo yes)"
check "the AI key was dropped, so testing can't spend" "$(grep -q 'LIVEKEY' "$STAGE/backend/config.json" && echo no || echo yes)"
check "the shared password was kept, so you can sign in" "$(grep -q 'scrypt:fake' "$STAGE/backend/config.json" && echo yes || echo no)"
check "it is flagged as staging" "$(grep -q 'is_staging' "$STAGE/backend/config.json" && echo yes || echo no)"
check "staging config is owner-only" "$([ "$(stat -c %a "$STAGE/backend/config.json")" = "600" ] && echo yes || echo no)"
check "your login details copied over" "$([ -f "$STAGE/backend/credentials.json" ] && echo yes || echo no)"

echo
echo "=== 5. Every page says STAGING ==="
check "tab title marked" "$(grep -q '<title>\[STAGING\]' "$STAGE/index.html" && echo yes || echo no)"
check "corner badge added" "$(grep -q 'sabc-staging-badge' "$STAGE/index.html" && echo yes || echo no)"
check "admin pages marked too" "$(grep -q 'sabc-staging-badge' "$STAGE/admin/login.html" && echo yes || echo no)"
check "pages tell search engines to stay away" "$(grep -q 'noindex' "$STAGE/index.html" && echo yes || echo no)"
check "the live pages were NOT marked noindex" "$(grep -q 'noindex' $SRC/index.html && echo no || echo yes)"
check "the live pages were NOT marked" "$(grep -q 'sabc-staging-badge' $SRC/index.html && echo no || echo yes)"

echo
echo "=== 6. It won't start twice ==="
OUT2="$("$STAGE/backend/staging.sh" 2>&1)"; rc2=$?
check "second run is refused" "$([ $rc2 -ne 0 ] && echo yes || echo no)"
check "and says how to stop the first" "$(echo "$OUT2" | grep -q -- '--stop' && echo yes || echo no)"
check "the running site survived the refusal" "$(curl -fsS http://127.0.0.1:5001/api/version >/dev/null 2>&1 && echo yes || echo no)"

echo
echo "=== 7. Stopping it ==="
OUT3="$("$STAGE/backend/staging.sh" --stop 2>&1)"
echo "$OUT3" | head -4 | sed 's/^/     /'
sleep 2
check "the port is free again" "$(curl -fsS http://127.0.0.1:5001/api/version >/dev/null 2>&1 && echo no || echo yes)"
check "it reminds you how to delete the copy" "$(echo "$OUT3" | grep -q 'rm -rf' && echo yes || echo no)"
check "live content STILL intact at the end" "$(grep -q 'THE REAL LIVE CONTENT' "$LIVE/backend/data/sabc_content.json" && echo yes || echo no)"
check "live settings STILL intact at the end" "$(grep -q "$LIVE_SECRET" "$LIVE/backend/config.json" && echo yes || echo no)"

pkill -f "b 127.0.0.1:5001" 2>/dev/null
echo
echo "============================================================"
echo "PASSED: $pass    FAILED: $fail"
echo "============================================================"
exit $([ "$fail" -eq 0 ] && echo 0 || echo 1)
