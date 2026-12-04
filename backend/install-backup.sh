#!/bin/bash
# ---------------------------------------------------------------------------
# St. Andrews Baptist Church — set up the nightly backup, in one command
#
# Does the whole job: finds the USB stick, shows you what's already on it,
# takes one backup by hand to prove it works, and only then installs the
# timer that runs it every night.
#
# The order matters. Installing a timer first and hoping would give you a
# backup that fails silently at 2am and a false sense of safety. Nothing is
# scheduled here until a real backup has succeeded in front of you.
#
# Run:  sudo /home/church/st-andrews-baptist-church-website-/backend/install-backup.sh
#
# If the stick mounts somewhere the search doesn't cover, point at it:
#   sudo SABC_BACKUP_ROOT=/mnt/whatever .../install-backup.sh
#
# To undo it:
#   sudo systemctl disable --now sabc-backup.timer
#   sudo rm /etc/systemd/system/sabc-backup.{service,timer}
#   sudo systemctl daemon-reload
# ---------------------------------------------------------------------------
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_DIR="/etc/systemd/system"

say()  { echo "  $*"; }
step() { echo; echo "── $* ──"; }
fail() { echo; echo "STOPPED: $*" >&2; echo; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "Run this with sudo."
[ -x "$HERE/backup.sh" ] || fail "Can't find backup.sh next to this script."

echo
echo "============================================================"
echo "  Setting up the nightly backup"
echo "============================================================"

# --- 1. Is there a stick, and what's on it? --------------------------------
step "1 of 4: looking for the USB stick"
FOUND=""
if [ -n "${SABC_BACKUP_ROOT:-}" ]; then
    [ -d "$SABC_BACKUP_ROOT" ] || fail "SABC_BACKUP_ROOT is set to $SABC_BACKUP_ROOT, which isn't a folder."
    FOUND="$SABC_BACKUP_ROOT"
    say "Using the path you gave me rather than searching."
else
    for candidate in /media/*/* /media/* /mnt/usb /mnt/backup; do
        [ -d "$candidate" ] || continue
        FOUND="$candidate"
        break
    done
fi
# Whatever we settled on, backup.sh has to agree with it.
export SABC_BACKUP_ROOT="$FOUND"

if [ -z "$FOUND" ]; then
    echo
    say "No drive found under /media or /mnt."
    say ""
    say "Plug the stick in, wait a few seconds, then check:"
    say "    lsblk"
    say "    ls -la /media/*/*"
    say ""
    say "If lsblk shows the stick but nothing is mounted, it needs mounting"
    say "first. Send me what lsblk prints and I'll tell you the command."
    fail "Nothing to back up to yet."
fi

say "Found: $FOUND"
ITEMS="$(find "$FOUND" -maxdepth 1 -mindepth 1 2>/dev/null | wc -l)"
if [ "$ITEMS" -eq 0 ]; then
    say "It's empty. Nothing of yours to worry about."
else
    say "It already has $ITEMS item(s) on it:"
    find "$FOUND" -maxdepth 1 -mindepth 1 2>/dev/null | head -10 | sed 's|.*/|      |'
    [ "$ITEMS" -gt 10 ] && say "      … and $((ITEMS-10)) more"
    say ""
    say "None of that gets touched. Backups go in their own sabc-backups"
    say "folder, and only ever delete things inside that folder."
fi

FREE="$(df -h "$FOUND" 2>/dev/null | awk 'NR==2{print $4}')"
say "Free space: ${FREE:-unknown}"

# Backing up onto the same card the Pi boots from protects you from nothing.
USB_DEV="$(df "$FOUND"  2>/dev/null | awk 'NR==2{print $1}')"
ROOT_DEV="$(df /        2>/dev/null | awk 'NR==2{print $1}')"
if [ -n "$USB_DEV" ] && [ "$USB_DEV" = "$ROOT_DEV" ]; then
    echo
    say "WARNING: that folder is on the same disk as the Pi itself."
    say "A backup there dies with the SD card. Check the stick is mounted."
    fail "Refusing to schedule a backup onto the Pi's own disk."
fi

# --- Can this stick actually keep the files private? -----------------------
# backup.sh locks the backup down with chmod 600. On FAT32, exFAT and NTFS
# — which is how nearly every USB stick arrives from the shop — chmod is
# silently ignored: those filesystems have no Unix permissions at all, and
# what you get is decided by the mount options instead. The command
# succeeds, reports nothing, and changes nothing.
#
# That matters here more than it usually would. A backup holds every
# admin's password hash, their authenticator secrets, and prayer requests
# people submitted in confidence. This is a drive that gets left in drawers
# and lent to people.
#
# Rather than guess from the filesystem's name, try it and look.
PROBE="$FOUND/.sabc-permission-probe.$$"
PERMS_WORK=0
if ( umask 077; : > "$PROBE" ) 2>/dev/null; then
    chmod 600 "$PROBE" 2>/dev/null
    PROBE_MODE="$(stat -c %a "$PROBE" 2>/dev/null)"
    [ "$PROBE_MODE" = "600" ] && PERMS_WORK=1
    rm -f "$PROBE"
else
    fail "Cannot write to $FOUND. Is the stick read-only, or full?"
fi

FSTYPE="$(findmnt -n -o FSTYPE --target "$FOUND" 2>/dev/null \
          || stat -f -c %T "$FOUND" 2>/dev/null || echo unknown)"

if [ "$PERMS_WORK" -eq 1 ]; then
    say "Filesystem: $FSTYPE — can keep the backup private"
else
    echo
    say "WARNING: this stick cannot keep the backup private."
    say "  Filesystem: $FSTYPE (chmod 600 did not stick — it reported"
    say "  success and the file stayed readable by everyone)."
    say ""
    say "  The backup holds every admin's password hash, their"
    say "  authenticator secrets, and private prayer requests. On this"
    say "  stick, anyone who plugs it into any computer can read all of"
    say "  it. That is a property of the filesystem, not something the"
    say "  backup script can work around."
    say ""
    say "  To fix it, reformat the stick as ext4. THIS ERASES THE STICK,"
    say "  so copy anything you want off it first:"
    say "      lsblk -o NAME,SIZE,FSTYPE,MOUNTPOINT,MODEL"
    say "      # find the stick by its size and model, NOT by guessing."
    say "      # the Pi's own card is mmcblk0 — never touch that one."
    say "      sudo umount $FOUND"
    say "      sudo mkfs.ext4 -L SABC-BACKUP /dev/sdXN     # sdXN = the stick"
    say "      sudo mkdir -p /media/church/SABC-BACKUP"
    say "      sudo mount /dev/sdXN /media/church/SABC-BACKUP"
    say "      sudo chown church:church /media/church/SABC-BACKUP"
    say "  Then run this script again."
    say ""
    if [ "${SABC_ALLOW_WORLD_READABLE_BACKUP:-}" = "yes" ]; then
        say "  SABC_ALLOW_WORLD_READABLE_BACKUP=yes is set, so carrying on."
        say "  Treat this stick as something that must not leave the building."
    else
        fail "Refusing to schedule backups that cannot be kept private.
       Reformat as above, or, if you accept the risk and the stick never
       leaves the building, run it again with:
         sudo SABC_ALLOW_WORLD_READABLE_BACKUP=yes $0"
    fi
fi

# --- 2. Prove it works, before scheduling anything -------------------------
step "2 of 4: taking one backup now, to prove it works"
if ! "$HERE/backup.sh"; then
    echo
    fail "The backup did not complete. Nothing has been scheduled.
       Send me everything above this line and I'll sort it."
fi

# --- 3. Install the timer --------------------------------------------------
step "3 of 4: scheduling it for every night"
for unit in sabc-backup.service sabc-backup.timer; do
    [ -f "$HERE/$unit.example" ] || fail "Missing $unit.example in $HERE"
    cp "$HERE/$unit.example" "$UNIT_DIR/$unit" || fail "Could not write $UNIT_DIR/$unit"
    say "installed $unit"
done
systemctl daemon-reload || fail "systemctl daemon-reload failed."
systemctl enable --now sabc-backup.timer >/dev/null 2>&1 \
    || fail "Could not enable the timer."
say "timer enabled"

# --- 4. Confirm --------------------------------------------------------------
step "4 of 4: checking it's really scheduled"
if ! systemctl is-enabled sabc-backup.timer >/dev/null 2>&1; then
    fail "The timer is installed but not enabled. Try:
       sudo systemctl enable --now sabc-backup.timer"
fi
NEXT="$(systemctl list-timers sabc-backup.timer --no-pager 2>/dev/null | sed -n '2p')"
[ -n "$NEXT" ] && say "$NEXT"

echo
echo "============================================================"
echo "  Done. A backup just ran, and it will run again at 2:20 AM"
echo "  every night. If the Pi is off at that time it catches up"
echo "  on the next boot."
echo
echo "  Backups are on:  $FOUND/sabc-backups"
echo "  Kept for:        30 days"
echo
echo "  Worth doing once, on a quiet evening, so you've seen it:"
echo "      sudo $HERE/restore.sh"
echo "  It lists the backups and asks which one. Type q to quit —"
echo "  that's the practice. It changes nothing unless you type"
echo "  RESTORE in capitals."
echo "============================================================"
echo
exit 0
