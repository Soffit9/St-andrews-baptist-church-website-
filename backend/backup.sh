#!/bin/bash
# ---------------------------------------------------------------------------
# St. Andrews Baptist Church — nightly backup
#
# Copies everything the church would actually lose if the Pi's SD card died:
# all site content, photos, prayer requests, visitor counts, the admin roster
# and the login secrets. None of that is in git — git only has the code.
#
# Run by hand:        sudo /home/church/st-andrews-baptist-church-website-/backend/backup.sh
# Runs nightly via:   sabc-backup.timer
# Check it ran:       sudo journalctl -u sabc-backup -n 30 --no-pager
# ---------------------------------------------------------------------------
set -uo pipefail

SITE_DIR="/home/church/st-andrews-baptist-church-website-"
SOURCE_DIR="$SITE_DIR/backend"

# Where backups go. Leave blank to auto-find a plugged-in USB stick.
# To pin it to one drive, put the full path here, e.g.
#   BACKUP_ROOT="/media/church/SABC-BACKUP"
# Blank means "go and find the USB stick". Set SABC_BACKUP_ROOT in the
# environment to point somewhere specific instead — useful if the stick
# mounts under a path the search below doesn't cover.
BACKUP_ROOT="${SABC_BACKUP_ROOT:-}"

KEEP_DAYS=30          # keep a month of nightly copies
LOG_TAG="sabc-backup"

log()  { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }
fail() { log "FAILED: $*"; exit 1; }

# --- Find somewhere to write to -------------------------------------------
if [ -z "$BACKUP_ROOT" ]; then
    # Pi OS mounts USB sticks under /media/<user>/<label>. Take the first
    # one that is actually writable.
    for candidate in /media/*/* /media/* /mnt/usb /mnt/backup; do
        if [ -d "$candidate" ] && [ -w "$candidate" ]; then
            BACKUP_ROOT="$candidate"
            break
        fi
    done
fi

[ -z "$BACKUP_ROOT" ] && fail "No USB drive found. Plug it in, or set BACKUP_ROOT at the top of this script."
[ -d "$BACKUP_ROOT" ] || fail "Backup location does not exist: $BACKUP_ROOT"
[ -w "$BACKUP_ROOT" ] || fail "Cannot write to $BACKUP_ROOT (permissions?)"
[ -d "$SOURCE_DIR" ]  || fail "Cannot find the site at $SOURCE_DIR"

# A USB stick that silently unmounted can leave an empty folder behind that
# still looks writable — and then backups quietly go to the SD card instead,
# which defeats the whole point. Check it is a real separate drive.
if [ "$(stat -c %d "$BACKUP_ROOT")" = "$(stat -c %d /)" ]; then
    log "WARNING: $BACKUP_ROOT is on the same drive as the system."
    log "         If the SD card fails, this backup dies with it."
    log "         Check the USB stick is actually mounted: lsblk"
fi

DEST="$BACKUP_ROOT/sabc-backups"
STAMP="$(date '+%Y-%m-%d_%H%M')"
TARGET="$DEST/$STAMP"

mkdir -p "$TARGET" || fail "Could not create $TARGET"

log "Backing up to $TARGET"

# --- Copy the things that matter ------------------------------------------
# data/ is all the site content: photos, events, Who's Who, newsletters,
# ministries, the sermon archive, the calendar and the change log.
copied=0
if [ -d "$SOURCE_DIR/data" ]; then
    cp -r "$SOURCE_DIR/data" "$TARGET/" && copied=$((copied+1))
    log "  site content (data/)            $(du -sh "$TARGET/data" 2>/dev/null | cut -f1)"
else
    log "  WARNING: no data/ folder found — nothing has been saved in the admin yet?"
fi

# uploads/ is every photo on the site. Photos used to live inside data/ as
# base64 text, so they were backed up as part of it; now they are real files
# and have to be copied in their own right. Miss this and a restore brings
# back a site with every picture gone.
if [ -d "$SOURCE_DIR/uploads" ]; then
    cp -r "$SOURCE_DIR/uploads" "$TARGET/" && copied=$((copied+1))
    log "  photos (uploads/)               $(du -sh "$TARGET/uploads" 2>/dev/null | cut -f1), $(find "$TARGET/uploads" -type f | wc -l) files"
fi

# admins.local.json is the LIVE roster of who has access. It replaced the
# git-tracked admins.json, which is now only a template for a fresh install
# — so missing it here would mean a restore brought back the template and
# everyone's access level with it.
for f in config.json credentials.json admins.local.json admins.json prayer_requests.json visits.json; do
    if [ -f "$SOURCE_DIR/$f" ]; then
        cp "$SOURCE_DIR/$f" "$TARGET/" && copied=$((copied+1))
        log "  $f"
    fi
done

[ "$copied" -eq 0 ] && fail "Nothing was copied. Is $SOURCE_DIR the right folder?"

# --- Lock it down ----------------------------------------------------------
# These files hold password hashes, 2FA secrets and private prayer requests.
# A USB stick gets left in drawers and lent to people.
chmod 700 "$TARGET" 2>/dev/null
chmod 600 "$TARGET"/*.json 2>/dev/null
find "$TARGET/data" -type f -exec chmod 600 {} \; 2>/dev/null
find "$TARGET/uploads" -type f -exec chmod 600 {} \; 2>/dev/null

# Did that actually do anything? On FAT32, exFAT and NTFS — how nearly every
# USB stick arrives — chmod is silently ignored, because those filesystems
# have no Unix permissions; the mount options decide instead. The command
# succeeds and changes nothing, so the four lines above can give a false
# sense of having locked the backup down.
#
# install-backup.sh refuses to schedule onto such a stick, but somebody can
# always swap the stick afterwards, and a nightly job that quietly started
# publishing password hashes and prayer requests to any computer the drive
# is plugged into is not something to find out about later. Check and say so.
probe="$(find "$TARGET" -maxdepth 1 -name "*.json" -type f 2>/dev/null | head -1)"
if [ -n "$probe" ]; then
    mode="$(stat -c %a "$probe" 2>/dev/null)"
    if [ -n "$mode" ] && [ "$mode" != "600" ]; then
        log "  WARNING: this drive cannot keep the backup private."
        log "           chmod 600 left it as $mode — the filesystem is"
        log "           ignoring permissions (FAT/exFAT/NTFS do)."
        log "           Anyone who plugs this drive in can read every"
        log "           password hash and prayer request on it."
        log "           Fix: reformat the stick as ext4, then re-run"
        log "           install-backup.sh. It explains the steps."
    fi
fi

# --- Prove it worked -------------------------------------------------------
# A backup nobody checks is a guess. Verify the files are really there and
# are not empty, and that the JSON actually parses.
problems=0
while IFS= read -r file; do
    if [ ! -s "$file" ]; then
        log "  PROBLEM: $(basename "$file") is empty"
        problems=$((problems+1))
    elif ! python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$file" 2>/dev/null; then
        log "  PROBLEM: $(basename "$file") is not valid JSON"
        problems=$((problems+1))
    fi
done < <(find "$TARGET" -name "*.json" -type f)

SIZE="$(du -sh "$TARGET" 2>/dev/null | cut -f1)"
COUNT="$(find "$TARGET" -type f | wc -l)"

if [ "$problems" -gt 0 ]; then
    log "Finished WITH $problems PROBLEM(S) — $COUNT files, $SIZE"
else
    log "Backup OK — $COUNT files, $SIZE, all readable"
fi

# --- Tidy up old backups ---------------------------------------------------
# Only ever delete our own dated folders, and only after a successful run.
if [ "$problems" -eq 0 ]; then
    removed=0
    while IFS= read -r old; do
        rm -rf "$old" && removed=$((removed+1))
    done < <(find "$DEST" -maxdepth 1 -type d -name "20*_*" -mtime +$KEEP_DAYS 2>/dev/null)
    [ "$removed" -gt 0 ] && log "Removed $removed backup(s) older than $KEEP_DAYS days"
fi

# Leave a plain-English note on the stick so whoever finds it knows what it is
# and how to get the website back.
cat > "$DEST/WHAT-THIS-IS.txt" <<'NOTE'
St. Andrews Baptist Church — website backups
============================================

Each dated folder is a complete copy of the church website's content as it
was on that night: photos, events, Who's Who, newsletters, the sermon
archive, prayer requests and the admin accounts.

These files are PRIVATE. They contain prayer requests people submitted in
confidence, and the scrambled passwords for the admin accounts. Do not share
this drive or copy it onto a shared computer.

To put a backup back on the website, run this on the Raspberry Pi:

    sudo /home/church/st-andrews-baptist-church-website-/backend/restore.sh

It will list the backups and ask which one you want.

Questions: Dante McLaughlin
NOTE

log "Done."
exit 0
