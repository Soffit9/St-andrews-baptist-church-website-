"""Tests photo storage: uploading, serving, and the migration off base64.

The migration is the dangerous part. It rewrites every store file on the
Pi, and the photos it is moving are the congregation's — some of them
decades old and scanned from paper. There is no second copy if it goes
wrong. So most of this file is about proving it cannot lose one.

Run:  python3 tests/test_photos.py
"""
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
REAL_BACKEND = ROOT / "backend"

passed, failed = 0, 0


def check(label, ok, detail=""):
    global passed, failed
    if ok:
        print(f"  PASS  {label}")
        passed += 1
    else:
        print(f"  FAIL  {label}" + (f"  → {detail}" if detail else ""))
        failed += 1


def a_photo(w=80, h=60, colour=(200, 120, 40), fmt="JPEG", exif=None):
    img = Image.new("RGB", (w, h), colour)
    buf = io.BytesIO()
    if exif is not None:
        img.save(buf, format=fmt, exif=exif)
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()


def as_data_uri(raw, mime="image/jpeg"):
    import base64
    return f"data:{mime};base64," + base64.b64encode(raw).decode()


def load_backend(config=None):
    tmp = Path(tempfile.mkdtemp(prefix="sabc-photos-"))
    # app.py imports its own modules, so a copy of it alone will not
    # start. Copy every module beside it rather than naming them one
    # by one — the next one added would break this again.
    for mod in REAL_BACKEND.glob("*.py"):
        shutil.copy(mod, tmp / mod.name)
    shutil.copy(REAL_BACKEND / "migrate-photos.py", tmp / "migrate-photos.py")
    (tmp / "config.json").write_text(json.dumps(
        config or {"secret_key": "test-only", "cookie_secure": False}))
    (tmp / "admins.json").write_text("[]")
    name = "photos_" + tmp.name.replace("-", "_")
    # app.py imports its own modules (livestream, and whatever comes
    # next). Loading it by path does NOT put its folder on sys.path, so
    # those imports fail with ModuleNotFoundError unless we say where
    # to look. The real Pi never hits this: there, app.py is run from
    # its own directory.
    sys.path.insert(0, str(tmp))
    spec = importlib.util.spec_from_file_location(name, tmp / "app.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod, tmp


def sign_in(client, access="Can Edit"):
    with client.session_transaction() as s:
        s["email"] = "editor@test.invalid"
        s["name"] = "Editor"
        s["access"] = access
        s["last_seen"] = 9_999_999_999


# =====================================================================
print("=== 1. Who may upload ===")
mod, tmp = load_backend()
c = mod.app.test_client()

r = c.post("/api/upload", data={"photo": (io.BytesIO(a_photo()), "p.jpg")},
           content_type="multipart/form-data")
check("logged out is refused (401)", r.status_code == 401, r.status_code)

sign_in(c, "View Only")
r = c.post("/api/upload", data={"photo": (io.BytesIO(a_photo()), "p.jpg")},
           content_type="multipart/form-data")
check("View Only is refused (403)", r.status_code == 403, r.status_code)

sign_in(c, "Can Edit")
r = c.post("/api/upload", data={"photo": (io.BytesIO(a_photo()), "p.jpg")},
           content_type="multipart/form-data")
body = r.get_json()
check("an editor can upload", r.status_code == 200 and body.get("ok"), body)
url = (body or {}).get("url", "")
check("it returns an /uploads/ path", url.startswith("/uploads/"), url)
check("the file really exists", (mod.UPLOADS_DIR / url.rsplit("/", 1)[-1]).is_file())

# =====================================================================
print("\n=== 2. What it refuses ===")
sign_in(c, "Can Edit")

r = c.post("/api/upload", data={"photo": (io.BytesIO(b"this is not an image"), "x.jpg")},
           content_type="multipart/form-data")
check("a text file renamed .jpg is refused", r.status_code == 400, r.status_code)

# An HTML file that claims to be a photo — the classic stored-XSS attempt.
evil = b'<html><script>alert(1)</script></html>'
r = c.post("/api/upload", data={"photo": (io.BytesIO(evil), "x.png")},
           content_type="multipart/form-data")
check("an HTML file dressed as a photo is refused", r.status_code == 400, r.status_code)

# SVG can carry script and renders as a document, so it must not be stored.
svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
r = c.post("/api/upload", data={"photo": (io.BytesIO(svg), "x.svg")},
           content_type="multipart/form-data")
check("an SVG is refused", r.status_code == 400, r.status_code)

r = c.post("/api/upload", data={"photo": (io.BytesIO(b""), "x.jpg")},
           content_type="multipart/form-data")
check("an empty file is refused", r.status_code == 400, r.status_code)

big = b"\xff\xd8\xff" + b"\x00" * (mod.UPLOAD_MAX_BYTES + 1000)
r = c.post("/api/upload", data={"photo": (io.BytesIO(big), "x.jpg")},
           content_type="multipart/form-data")
check("an oversized file is refused", r.status_code == 400, r.status_code)

# =====================================================================
print("\n=== 3. What it does to a photo on the way in ===")
exif = Image.Exif()
exif[0x010F] = "SecretCameraMake"          # Make
exif[0x9286] = "GPS HERE 45.0731,-67.0531"  # UserComment
with_exif = a_photo(exif=exif)
check("the test photo really has EXIF in it", b"SecretCameraMake" in with_exif)

r = c.post("/api/upload", data={"photo": (io.BytesIO(with_exif), "p.jpg")},
           content_type="multipart/form-data")
saved = mod.UPLOADS_DIR / r.get_json()["url"].rsplit("/", 1)[-1]
stored_bytes = saved.read_bytes()
check("camera metadata is stripped", b"SecretCameraMake" not in stored_bytes)
check("location metadata is stripped", b"45.0731" not in stored_bytes)
check("it is still a readable image",
      Image.open(io.BytesIO(stored_bytes)).size == (80, 60))

huge = a_photo(w=3400, h=2200)
r = c.post("/api/upload", data={"photo": (io.BytesIO(huge), "p.jpg")},
           content_type="multipart/form-data")
shrunk = mod.UPLOADS_DIR / r.get_json()["url"].rsplit("/", 1)[-1]
w, h = Image.open(shrunk).size
check(f"a big photo is scaled down ({w}x{h})", max(w, h) <= mod.UPLOAD_MAX_EDGE)

# Same photo twice should not become two files.
before = len(list(mod.UPLOADS_DIR.glob("*")))
same = a_photo(colour=(1, 2, 3))
u1 = c.post("/api/upload", data={"photo": (io.BytesIO(same), "a.jpg")},
            content_type="multipart/form-data").get_json()["url"]
u2 = c.post("/api/upload", data={"photo": (io.BytesIO(same), "b.jpg")},
            content_type="multipart/form-data").get_json()["url"]
check("the same photo twice is stored once", u1 == u2, (u1, u2))
check("and no extra file appeared",
      len(list(mod.UPLOADS_DIR.glob("*"))) == before + 1)

# =====================================================================
print("\n=== 3b. A half-written file can never become a stored photo ===")
# The filename is the hash of the contents, and the code skips writing when
# the name already exists. So a file interrupted part-way through would be
# wrong forever. It is written under a temporary name and renamed, so an
# interrupted write leaves nothing claiming the real name.
import os as _os

real_replace = Path.replace
try:
    Path.replace = lambda self, target: (_ for _ in ()).throw(
        OSError("pretend the Pi lost power here"))
    doomed = a_photo(colour=(77, 11, 99))
    r = c.post("/api/upload", data={"photo": (io.BytesIO(doomed), "p.jpg")},
               content_type="multipart/form-data")
    check("an interrupted write is reported, not claimed as success",
          r.status_code == 400, r.status_code)
finally:
    Path.replace = real_replace

import hashlib as _h
# Work out the name it would have had, by uploading it successfully now.
r = c.post("/api/upload", data={"photo": (io.BytesIO(doomed), "p.jpg")},
           content_type="multipart/form-data")
check("and the same photo uploads fine once the disk behaves", r.status_code == 200,
      r.status_code)
good_name = r.get_json()["url"].rsplit("/", 1)[-1]
stored = (mod.UPLOADS_DIR / good_name).read_bytes()
check("the stored file is whole, not a truncated leftover",
      _h.sha256(stored).hexdigest()[:32] == good_name.split(".")[0])
leftovers = [f.name for f in mod.UPLOADS_DIR.glob("*") if ".part" in f.name]
check("no half-written scratch files are left behind", not leftovers, leftovers)
check("and a scratch file could not be served even if one were left",
      not mod.upload_is_safe_name(f".{good_name}.123.part"))

print("\n=== 4. Serving them ===")
r = c.get(u1)
check("a stored photo is served", r.status_code == 200, r.status_code)
check("it is served as an image", r.headers.get("Content-Type", "").startswith("image/"),
      r.headers.get("Content-Type"))
check("and cached hard, since the name is the content's hash",
      "immutable" in r.headers.get("Cache-Control", ""), r.headers.get("Cache-Control"))

for bad, label in [
    ("/uploads/../config.json", "climbing out with .."),
    ("/uploads/%2e%2e%2fconfig.json", "climbing out, url-encoded"),
    ("/uploads/config.json", "asking for a settings file"),
    ("/uploads/nope.jpg", "a file that isn't there"),
    ("/uploads/" + "a" * 32 + ".exe", "an extension that isn't an image"),
]:
    code = c.get(bad).status_code
    check(f"refuses {label} ({code})", code in (400, 403, 404), code)

# =====================================================================
print("\n=== 5. The migration must not lose a photo ===")
mod2, tmp2 = load_backend()
data = tmp2 / "data"
data.mkdir(exist_ok=True)

gallery = [{"id": f"g{i}", "caption": f"Photo {i}",
            "photo": as_data_uri(a_photo(colour=(i * 7 % 255, 90, 40)))}
           for i in range(6)]
whoswho = [{"id": "p1", "name": "A. Placeholder", "role": "Deacon",
            "photo": as_data_uri(a_photo(colour=(10, 180, 70)))}]
content = {"global": {"logo": as_data_uri(a_photo(colour=(5, 5, 200), fmt="PNG"),
                                          "image/png")},
           "home": {"welcome_title": "Welcome, everyone"}}
(data / "sabc_gallery.json").write_text(json.dumps(gallery))
(data / "sabc_whoswho.json").write_text(json.dumps(whoswho))
(data / "sabc_content.json").write_text(json.dumps(content))

TOTAL = 6 + 1 + 1
size_before = sum(f.stat().st_size for f in data.glob("*.json"))

run = subprocess.run([sys.executable, str(tmp2 / "migrate-photos.py")],
                     capture_output=True, text=True, cwd=str(tmp2))
print("     " + "\n     ".join(
    [l for l in run.stdout.splitlines() if "photo" in l.lower() or "KB" in l][:6]))
check("the migration finished cleanly", run.returncode == 0,
      run.stderr[-200:] or run.stdout[-200:])

after_gallery = json.loads((data / "sabc_gallery.json").read_text())
after_who = json.loads((data / "sabc_whoswho.json").read_text())
after_content = json.loads((data / "sabc_content.json").read_text())

check("every gallery photo became a file",
      all(p["photo"].startswith("/uploads/") for p in after_gallery),
      [p["photo"][:30] for p in after_gallery])
check("the Who's Who photo became a file",
      after_who[0]["photo"].startswith("/uploads/"))
check("the logo became a file",
      after_content["global"]["logo"].startswith("/uploads/"))
check("nothing else in the content was touched",
      after_content["home"]["welcome_title"] == "Welcome, everyone")
check("captions survived",
      [p["caption"] for p in after_gallery] == [f"Photo {i}" for i in range(6)])

on_disk = list((tmp2 / "uploads").glob("*"))
check(f"all {TOTAL} photos exist as files ({len(on_disk)} found)", len(on_disk) == TOTAL)
check("none of them is empty", all(f.stat().st_size > 0 for f in on_disk))
for p in after_gallery + after_who:
    name = p["photo"].rsplit("/", 1)[-1]
    if not (tmp2 / "uploads" / name).is_file():
        check(f"the file behind {name} is missing", False)
        break
else:
    check("every stored path points at a real file", True)

size_after = sum(f.stat().st_size for f in data.glob("*.json"))
check(f"the store files shrank ({size_before // 1024} KB → {size_after // 1024} KB)",
      size_after < size_before / 2)

safety = list(tmp2.glob("data.before-photo-migration-*"))
check("it kept a copy of the originals first", len(safety) == 1, safety)
if safety:
    old = json.loads((safety[0] / "sabc_gallery.json").read_text())
    check("and that copy still has the real photos in it",
          all(p["photo"].startswith("data:image/") for p in old))

print("\n=== 6. Running it twice changes nothing ===")
snapshot = {f.name: f.read_text() for f in data.glob("*.json")}
files_before = len(list((tmp2 / "uploads").glob("*")))
run2 = subprocess.run([sys.executable, str(tmp2 / "migrate-photos.py")],
                      capture_output=True, text=True, cwd=str(tmp2))
check("the second run finishes cleanly", run2.returncode == 0)
check("no store file changed",
      {f.name: f.read_text() for f in data.glob("*.json")} == snapshot)
check("no extra photo files appeared",
      len(list((tmp2 / "uploads").glob("*"))) == files_before)

print("\n=== 6b. The rewrite keeps the files' owner and permissions ===")
# The migration replaces each content file by renaming a new one over it,
# and a rename hands the file to whoever ran the script with whatever mode
# the umask gives. The website runs as 'church'. Get this wrong and the
# site keeps serving but can never save again — and the 600 mode, which is
# what keeps password hashes and prayer requests off a shared disk, quietly
# becomes 644. Neither shows up until much later.
mod_o, tmp_o = load_backend()
d_o = tmp_o / "data"; d_o.mkdir(exist_ok=True)
(d_o / "sabc_gallery.json").write_text(json.dumps(
    [{"id": "x", "photo": as_data_uri(a_photo(colour=(3, 140, 90)))}]))
target = d_o / "sabc_gallery.json"
import os as _os
_os.chmod(target, 0o600)
st_before = target.stat()
run_o = subprocess.run([sys.executable, str(tmp_o / "migrate-photos.py")],
                       capture_output=True, text=True, cwd=str(tmp_o))
check("it ran", run_o.returncode == 0, run_o.stdout[-300:] + run_o.stderr[-300:])
st_after = target.stat()
check("the file really was rewritten",
      json.loads(target.read_text())[0]["photo"].startswith("/uploads/"))
check(f"the mode is still 600 (is {oct(st_after.st_mode & 0o777)})",
      (st_after.st_mode & 0o777) == 0o600)
check("the owner did not change",
      (st_after.st_uid, st_after.st_gid) == (st_before.st_uid, st_before.st_gid),
      (st_before.st_uid, st_after.st_uid))
check("no .tmp file was left behind", not list(d_o.glob("*.tmp")),
      [f.name for f in d_o.glob("*.tmp")])
check("it did not warn about ownership",
      "owner changed" not in run_o.stdout, run_o.stdout[-200:])

print("\n=== 6c. It refuses to run as the wrong user ===")
# Simulated, because the test cannot really become another user: claim the
# content belongs to somebody else and check it stops rather than
# rewriting. Running as root is allowed, since root can hand the files back.
mod_r, tmp_r = load_backend()
d_r = tmp_r / "data"; d_r.mkdir(exist_ok=True)
original = json.dumps([{"id": "y", "photo": as_data_uri(a_photo(colour=(9, 9, 9)))}])
(d_r / "sabc_gallery.json").write_text(original)
guard = tmp_r / "pretend_other_user.py"
guard.write_text(
    "import os, runpy, sys\n"
    "os.geteuid = lambda: 4242\n"            # not root, not the owner
    "_stat = os.stat_result\n"
    "real = os.path.exists\n"
    "sys.argv = ['migrate-photos.py']\n"
    "import pathlib\n"
    "_rs = pathlib.Path.stat\n"
    "class S:\n"
    "    def __init__(s, r): s._r = r\n"
    "    def __getattr__(s, n): return 9999 if n == 'st_uid' else getattr(s._r, n)\n"
    "pathlib.Path.stat = lambda self, **k: S(_rs(self, **k))\n"
    "runpy.run_path('migrate-photos.py', run_name='__main__')\n")
run_r = subprocess.run([sys.executable, str(guard)],
                       capture_output=True, text=True, cwd=str(tmp_r))
check("it refuses rather than running", run_r.returncode != 0, run_r.returncode)
check("and says to run it as the owning user",
      "sudo -u" in run_r.stdout, run_r.stdout[-300:])
check("the content file was NOT touched",
      (d_r / "sabc_gallery.json").read_text() == original)
check("and no safety copy was made either, since nothing happened",
      not list(tmp_r.glob("data.before-photo-migration-*")))

print("\n=== 7. A damaged photo is left alone, not dropped ===")
mod3, tmp3 = load_backend()
d3 = tmp3 / "data"; d3.mkdir(exist_ok=True)
broken = "data:image/jpeg;base64," + "!!!! not valid base64 at all !!!!"
good = as_data_uri(a_photo(colour=(44, 44, 44)))
(d3 / "sabc_gallery.json").write_text(json.dumps(
    [{"id": "ok", "photo": good}, {"id": "bad", "photo": broken}]))
run3 = subprocess.run([sys.executable, str(tmp3 / "migrate-photos.py")],
                      capture_output=True, text=True, cwd=str(tmp3))
after3 = json.loads((d3 / "sabc_gallery.json").read_text())
by_id = {p["id"]: p["photo"] for p in after3}
check("it reports a problem rather than claiming success", run3.returncode != 0)
check("the good photo still moved", by_id.get("ok", "").startswith("/uploads/"))
check("the damaged one was left exactly as it was", by_id.get("bad") == broken)

print("\n" + "=" * 64)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 64)
sys.exit(1 if failed else 0)
