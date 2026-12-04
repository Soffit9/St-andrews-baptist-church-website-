#!/bin/bash
# Tests install-backup.sh. The property that matters is the ordering: it
# must refuse to schedule anything unless a real backup has already
# succeeded, because a timer that fails silently at 2am is worse than no
# timer at all.
#
# systemctl isn't available here, so it's stubbed and the calls are
# recorded. That's enough to prove WHETHER scheduling was attempted, which
# is the thing being tested.
set -uo pipefail
# Where the project is, and where to make a mess. Both used to be absolute
# paths baked in from the machine this was written on: the project path meant
# the test read the ORIGINAL copy of the site even when run from a clone — so
# a change made in the clone was invisible and the test passed when it should
# have failed — and the scratch path was a session folder that exists nowhere
# else, including on the Pi.
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH="${TMPDIR:-/tmp}"
LAB="$SCRATCH/installer-lab"
SITE="$LAB/site"
USB="$LAB/fake-usb"
BIN="$LAB/bin"
pass=0; fail=0
check() { if [ "$2" = "yes" ]; then echo "  PASS  $1"; pass=$((pass+1));
          else echo "  FAIL  $1"; fail=$((fail+1)); fi; }

umount "$USB" 2>/dev/null
rm -rf "$LAB"; mkdir -p "$SITE/backend/data" "$USB" "$BIN" "$LAB/units"

# The installer refuses to back up onto the same disk the Pi boots from,
# which is correct and would fire on any folder inside this container. So
# the fake stick has to be a genuinely separate filesystem for the test to
# reach the rest of the script.
if ! mount -t tmpfs -o size=32m tmpfs "$USB" 2>/dev/null; then
    echo "  SKIP  cannot mount a tmpfs here, so the same-disk guard can't be"
    echo "        tested properly. Run this as root."
    exit 77
fi
trap 'umount "$USB" 2>/dev/null' EXIT

# A plausible site
echo '{"home":{"welcome_title":"Welcome"}}' > "$SITE/backend/data/sabc_content.json"
echo '{"secret_key":"x"}'                   > "$SITE/backend/config.json"
echo '[{"id":"o","access":"Full Admin"}]'   > "$SITE/backend/admins.local.json"
cp $SRC/backend/sabc-backup.service.example "$SITE/backend/"
cp $SRC/backend/sabc-backup.timer.example   "$SITE/backend/"

# Point backup.sh at the lab
sed -e "s|^SITE_DIR=.*|SITE_DIR=\"$SITE\"|" \
    $SRC/backend/backup.sh > "$SITE/backend/backup.sh"
chmod +x "$SITE/backend/backup.sh"

# Stub systemctl so we can see what it was asked to do
cat > "$BIN/systemctl" <<EOF
#!/bin/bash
echo "systemctl \$*" >> "$LAB/systemctl.log"
case "\$1" in
  is-enabled) exit 0 ;;
  list-timers) echo "NEXT  LEFT  LAST  PASSED  UNIT  ACTIVATES"
               echo "Thu 02:20  8h  -  -  sabc-backup.timer  sabc-backup.service" ;;
esac
exit 0
EOF
chmod +x "$BIN/systemctl"

make_installer() {   # $1 = unit dir to write into
    sed -e "s|^UNIT_DIR=.*|UNIT_DIR=\"$1\"|" \
        $SRC/backend/install-backup.sh > "$SITE/backend/install-backup.sh"
    chmod +x "$SITE/backend/install-backup.sh"
}
make_installer "$LAB/units"

echo "=== 1. The happy path ==="
OUT="$(PATH="$BIN:$PATH" SABC_BACKUP_ROOT="$USB" "$SITE/backend/install-backup.sh" 2>&1)"; rc=$?
echo "$OUT" | grep -E '^(  Found|  Free|  It|  timer|  installed|── )' | head -10 | sed 's/^/     /'
check "exits cleanly" "$([ $rc -eq 0 ] && echo yes || echo no)"
check "found the stick" "$(echo "$OUT" | grep -q "Found: $USB" && echo yes || echo no)"
check "took a real backup first" "$(find "$USB/sabc-backups" -maxdepth 1 -type d -name '20*_*' | grep -q . && echo yes || echo no)"
check "installed the service unit" "$([ -f "$LAB/units/sabc-backup.service" ] && echo yes || echo no)"
check "installed the timer unit" "$([ -f "$LAB/units/sabc-backup.timer" ] && echo yes || echo no)"
check "enabled the timer" "$(grep -q 'enable --now sabc-backup.timer' "$LAB/systemctl.log" && echo yes || echo no)"
check "reloaded systemd first" "$(grep -q 'daemon-reload' "$LAB/systemctl.log" && echo yes || echo no)"
check "told you where the backups are" "$(echo "$OUT" | grep -q 'sabc-backups' && echo yes || echo no)"
check "pointed you at the restore practice" "$(echo "$OUT" | grep -q 'restore.sh' && echo yes || echo no)"

echo
echo "=== 2. It reports what was already on the stick ==="
rm -rf "$LAB/units" "$LAB/systemctl.log"; mkdir -p "$LAB/units"
mkdir -p "$USB/Holiday Photos"; echo hi > "$USB/taxes-2025.pdf"
OUT2="$(PATH="$BIN:$PATH" SABC_BACKUP_ROOT="$USB" "$SITE/backend/install-backup.sh" 2>&1)"
check "lists the existing files" "$(echo "$OUT2" | grep -q 'taxes-2025.pdf' && echo yes || echo no)"
check "promises not to touch them" "$(echo "$OUT2" | grep -q 'None of that gets touched' && echo yes || echo no)"
check "the existing files really are untouched" "$([ -f "$USB/taxes-2025.pdf" ] && [ -d "$USB/Holiday Photos" ] && echo yes || echo no)"

echo
echo "=== 3. No stick: it must NOT schedule anything ==="
rm -rf "$LAB/units" "$LAB/systemctl.log"; mkdir -p "$LAB/units"
sed -e "s|^SITE_DIR=.*|SITE_DIR=\"$SITE\"|" \
    $SRC/backend/backup.sh > "$SITE/backend/backup.sh"
chmod +x "$SITE/backend/backup.sh"
# Hide the fake usb so the finder can't see it either
umount "$USB" 2>/dev/null   # unplug it
sed -e "s|^UNIT_DIR=.*|UNIT_DIR=\"$LAB/units\"|" \
    -e 's|for candidate in /media/\*/\* /media/\* /mnt/usb /mnt/backup; do|for candidate in /nonexistent-a /nonexistent-b; do|' \
    $SRC/backend/install-backup.sh > "$SITE/backend/install-nostick.sh"
chmod +x "$SITE/backend/install-nostick.sh"
OUT3="$(PATH="$BIN:$PATH" "$SITE/backend/install-nostick.sh" 2>&1)"; rc3=$?
check "exits with an error" "$([ $rc3 -ne 0 ] && echo yes || echo no)"
check "says the drive wasn't found" "$(echo "$OUT3" | grep -qi 'No drive found' && echo yes || echo no)"
check "tells you what to run next" "$(echo "$OUT3" | grep -q 'lsblk' && echo yes || echo no)"
check "NOTHING was scheduled" "$([ ! -f "$LAB/units/sabc-backup.timer" ] && echo yes || echo no)"
check "systemctl was never called" "$([ ! -f "$LAB/systemctl.log" ] && echo yes || echo no)"
mount -t tmpfs -o size=32m tmpfs "$USB" 2>/dev/null   # plug it back in

echo
echo "=== 4. Backup fails: it must NOT schedule anything ==="
rm -rf "$LAB/units" "$LAB/systemctl.log"; mkdir -p "$LAB/units"
make_installer "$LAB/units"
printf '#!/bin/bash\necho "PROBLEM: the content is damaged" >&2\nexit 1\n' > "$SITE/backend/backup.sh"
chmod +x "$SITE/backend/backup.sh"
OUT4="$(PATH="$BIN:$PATH" SABC_BACKUP_ROOT="$USB" "$SITE/backend/install-backup.sh" 2>&1)"; rc4=$?
check "exits with an error" "$([ $rc4 -ne 0 ] && echo yes || echo no)"
check "says nothing was scheduled" "$(echo "$OUT4" | grep -q 'Nothing has been scheduled' && echo yes || echo no)"
check "NO timer was installed" "$([ ! -f "$LAB/units/sabc-backup.timer" ] && echo yes || echo no)"
check "systemctl was never called" "$([ ! -f "$LAB/systemctl.log" ] && echo yes || echo no)"

echo
echo "=== 5. A stick that can't keep the backup private ==="
# Nearly every USB stick arrives formatted FAT32 or exFAT, and on those
# chmod is silently ignored — it reports success and changes nothing. The
# backup holds every admin's password hash, their authenticator secrets and
# private prayer requests, so a drive that can't protect them must not be
# scheduled.
#
# This stubs `stat` rather than mounting a real FAT filesystem, because
# dosfstools isn't available here. So it proves the script reacts correctly
# to a filesystem that ignores permissions, not that the kernel behaves that
# way on FAT — which is documented behaviour and not this script's to prove.
rm -rf "$LAB/units" "$LAB/systemctl.log"; mkdir -p "$LAB/units"
cp $SRC/backend/backup.sh "$SITE/backend/backup.sh.orig"
sed -e "s|^SITE_DIR=.*|SITE_DIR=\"$SITE\"|" \
    $SRC/backend/backup.sh > "$SITE/backend/backup.sh"
chmod +x "$SITE/backend/backup.sh"
make_installer "$LAB/units"

# Report 644 for the probe file, 600 for anything else, so only the
# permission test is affected.
cat > "$BIN/stat" <<'EOF'
#!/bin/bash
for a in "$@"; do
    case "$a" in
        *sabc-permission-probe*) echo 644; exit 0 ;;
    esac
done
exec /usr/bin/stat "$@"
EOF
chmod +x "$BIN/stat"

OUT5="$(PATH="$BIN:$PATH" SABC_BACKUP_ROOT="$USB" "$SITE/backend/install-backup.sh" 2>&1)"; rc5=$?
check "exits with an error" "$([ $rc5 -ne 0 ] && echo yes || echo no)"
check "says the stick can't keep it private" "$(echo "$OUT5" | grep -qi 'cannot keep the backup private' && echo yes || echo no)"
check "explains what is at stake" "$(echo "$OUT5" | grep -qi 'prayer requests' && echo yes || echo no)"
check "gives the reformat steps" "$(echo "$OUT5" | grep -q 'mkfs.ext4' && echo yes || echo no)"
check "warns which device NOT to touch" "$(echo "$OUT5" | grep -q 'mmcblk0' && echo yes || echo no)"
check "NO timer was installed" "$([ ! -f "$LAB/units/sabc-backup.timer" ] && echo yes || echo no)"
check "systemctl was never called" "$([ ! -f "$LAB/systemctl.log" ] && echo yes || echo no)"

echo
echo "=== 6. ...unless you say you accept that ==="
rm -rf "$LAB/units" "$LAB/systemctl.log"; mkdir -p "$LAB/units"
make_installer "$LAB/units"
OUT6="$(PATH="$BIN:$PATH" SABC_BACKUP_ROOT="$USB" \
        SABC_ALLOW_WORLD_READABLE_BACKUP=yes \
        "$SITE/backend/install-backup.sh" 2>&1)"; rc6=$?
check "then it goes ahead" "$([ $rc6 -eq 0 ] && echo yes || echo no)"
check "but still says the backup isn't private" "$(echo "$OUT6" | grep -qi 'cannot keep the backup private' && echo yes || echo no)"
check "and tells you to keep the stick in the building" "$(echo "$OUT6" | grep -qi 'leave the building' && echo yes || echo no)"
check "the timer IS installed this time" "$([ -f "$LAB/units/sabc-backup.timer" ] && echo yes || echo no)"
rm -f "$BIN/stat"

echo
echo "============================================================"
echo "PASSED: $pass    FAILED: $fail"
echo "============================================================"
exit $([ "$fail" -eq 0 ] && echo 0 || echo 1)
