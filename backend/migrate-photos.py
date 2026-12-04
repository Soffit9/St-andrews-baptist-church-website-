"""Moves photos out of the store JSON and into real files. Run once.

Photos were stored as base64 text inside the store files — every photo in
one JSON document, re-sent whole on every save and re-parsed on every read.
That is why the gallery reached roughly 27MB.

This finds every embedded photo, writes it as a real file through the same
code path the upload route uses, and replaces it with a short URL.

It is careful in three ways, because losing the congregation's photos is
not a recoverable mistake:

  * everything is copied aside before a single file is written
  * every photo is counted in and counted out, and nothing is saved unless
    those two numbers match
  * running it twice does nothing the second time

Run:  sudo -u church backend/venv/bin/python backend/migrate-photos.py
      sudo -u church backend/venv/bin/python backend/migrate-photos.py --dry-run
"""
import io
import json
import os
import re
import shutil
import stat as stat_module
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import app as backend                      # noqa: E402  (needs the path above)

DATA_DIR = backend.DATA_DIR
DRY_RUN = "--dry-run" in sys.argv
DATA_URI = re.compile(r"^data:image/[a-zA-Z0-9.+-]+;base64,")

stored, failed, already = 0, 0, 0
problems = []


def convert(value, where):
    """Swap one base64 photo for a stored file. Returns the new value."""
    global stored, failed, already
    if not isinstance(value, str):
        return value
    if value.startswith("/uploads/"):
        already += 1
        return value
    if not DATA_URI.match(value):
        return value

    import base64 as b64
    try:
        raw = b64.b64decode(value.split(",", 1)[1], validate=False)
    except Exception as exc:
        failed += 1
        problems.append(f"{where}: could not decode ({exc})")
        return value

    if DRY_RUN:
        stored += 1
        return value

    url, error = backend.upload_store_image(raw)
    if error:
        failed += 1
        problems.append(f"{where}: {error}")
        return value                       # leave the original in place

    # Confirm it really landed before we agree to drop the original.
    written = backend.UPLOADS_DIR / url.rsplit("/", 1)[-1]
    if not written.is_file() or written.stat().st_size == 0:
        failed += 1
        problems.append(f"{where}: the file did not get written")
        return value

    stored += 1
    return url


def walk(node, where="", depth=0):
    if depth > 12:
        return node
    if isinstance(node, str):
        return convert(node, where or "(top level)")
    if isinstance(node, list):
        return [walk(v, f"{where}[{i}]", depth + 1) for i, v in enumerate(node)]
    if isinstance(node, dict):
        return {k: walk(v, f"{where}.{k}" if where else k, depth + 1)
                for k, v in node.items()}
    return node


def count_photos(node, depth=0):
    if depth > 12:
        return 0
    if isinstance(node, str):
        return 1 if (DATA_URI.match(node) or node.startswith("/uploads/")) else 0
    if isinstance(node, list):
        return sum(count_photos(v, depth + 1) for v in node)
    if isinstance(node, dict):
        return sum(count_photos(v, depth + 1) for v in node.values())
    return 0


print()
print("=" * 64)
print("  Moving photos out of the store files" + ("  (DRY RUN)" if DRY_RUN else ""))
print("=" * 64)
print()

files = sorted(DATA_DIR.glob("*.json")) if DATA_DIR.is_dir() else []
if not files:
    print(f"  Nothing in {DATA_DIR}. Nothing to do.")
    sys.exit(0)

# --- Am I allowed to rewrite these, as the right user? --------------------
# This rewrites every content file. Each rewrite is a rename, which means
# the new file belongs to whoever is running this. If that is not the user
# the website runs as, the site keeps serving but can no longer save — and
# the first anybody hears of it is a volunteer saying "my edit didn't
# stick". Refuse up front with the command that works, rather than
# half-finishing and leaving that behind.
if not DRY_RUN:
    me = os.geteuid()
    owners = {f.stat().st_uid for f in files}
    if me != 0 and not owners <= {me}:
        import pwd
        def who(uid):
            try:
                return pwd.getpwuid(uid).pw_name
            except KeyError:
                return f"uid {uid}"
        owner_names = ", ".join(sorted(who(u) for u in owners))
        print(f"  The content files belong to: {owner_names}")
        print(f"  You are running as:          {who(me)}")
        print()
        print("  Rewriting them as you would hand them to you, and then the")
        print("  website — which runs as 'church' — could no longer save")
        print("  anything. Nothing has been changed.")
        print()
        print("  Run it as that user instead:")
        print(f"    sudo -u {owner_names.split(',')[0].strip()} "
              f"{sys.executable} {Path(__file__).name}")
        print()
        print("  (From the backend folder. Add --dry-run first if you want to")
        print("   see what it would do without changing anything.)")
        sys.exit(1)

# --- Copy everything aside first ------------------------------------------
if not DRY_RUN:
    # Stamped to the minute, so running this twice in a row — which is the
    # normal thing to do if the first run looked odd — would otherwise land
    # on a folder that already exists and crash. Never overwrite an existing
    # safety copy: the older one may be the only good copy left.
    stem = DATA_DIR.parent / f"data.before-photo-migration-{time.strftime('%Y-%m-%d_%H%M')}"
    safety, n = stem, 2
    while safety.exists():
        safety = Path(f"{stem}-{n}")
        n += 1
    shutil.copytree(DATA_DIR, safety)
    print(f"  Copied the current content to:\n    {safety}\n")

grand_before = grand_after = 0
for path in files:
    try:
        content = json.loads(io.open(path, encoding="utf-8").read())
    except Exception as exc:
        print(f"  {path.name:28} SKIPPED — could not read it ({exc})")
        problems.append(f"{path.name}: unreadable")
        continue

    before = count_photos(content)
    if before == 0:
        continue

    size_before = path.stat().st_size
    converted = walk(content)
    after = count_photos(converted)
    grand_before += before
    grand_after += after

    if after != before:
        problems.append(f"{path.name}: {before} photos went in, {after} came out")
        print(f"  {path.name:28} REFUSED — photo count changed, left untouched")
        continue

    if DRY_RUN:
        print(f"  {path.name:28} {before} photo(s) would move  "
              f"({size_before // 1024} KB)")
        continue

    # Write a temporary file and rename it over the original, so a crash
    # part-way through cannot leave a half-written content file.
    #
    # The catch, and it is a real one: a rename replaces the original with a
    # NEW file, which belongs to whoever ran this script and has whatever
    # mode the umask gives it. The website runs as 'church'. Run this as
    # anyone else and every content file would end up owned by them — and
    # the site would silently lose the ability to save anything, which
    # nobody would notice until the next time somebody edited a page. The
    # 600 mode would relax to 644 at the same time.
    #
    # So: copy the original's owner and mode onto the replacement. The
    # check at the top of this script already refused to run if the owner
    # cannot be preserved, so by here it either matches or we are root.
    st = path.stat()
    tmp = path.with_suffix(".json.tmp")
    io.open(tmp, "w", encoding="utf-8").write(json.dumps(converted))
    os.chmod(tmp, stat_module.S_IMODE(st.st_mode))
    try:
        os.chown(tmp, st.st_uid, st.st_gid)
    except PermissionError:
        pass            # not root; the check above proved we already match
    tmp.replace(path)
    new = path.stat()
    if (new.st_uid, new.st_gid) != (st.st_uid, st.st_gid):
        problems.append(f"{path.name}: owner changed from "
                        f"{st.st_uid}:{st.st_gid} to {new.st_uid}:{new.st_gid}")
        print(f"  {path.name:28} WARNING — owner changed; see the end of this output")
    size_after = path.stat().st_size
    saved = size_before - size_after
    print(f"  {path.name:28} {before} photo(s) moved  "
          f"{size_before // 1024} KB → {size_after // 1024} KB"
          f"  (saved {saved // 1024} KB)")

print()
print("=" * 64)
print(f"  photos moved:          {stored}")
print(f"  already were files:    {already}")
print(f"  could not be moved:    {failed}")
if not DRY_RUN:
    total = sum(f.stat().st_size for f in backend.UPLOADS_DIR.glob("*") if f.is_file())
    print(f"  uploads folder now:    {total // 1024} KB "
          f"in {len(list(backend.UPLOADS_DIR.glob('*')))} files")
if problems:
    print()
    print("  PROBLEMS — anything listed here was left exactly as it was:")
    for p in problems:
        print(f"    - {p}")
print("=" * 64)
print()
if not DRY_RUN and stored:
    print("  Restart the site so it picks up the change:")
    print("    sudo systemctl restart sabc-backend")
    print()
    print("  Then open the gallery and check the photos are all there.")
    print("  If anything is missing, the copy taken before this ran is the")
    print("  way back — stop the site, swap the folders, start it again.")
    print()
sys.exit(1 if problems else 0)
