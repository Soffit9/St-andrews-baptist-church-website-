#!/bin/bash
# Tests backup.sh and restore.sh against a simulated Pi layout, including a
# real restore and the failure cases. A backup script that has never been
# run is a guess.
set -uo pipefail
# Where the project is, and where to make a mess. Both used to be absolute
# paths baked in from the machine this was written on: the project path meant
# the test read the ORIGINAL copy of the site even when run from a clone — so
# a change made in the clone was invisible and the test passed when it should
# have failed — and the scratch path was a session folder that exists nowhere
# else, including on the Pi.
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH="${TMPDIR:-/tmp}"
LAB="$SCRATCH/backup-lab"
SITE="$LAB/st-andrews-baptist-church-website-"
USB="$LAB/fake-usb"
pass=0; fail=0
check() { if [ "$2" = "yes" ]; then echo "  PASS  $1"; pass=$((pass+1)); else echo "  FAIL  $1"; fail=$((fail+1)); fi; }
yn() { [ "$1" -eq 0 ] && echo yes || echo no; }

rm -rf "$LAB"; mkdir -p "$SITE/backend/data" "$USB"

# Realistic content
echo '{"global":{"logo":"data:image/jpeg;base64,AAAA"},"home":{"welcome_title":"Welcome"}}' > "$SITE/backend/data/sabc_content.json"
echo '[{"id":"p1","name":"Anne Spragg","role":"Head Deacon"}]' > "$SITE/backend/data/sabc_whoswho.json"
echo '[{"id":"g1","photo":"data:image/jpeg;base64,BBBB"}]'     > "$SITE/backend/data/sabc_gallery.json"
echo '{"password_hash":"scrypt:x","secret_key":"abc"}'         > "$SITE/backend/config.json"
echo '{"ladd@x.ca":{"totp_secret":"JBSWY3DPEHPK3PXP"}}'        > "$SITE/backend/credentials.json"
echo '[{"id":"d","name":"Dante","access":"Full Admin"}]'       > "$SITE/backend/admins.json"
echo '[{"id":"o","name":"Owner","email":"owner@test.invalid","access":"Full Admin"},{"id":"e","name":"Editor","email":"editor@test.invalid","access":"Can Edit"}]' > "$SITE/backend/admins.local.json"
chmod 600 "$SITE/backend/admins.local.json"
echo '[{"id":"r1","request":"please pray","consent_given":"2026-11-01"}]' > "$SITE/backend/prayer_requests.json"
echo '{"2026-11-24":["abc123"]}'                                > "$SITE/backend/visits.json"
chmod 600 "$SITE/backend/config.json" "$SITE/backend/credentials.json"

# Point the real scripts at the lab
sed -e "s|^SITE_DIR=.*|SITE_DIR=\"$SITE\"|" \
    $SRC/backend/backup.sh > "$LAB/backup.sh"
sed -e "s|^SITE_DIR=.*|SITE_DIR=\"$SITE\"|" \
    $SRC/backend/restore.sh > "$LAB/restore.sh"
chmod +x "$LAB/backup.sh" "$LAB/restore.sh"

echo "=== 1. A normal backup ==="
OUT="$(SABC_BACKUP_ROOT="$USB" "$LAB/backup.sh" 2>&1)"; rc=$?
echo "$OUT" | sed 's/^/     /'
check "script exits cleanly" "$(yn $rc)"
BK="$(find "$USB/sabc-backups" -maxdepth 1 -type d -name '20*_*' | head -1)"
check "a dated backup folder was made" "$([ -n "$BK" ] && echo yes || echo no)"
check "site content copied" "$([ -f "$BK/data/sabc_content.json" ] && echo yes || echo no)"
check "photos copied" "$([ -f "$BK/data/sabc_gallery.json" ] && echo yes || echo no)"
check "login secrets copied" "$([ -f "$BK/credentials.json" ] && echo yes || echo no)"
check "prayer requests copied" "$([ -f "$BK/prayer_requests.json" ] && echo yes || echo no)"
check "admin roster copied" "$([ -f "$BK/admins.json" ] && echo yes || echo no)"
check "LIVE admin roster copied" "$([ -f "$BK/admins.local.json" ] && echo yes || echo no)"
check "live roster keeps access levels" "$(grep -q 'Can Edit' "$BK/admins.local.json" 2>/dev/null && echo yes || echo no)"
check "it verified the files" "$(echo "$OUT" | grep -q 'all readable' && echo yes || echo no)"
PERM="$(stat -c %a "$BK/credentials.json")"
check "secrets locked to owner only (got $PERM)" "$([ "$PERM" = "600" ] && echo yes || echo no)"
check "left a plain-English note on the stick" "$([ -f "$USB/sabc-backups/WHAT-THIS-IS.txt" ] && echo yes || echo no)"

echo
echo "=== 2. It notices a damaged file instead of reporting success ==="
echo 'this is not json' > "$SITE/backend/data/sabc_whoswho.json"
sleep 1
OUT2="$(SABC_BACKUP_ROOT="$USB" "$LAB/backup.sh" 2>&1)"
check "reports the problem" "$(echo "$OUT2" | grep -q 'PROBLEM' && echo yes || echo no)"
check "does not claim success" "$(echo "$OUT2" | grep -q 'all readable' && echo no || echo yes)"
echo '[{"id":"p1","name":"Anne Spragg","role":"Head Deacon"}]' > "$SITE/backend/data/sabc_whoswho.json"

echo
echo "=== 3. No USB plugged in ==="
sed -e "s|^SITE_DIR=.*|SITE_DIR=\"$SITE\"|" \
    $SRC/backend/backup.sh > "$LAB/backup_nousb.sh"
chmod +x "$LAB/backup_nousb.sh"
OUT3="$(SABC_BACKUP_ROOT="$LAB/not-there" "$LAB/backup_nousb.sh" 2>&1)"; rc3=$?
check "fails loudly rather than silently" "$([ $rc3 -ne 0 ] && echo yes || echo no)"
check "says what to do about it" "$(echo "$OUT3" | grep -qi 'does not exist\|Plug it in' && echo yes || echo no)"

echo
echo "=== 4. A REAL restore ==="
sleep 1
SABC_BACKUP_ROOT="$USB" "$LAB/backup.sh" >/dev/null 2>&1          # a known-good backup to go back to
GOOD="$(find "$USB/sabc-backups" -maxdepth 1 -type d -name '20*_*' | sort | tail -1)"
# Now simulate someone wrecking the live site
echo '{"global":{},"home":{"welcome_title":"WRECKED"}}' > "$SITE/backend/data/sabc_content.json"
rm -f "$SITE/backend/data/sabc_whoswho.json"
echo "  (live site now wrecked: welcome text changed, Who's Who deleted)"
IDX=$(find "$USB/sabc-backups" -maxdepth 1 -type d -name '20*_*' | sort -r | grep -n "^$GOOD$" | cut -d: -f1)
OUT4="$(printf '%s\nRESTORE\n' "$IDX" | SABC_BACKUP_ROOT="$USB" "$LAB/restore.sh" 2>&1)"
echo "$OUT4" | tail -6 | sed 's/^/     /'
check "welcome text came back" "$(grep -q 'Welcome' "$SITE/backend/data/sabc_content.json" 2>/dev/null && echo yes || echo no)"
check "deleted Who's Who came back" "$([ -f "$SITE/backend/data/sabc_whoswho.json" ] && echo yes || echo no)"
check "wrecked version is gone" "$(grep -q 'WRECKED' "$SITE/backend/data/sabc_content.json" 2>/dev/null && echo no || echo yes)"
check "kept a safety copy of the wrecked state" "$(find "$USB/sabc-backups" -maxdepth 1 -name 'before-restore-*' | grep -q . && echo yes || echo no)"
SAFE="$(find "$USB/sabc-backups" -maxdepth 1 -name 'before-restore-*' | head -1)"
check "safety copy really holds the wrecked version" "$(grep -q 'WRECKED' "$SAFE/data/sabc_content.json" 2>/dev/null && echo yes || echo no)"

echo
echo "=== 5. Quitting the restore changes nothing ==="
BEFORE="$(cat "$SITE/backend/data/sabc_content.json")"
printf 'q\n' | SABC_BACKUP_ROOT="$USB" "$LAB/restore.sh" >/dev/null 2>&1
check "site untouched after quitting" "$([ "$BEFORE" = "$(cat "$SITE/backend/data/sabc_content.json")" ] && echo yes || echo no)"

echo
echo "=== 6. A drive that silently ignores permissions ==="
# backup.sh locks the backup down with chmod 600. On FAT32, exFAT and NTFS
# — how nearly every USB stick arrives — chmod reports success and does
# nothing, because those filesystems have no Unix permissions at all.
# install-backup.sh refuses to schedule onto such a stick, but somebody can
# swap the stick afterwards, so the nightly run has to notice too. A backup
# holds every password hash and every prayer request; "chmod said OK" is not
# the same as "the files are private".
#
# `stat` is stubbed rather than a real FAT filesystem being mounted, because
# dosfstools isn't available here. So this proves backup.sh reacts to a
# filesystem that ignores permissions — not that FAT behaves that way, which
# is documented and not this script's to prove.
BIN6="$LAB/bin6"; mkdir -p "$BIN6"
cat > "$BIN6/stat" <<'EOF'
#!/bin/bash
# Report a world-readable mode for the backup's own json files only.
prev=""
for a in "$@"; do
    if [ "$prev" = "%a" ]; then
        case "$a" in
            */sabc-backups/*.json) echo 644; exit 0 ;;
        esac
    fi
    prev="$a"
done
exec /usr/bin/stat "$@"
EOF
chmod +x "$BIN6/stat"

OUT6="$(PATH="$BIN6:$PATH" SABC_BACKUP_ROOT="$USB" "$LAB/backup.sh" 2>&1)"; rc6=$?
check "the backup still runs" "$(yn $rc6)"
check "but warns the drive can't keep it private" "$(echo "$OUT6" | grep -qi 'cannot keep the backup private' && echo yes || echo no)"
check "says what it found instead of 600" "$(echo "$OUT6" | grep -q '644' && echo yes || echo no)"
check "names what is exposed" "$(echo "$OUT6" | grep -qi 'prayer request' && echo yes || echo no)"
check "and says how to fix it" "$(echo "$OUT6" | grep -qi 'ext4' && echo yes || echo no)"
rm -rf "$BIN6"

# And on a normal filesystem it must stay quiet — a warning that always
# fires is a warning nobody reads.
OUT6b="$(SABC_BACKUP_ROOT="$USB" "$LAB/backup.sh" 2>&1)"
check "silent on a drive that does keep permissions" "$(echo "$OUT6b" | grep -qi 'cannot keep the backup private' && echo no || echo yes)"

echo
echo "============================================================"
echo "PASSED: $pass    FAILED: $fail"
echo "============================================================"
exit $([ "$fail" -eq 0 ] && echo 0 || echo 1)
