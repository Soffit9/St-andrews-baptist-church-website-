#!/bin/bash
# ---------------------------------------------------------------------------
# Runs every test in one go and prints one summary.
#
# Some of these need a web server on a particular port, and the ports are
# all different. Starting them by hand is four terminals and a lot of
# remembering, which is the sort of friction that ends with the tests not
# being run. This starts what each test needs, runs it, and cleans up.
#
# Run:  bash tests/run-all.sh
#       bash tests/run-all.sh --quick     (skip the slow browser ones)
#
# Exit code is 0 only if everything passed, so it is safe to use as a gate
# before uploading to GitHub.
#
# The browser tests need playwright. If it is missing they are skipped and
# said to be skipped — never silently counted as passing.
# ---------------------------------------------------------------------------
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

QUICK=0
[ "${1:-}" = "--quick" ] && QUICK=1

TMP="$(mktemp -d)"
PIDS=()
cleanup() {
    for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
    rm -rf "$TMP"
}
trap cleanup EXIT

green() { printf '\033[32m%s\033[0m' "$1"; }
red()   { printf '\033[31m%s\033[0m' "$1"; }
grey()  { printf '\033[90m%s\033[0m' "$1"; }

RESULTS=()
FAILED_ANY=0

run_one() {   # name, command...
    local name="$1"; shift
    local log="$TMP/$name.log"
    local rc=0
    timeout 600 "$@" > "$log" 2>&1 || rc=$?

    # Pull the summary line out of whatever shape the test prints.
    local summary
    summary="$(grep -ihE '^PASSED:|^All [0-9]+ attacks|^All [0-9]+ pages|^All [0-9]+ safeUrl cases|Nothing executed|All pages pass|Safe to upload|safe to upload with|THING\(S\) TO LOOK AT|^SKIPPED' "$log" | tail -1)"
    [ -z "$summary" ] && summary="(no summary line; exit $rc)"

    if grep -qiE '^SKIPPED' "$log"; then
        printf '  %s  %-24s %s\n' "$(grey '—')" "$name" "$(grey "$summary")"
        RESULTS+=("skip|$name|$summary")
        return 0
    fi

    if [ "$rc" -eq 0 ]; then
        printf '  %s  %-24s %s\n' "$(green '✓')" "$name" "$summary"
        RESULTS+=("pass|$name|$summary")
    else
        printf '  %s  %-24s %s\n' "$(red '✗')" "$name" "$summary"
        RESULTS+=("fail|$name|$summary")
        FAILED_ANY=1
        # Show what actually went wrong, not just that something did.
        grep -E '^  FAIL|^ *FAIL|Traceback|Error|LOAD FAILED' "$log" | head -6 | sed 's/^/        /'
        echo "        full output: $log"
    fi
}

serve() {   # script, port
    # These test servers hold state in memory — what the fake backend has
    # been asked to save — and they set allow_reuse_address, so starting a
    # second copy on a port that is already busy does NOT fail loudly. It
    # just means the tests talk to the older server, which still holds
    # whatever a previous run left in it, and then a test fails for a
    # reason that has nothing to do with the code. (This happened. It cost
    # twenty minutes of looking for a bug in the wrong place.) So: check.
    if curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$2/index.html" 2>/dev/null; then
        echo "  $(red '✗')  port $2 is already in use by something else."
        echo "        A leftover test server there will answer with stale data and"
        echo "        fail tests for no reason. Stop it first:"
        echo "            pkill -f 'tests/.*server.py'"
        FAILED_ANY=1
        return 1
    fi
    python3 "tests/$1" > "$TMP/$1.log" 2>&1 &
    PIDS+=("$!")
    for _ in $(seq 1 40); do
        curl -fsS -o /dev/null "http://127.0.0.1:$2/index.html" 2>/dev/null && return 0
        sleep 0.25
    done
    echo "  $(red '✗')  could not start tests/$1 on port $2 — see $TMP/$1.log"
    FAILED_ANY=1
    return 1
}

echo
echo "=============================================================="
echo "  St. Andrews Baptist Church — full test run"
echo "  version $(cat VERSION 2>/dev/null || echo '?')"
echo "=============================================================="

echo
echo "Logic and security (no browser needed)"
run_one "photos"           python3 tests/test_photos.py
run_one "assistant"        python3 tests/test_assistant.py
run_one "assistant-attack" python3 tests/attack_assistant.py
run_one "login-lockout"    python3 tests/attack_lockout.py
run_one "admin-migration"  python3 tests/test_admin_migration.py
run_one "live-stream"      python3 tests/test_livestream.py
if command -v node >/dev/null 2>&1; then
    run_one "url-sanitiser"  node tests/test_safeurl.js
else
    echo "  $(grey '—')  url-sanitiser            $(grey 'SKIPPED: node is not installed')"
    RESULTS+=("skip|url-sanitiser|node is not installed")
fi

echo
echo "Scripts that touch real data"
run_one "backup"           bash tests/test_backup.sh
run_one "backup-installer" bash tests/test_install_backup.sh
run_one "staging"          bash tests/test_staging.sh
run_one "caddy-routing"    bash tests/test_caddy.sh
run_one "local-test-setup" python3 tests/test_localtest.py

echo
echo "Before uploading to GitHub"
run_one "no-secrets"       python3 tests/check_no_secrets.py

if [ "$QUICK" -eq 1 ]; then
    echo
    echo "$(grey 'Skipping the browser tests (--quick).')"
else
    if ! python3 -c "import playwright" 2>/dev/null; then
        echo
        echo "$(grey 'Skipping the browser tests: playwright is not installed.')"
        echo "$(grey '  pip install playwright && playwright install chromium')"
    else
        echo
        echo "In a real browser (slow — a few minutes)"
        # This one starts its own backend and proxy and cleans them up, so
        # it goes before the shared servers below.
        run_one "upload-end-to-end" python3 tests/test_upload_e2e.py
        if serve csp_server.py 8111; then
            run_one "csp"          python3 tests/csp_check.py
            run_one "xss"          python3 tests/xss_attack.py
        fi
        if serve static_server.py 8113; then
            run_one "design"       python3 tests/design_check.py
        fi
        if serve assistant_ui_server.py 8114; then
            run_one "assistant-ui" python3 tests/assistant_ui_check.py
            run_one "help-button"   python3 tests/test_helper.py
        fi
    fi
fi

# --- One summary ----------------------------------------------------------
pass=0; fail=0; skip=0
for r in "${RESULTS[@]}"; do
    case "${r%%|*}" in
        pass) pass=$((pass+1)) ;;
        fail) fail=$((fail+1)) ;;
        skip) skip=$((skip+1)) ;;
    esac
done

echo
echo "=============================================================="
if [ "$FAILED_ANY" -eq 0 ]; then
    printf '  %s   %d suites passed' "$(green 'ALL GOOD')" "$pass"
    [ "$skip" -gt 0 ] && printf ', %d skipped' "$skip"
    echo
    echo
    echo "  Safe to upload. Remember: Commit directly to the main branch,"
    echo "  not a pull request, or git pull on the Pi fetches nothing."
else
    printf '  %s   %d passed, %s\n' "$(red 'SOMETHING FAILED')" "$pass" "$(red "$fail failed")"
    echo
    for r in "${RESULTS[@]}"; do
        [ "${r%%|*}" = "fail" ] && echo "    - ${r#fail|}" | sed 's/|/: /'
    done
    echo
    echo "  Do not upload until these pass. Logs are in $TMP"
    echo "  (that folder is deleted when this script exits — copy them out"
    echo "   first if you need them, or run the failing test on its own.)"
fi
# Leave a note of how this run ended, so tests/package.sh can refuse to
# build a zip from a tree whose tests were failing. A zip went out once
# that way: the suite failed, and the packaging step ran anyway because it
# was a separate command on the next line.
{
  echo "result=$([ "$FAILED_ANY" -eq 0 ] && echo pass || echo fail)"
  echo "when=$(date +%s)"
  echo "version=$(cat "$ROOT/VERSION" 2>/dev/null || echo unknown)"
} > "$ROOT/.last-test-run" 2>/dev/null

exit "$FAILED_ANY"
