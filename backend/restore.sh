#!/bin/bash
# ---------------------------------------------------------------------------
# St. Andrews Baptist Church — restore from a backup
#
# A backup you have never restored is a guess. This is the other half, and
# it is worth doing a practice run once so you are not reading it for the
# first time on the day the SD card dies.
#
# Run:  sudo /home/church/st-andrews-baptist-church-website-/backend/restore.sh
# ---------------------------------------------------------------------------
set -uo pipefail

SITE_DIR="/home/church/st-andrews-baptist-church-website-"
TARGET_DIR="$SITE_DIR/backend"
# Blank = look for a USB stick, same as backup.sh. SABC_BACKUP_ROOT
# overrides it if the stick lives somewhere the search doesn't cover.
BACKUP_ROOT="${SABC_BACKUP_ROOT:-}"

log()  { echo "[$(date '+%H:%M:%S')] $*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "Run this with sudo."

# --- Find the backups ------------------------------------------------------
if [ -z "$BACKUP_ROOT" ]; then
    for candidate in /media/*/* /media/* /mnt/usb /mnt/backup; do
        if [ -d "$candidate/sabc-backups" ]; then
            BACKUP_ROOT="$candidate"
            break
        fi
    done
fi
[ -z "$BACKUP_ROOT" ] && fail "No backup drive found. Is the USB stick plugged in?"

DEST="$BACKUP_ROOT/sabc-backups"
[ -d "$DEST" ] || fail "No backups at $DEST"

mapfile -t BACKUPS < <(find "$DEST" -maxdepth 1 -type d -name "20*_*" | sort -r)
[ "${#BACKUPS[@]}" -eq 0 ] && fail "No backups found in $DEST"

echo
echo "Backups available on $BACKUP_ROOT:"
echo
for i in "${!BACKUPS[@]}"; do
    b="${BACKUPS[$i]}"
    printf "  %2d)  %s   (%s, %s files)\n" \
        "$((i+1))" \
        "$(basename "$b" | sed 's/_/  /')" \
        "$(du -sh "$b" 2>/dev/null | cut -f1)" \
        "$(find "$b" -type f | wc -l)"
done
echo

read -rp "Which one do you want to restore? (number, or q to quit): " choice
[ "$choice" = "q" ] && { echo "Nothing changed."; exit 0; }
[[ "$choice" =~ ^[0-9]+$ ]] || fail "That wasn't a number."
[ "$choice" -ge 1 ] && [ "$choice" -le "${#BACKUPS[@]}" ] || fail "No backup number $choice."

CHOSEN="${BACKUPS[$((choice-1))]}"
echo
echo "About to restore:  $(basename "$CHOSEN")"
echo "Onto:              $TARGET_DIR"
echo
echo "This REPLACES the website's current content with that night's copy."
echo "Anything added since then will be gone."
echo
read -rp "Type RESTORE to go ahead: " confirm
[ "$confirm" = "RESTORE" ] || { echo "Nothing changed."; exit 0; }

# --- Safety net: keep what is there now ------------------------------------
# If the chosen backup turns out to be the wrong one, this is the way back.
SAFETY="$DEST/before-restore-$(date '+%Y-%m-%d_%H%M')"
log "Saving the current content first, to $SAFETY"
mkdir -p "$SAFETY"
[ -d "$TARGET_DIR/data" ] && cp -r "$TARGET_DIR/data" "$SAFETY/" 2>/dev/null
[ -d "$TARGET_DIR/uploads" ] && cp -r "$TARGET_DIR/uploads" "$SAFETY/" 2>/dev/null
for f in config.json credentials.json admins.local.json admins.json prayer_requests.json visits.json; do
    [ -f "$TARGET_DIR/$f" ] && cp "$TARGET_DIR/$f" "$SAFETY/" 2>/dev/null
done
chmod -R 700 "$SAFETY" 2>/dev/null

# --- Stop the site while files move ---------------------------------------
log "Stopping the website"
systemctl stop sabc-backend 2>/dev/null

# --- Restore ---------------------------------------------------------------
if [ -d "$CHOSEN/data" ]; then
    rm -rf "$TARGET_DIR/data"
    cp -r "$CHOSEN/data" "$TARGET_DIR/" || fail "Could not restore data/"
    log "Restored site content"
fi
# The photos, which live outside data/ as real files.
if [ -d "$CHOSEN/uploads" ]; then
    rm -rf "$TARGET_DIR/uploads"
    cp -r "$CHOSEN/uploads" "$TARGET_DIR/" || fail "Could not restore uploads/"
    log "Restored photos ($(find "$TARGET_DIR/uploads" -type f | wc -l) files)"
fi
for f in config.json credentials.json admins.local.json admins.json prayer_requests.json visits.json; do
    if [ -f "$CHOSEN/$f" ]; then
        cp "$CHOSEN/$f" "$TARGET_DIR/" && log "Restored $f"
    fi
done

# --- Put ownership and permissions back -----------------------------------
# Restored files arrive owned by root; the website runs as 'church'.
chown -R church:church "$TARGET_DIR/data" 2>/dev/null
chmod -R u+rwX,go-rwx "$TARGET_DIR/data" 2>/dev/null
# Photos are served to the public, so they are readable rather than locked
# to the owner the way the content files are.
chown -R church:church "$TARGET_DIR/uploads" 2>/dev/null
chmod -R u+rwX,go+rX "$TARGET_DIR/uploads" 2>/dev/null
for f in config.json credentials.json admins.local.json prayer_requests.json visits.json; do
    [ -f "$TARGET_DIR/$f" ] && { chown church:church "$TARGET_DIR/$f"; chmod 600 "$TARGET_DIR/$f"; }
done
[ -f "$TARGET_DIR/admins.json" ] && { chown church:church "$TARGET_DIR/admins.json"; chmod 644 "$TARGET_DIR/admins.json"; }

log "Starting the website"
systemctl start sabc-backend 2>/dev/null
sleep 3

if curl -fsS localhost/api/version >/dev/null 2>&1; then
    echo
    log "Restored, and the website is answering again."
    echo
    echo "Open the site and check the content looks right."
    echo "If this was the wrong backup, the previous state is at:"
    echo "  $SAFETY"
else
    echo
    log "Restored, but the website is NOT answering. Check with:"
    echo "  sudo systemctl status sabc-backend"
    echo "  sudo journalctl -u sabc-backend -n 40 --no-pager"
fi
exit 0
