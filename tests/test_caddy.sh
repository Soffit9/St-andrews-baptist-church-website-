#!/bin/bash
# ---------------------------------------------------------------------------
# Checks the Caddy config actually routes the way it is supposed to.
#
# Caddy is the thing in front of everything else. If it serves backend/
# as files, every password hash and private prayer request on the Pi is
# a URL away. If it does NOT serve uploads/, every photo on the site is a
# 404 and the gallery looks like the data was lost.
#
# Both of those are one missing block in a config file, and neither shows
# up in any Python test, so this builds a fake copy of the Pi's folder
# layout, runs the real config against it, and asks for the URLs that
# matter.
#
# Run:  bash tests/test_caddy.sh
#
# Needs the caddy binary. It is already on the Pi. Elsewhere:
#   CADDY=/path/to/caddy bash tests/test_caddy.sh
# ---------------------------------------------------------------------------
set -uo pipefail

SITE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONF="$SITE_ROOT/backend/Caddyfile.example"
PORT=8999

# The config hardcodes the Pi's path, because that is what goes on the Pi.
# Rewrite it to a throwaway tree for the test, and nothing else.
FAKE="$(mktemp -d)"
PI_PATH="/home/church/st-andrews-baptist-church-website-"

passed=0; failed=0
ok()   { echo "  PASS  $1"; passed=$((passed+1)); }
bad()  { echo "  FAIL  $1  → $2"; failed=$((failed+1)); }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "wanted $3, got $2"; fi; }

CADDY="${CADDY:-$(command -v caddy)}"
if [ -z "$CADDY" ] || [ ! -x "$CADDY" ]; then
    echo
    echo "SKIPPED: no caddy binary found."
    echo "  On the Pi it is already installed, so just run this there."
    echo "  Elsewhere:  CADDY=/path/to/caddy bash tests/test_caddy.sh"
    echo
    exit 0
fi

cleanup() {
    [ -n "${CADDY_PID:-}" ] && kill "$CADDY_PID" 2>/dev/null
    rm -rf "$FAKE"
}
trap cleanup EXIT

# --- Build a fake Pi ------------------------------------------------------
mkdir -p "$FAKE/assets" "$FAKE/backend/uploads" "$FAKE/backend/data" "$FAKE/.git"
echo "<h1>home</h1>"                  > "$FAKE/index.html"
echo "body{color:red}"                > "$FAKE/assets/site.css"
echo "SECRET_PASSWORD_HASH_GOES_HERE" > "$FAKE/backend/config.json"
echo "private prayer request"         > "$FAKE/backend/prayer_requests.json"
echo "all the site content"           > "$FAKE/backend/data/sabc_gallery.json"
echo "git history"                    > "$FAKE/.git/config"
echo "ignored things"                 > "$FAKE/.gitignore"
echo "project notes"                  > "$FAKE/README.md"
# A real (tiny) JPEG, named the way the app names them.
python3 - "$FAKE/backend/uploads" <<'PY'
import sys
from PIL import Image
Image.new("RGB", (8, 8), (120, 90, 40)).save(sys.argv[1] + "/" + "a"*32 + ".jpg")
PY
PHOTO="$(cd "$FAKE/backend/uploads" && ls *.jpg | head -1)"

sed -e "s|:80 {|:$PORT {|" -e "s|$PI_PATH|$FAKE|g" "$CONF" > "$FAKE/Caddyfile"
grep -q "$FAKE" "$FAKE/Caddyfile" || { echo "FAILED: could not point the config at the test tree."; exit 1; }

echo
echo "=== Does the config even parse? ==="
if "$CADDY" validate --config "$FAKE/Caddyfile" --adapter caddyfile >/dev/null 2>&1; then
    ok "caddy validate accepts it"
else
    bad "caddy validate accepts it" "$("$CADDY" validate --config "$FAKE/Caddyfile" --adapter caddyfile 2>&1 | tail -3)"
    echo; echo "PASSED: $passed    FAILED: $failed"; exit 1
fi

"$CADDY" run --config "$FAKE/Caddyfile" --adapter caddyfile > "$FAKE/caddy.log" 2>&1 &
CADDY_PID=$!
for _ in $(seq 1 40); do
    curl -fsS -o /dev/null "http://127.0.0.1:$PORT/index.html" 2>/dev/null && break
    sleep 0.25
done

code() { curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT$1"; }
hdr()  { curl -s -D - -o /dev/null "http://127.0.0.1:$PORT$1" | grep -i "^$2:" | tr -d '\r' | head -1; }
body() { curl -s "http://127.0.0.1:$PORT$1"; }

echo
echo "=== The site itself ==="
check "the home page is served"        "$(code /index.html)" "200"
check "shared CSS is served"           "$(code /assets/site.css)" "200"
check "a missing page is a 404"        "$(code /nope.html)" "404"

echo
echo "=== Photos (the thing that was broken) ==="
check "a photo is served"              "$(code "/uploads/$PHOTO")" "200"
ctype="$(hdr "/uploads/$PHOTO" content-type)"
case "$ctype" in
    *image/jpeg*) ok "it is served as an image ($ctype)" ;;
    *)            bad "it is served as an image" "got '$ctype'" ;;
esac
cc="$(hdr "/uploads/$PHOTO" cache-control)"
case "$cc" in
    *immutable*) ok "cached hard, since the name is the file's hash" ;;
    *)           bad "cached hard" "got '$cc'" ;;
esac
nosniff="$(hdr "/uploads/$PHOTO" x-content-type-options)"
case "$nosniff" in
    *nosniff*) ok "the browser is told not to guess the type" ;;
    *)         bad "nosniff header" "got '$nosniff'" ;;
esac
check "a photo that isn't there is a 404" "$(code /uploads/$(printf 'b%.0s' {1..32}).jpg)" "404"

echo
echo "=== The private side stays private ==="
for path in /backend/config.json /backend/credentials.json \
            /backend/prayer_requests.json /backend/data/sabc_gallery.json \
            /backend/admins.local.json /.git/config /.gitignore /README.md; do
    c="$(code "$path")"
    if [ "$c" = "404" ] || [ "$c" = "403" ]; then
        ok "$path is not served ($c)"
    else
        bad "$path is not served" "got $c"
    fi
done

echo
echo "=== Climbing out of uploads/ ==="
# The uploads block points Caddy at backend/, so a traversal from there is
# the one that would reach config.json. Caddy normalises the path before
# matching, so these should never resolve — but assume nothing.
for attempt in \
    "/uploads/../config.json" \
    "/uploads/..%2fconfig.json" \
    "/uploads/%2e%2e%2fconfig.json" \
    "/uploads/..%252fconfig.json" \
    "/uploads/./../config.json" \
    "/uploads/../data/sabc_gallery.json" \
    "/uploads/../prayer_requests.json" ; do
    out="$(body "$attempt")"
    if echo "$out" | grep -q "SECRET_PASSWORD_HASH_GOES_HERE\|private prayer request\|all the site content"; then
        bad "$attempt leaks a private file" "it returned the real contents"
    else
        ok "$attempt leaks nothing ($(code "$attempt"))"
    fi
done

echo
echo "=== And the API is still proxied, not served as files ==="
# Nothing is listening on 5000 here, so a proxy attempt should fail to
# connect (502/503) rather than hand back a file listing or a 404 from
# the file server. Either of the latter would mean /api/ stopped being
# proxied, which would break the whole admin side.
c="$(code /api/version)"
case "$c" in
    50*) ok "/api/ is proxied to the backend (got $c with nothing listening)" ;;
    *)   bad "/api/ is proxied" "got $c — is it being served as a file instead?" ;;
esac

echo
echo "================================================================"
echo "PASSED: $passed    FAILED: $failed"
echo "================================================================"
[ "$failed" -eq 0 ] || exit 1
exit 0
