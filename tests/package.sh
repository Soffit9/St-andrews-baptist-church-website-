#!/bin/bash
# ---------------------------------------------------------------------------
# Builds the zip to upload to GitHub.
#
# The point of this existing, rather than zipping the folder by hand, is
# that the list of things which must NOT go in is long, every one of them
# is a real secret or somebody's private data, and git history is forever.
# A list in a script is checked every time; a list in your head is not.
#
# It refuses to build if check_no_secrets.py finds anything new.
#
# Run:  bash tests/package.sh
#       bash tests/package.sh /somewhere/else.zip
# ---------------------------------------------------------------------------
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

OUT="${1:-/mnt/user-data/outputs/standrews-baptist-site.zip}"
VERSION="$(cat VERSION 2>/dev/null || echo unknown)"

fail() { echo; echo "REFUSED: $*" >&2; exit 1; }

echo
echo "=============================================================="
echo "  Packaging version $VERSION"
echo "=============================================================="

# --- Gate 1: nothing secret in the tree ----------------------------------
echo
echo "Checking for anything that must not be public…"
if ! python3 tests/check_no_secrets.py; then
    fail "the secrets check did not pass. Nothing was packaged."
fi

# --- Gate 2: the tests were passing, for THIS version ---------------------
# Two different mistakes are caught here, and the second one is the one that
# actually happened: packaging straight after a red run, and packaging a
# version the tests have never seen. A pass recorded against 2026-12-02e is
# no evidence at all about 2026-12-02f — the whole point of the run is that
# it exercised the code in the tree, and that code changed. Treating a stale
# pass as a pass is how a zip went out carrying a version nothing had tested.
LAST="$ROOT/.last-test-run"
if [ -f "$LAST" ]; then
    # shellcheck disable=SC1090
    . "$LAST" 2>/dev/null || true
    AGE=$(( $(date +%s) - ${when:-0} ))
    if [ "${result:-}" = "fail" ]; then
        echo
        echo "The last test run FAILED (version ${version:-?}, $((AGE/60)) min ago)."
        echo "Fix it and run:  bash tests/run-all.sh"
        fail "refusing to package a build whose tests were failing."
    fi
    if [ "${version:-}" != "$VERSION" ]; then
        echo
        echo "The tests last ran against version ${version:-unknown}."
        echo "This tree is version $VERSION — so nothing has tested this code."
        echo "Run:  bash tests/run-all.sh"
        fail "refusing to package a version the tests have never seen."
    fi
    if [ "$AGE" -gt 86400 ]; then
        echo "  note: the last test run was $((AGE/3600))h ago — worth re-running."
    fi
else
    echo "  note: no record of a test run. Consider: bash tests/run-all.sh"
fi

# --- Gate 3: the version was actually bumped ------------------------------
# Shipping under a version that is already live means the dashboard's build
# tag lies, and then nobody can tell whether an update landed.
if [ -f .last-packaged-version ] && [ "$(cat .last-packaged-version)" = "$VERSION" ]; then
    echo
    echo "WARNING: $VERSION was already packaged once."
    echo "         If you changed anything since, bump VERSION first, or the"
    echo "         admin dashboard will show the same build tag as before and"
    echo "         you won't be able to tell whether the update landed."
    read -rp "         Package it anyway? (y/N): " yn
    [ "$yn" = "y" ] || { echo "Nothing was packaged."; exit 0; }
fi

# --- What never goes in ---------------------------------------------------
# Every one of these is either a secret, somebody's private data, or live
# content that the Pi owns and an upload must never overwrite.
EXCLUDE=(
    "backend/config.json"            # shared password hash, API keys, Gmail app password
    "backend/credentials.json"       # every admin's password hash and 2FA secret
    "backend/admins.local.json"      # the live roster — the Pi owns this
    "backend/prayer_requests.json"   # private, submitted in confidence
    "backend/visits.json"            # runtime counters
    "backend/data/*"                 # all live site content
    "backend/uploads/*"              # the congregation's photos
    "ACCOUNTS.local.md"              # who controls the domain, DNS and tunnel
    "backend/__pycache__/*"
    "backend/venv/*"
    "*.pyc"
    "*.part"
    ".last-packaged-version"
    ".last-test-run"
    "tests/__pycache__/*"
)

ARGS=()
for e in "${EXCLUDE[@]}"; do ARGS+=(-x "$e"); done

mkdir -p "$(dirname "$OUT")" 2>/dev/null
rm -f "$OUT"

echo
echo "Building $OUT"
zip -r -q "$OUT" . "${ARGS[@]}" || fail "zip failed."

# --- Gate 4: prove the exclusions actually worked -------------------------
# Trusting the -x patterns is not the same as checking. A typo in one of
# them is silent, and the result is a secret in a public repository.
echo
echo "Checking the finished zip…"
LISTING="$(unzip -Z1 "$OUT")"
leaked=0
while IFS= read -r pattern; do
    [ -z "$pattern" ] && continue
    if echo "$LISTING" | grep -qE "$pattern"; then
        echo "  LEAKED: $pattern"
        echo "$LISTING" | grep -E "$pattern" | head -3 | sed 's/^/          /'
        leaked=1
    fi
done <<'PATTERNS'
^backend/config\.json$
^backend/credentials\.json$
^backend/admins\.local\.json$
^backend/prayer_requests\.json$
^backend/visits\.json$
^backend/data/.+
^backend/uploads/.+
^ACCOUNTS\.local\.md$
^\.last-test-run$
\.pyc$
PATTERNS

if [ "$leaked" -eq 1 ]; then
    rm -f "$OUT"
    fail "something that must stay on the Pi got into the zip. It has been deleted."
fi
echo "  nothing private is in it"

# --- And prove the things that SHOULD be there are -----------------------
missing=0
for want in VERSION README.md .gitignore index.html \
            backend/app.py backend/migrate-photos.py backend/setup_admin.py \
            backend/Caddyfile.example backend/requirements.txt \
            backend/backup.sh backend/restore.sh backend/install-backup.sh \
            backend/staging.sh backend/localtest.sh backend/localtest-server.py \
            backend/admins.json assets/content.js \
            assets/admin.js assets/features.js admin/dashboard.html \
            tests/run-all.sh tests/test_photos.py tests/test_caddy.sh \
            tests/test_upload_e2e.py tests/check_no_secrets.py; do
    echo "$LISTING" | grep -qxF "$want" || { echo "  MISSING: $want"; missing=1; }
done
[ "$missing" -eq 1 ] && { rm -f "$OUT"; fail "the zip is missing files it needs."; }
echo "  everything it needs is in it"

echo "$VERSION" > .last-packaged-version

SIZE="$(du -h "$OUT" | cut -f1)"
COUNT="$(echo "$LISTING" | grep -c .)"

echo
echo "=============================================================="
echo "  $OUT"
echo "  version $VERSION — $COUNT files, $SIZE"
echo
echo "  Upload it to GitHub and choose"
echo "    \"Commit directly to the main branch\""
echo "  not a pull request, or git pull on the Pi fetches nothing."
echo "=============================================================="
echo
