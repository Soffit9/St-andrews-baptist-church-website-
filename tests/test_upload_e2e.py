"""The photo upload, end to end, in a real browser against the real backend.

Everything else about photo storage is tested server-side. This is the half
that bites: the browser code that reads the file, shrinks it on a canvas and
posts it. It lives in assets/content.js and is used by nine different admin
pages, and none of the server tests touch a line of it.

This is not theoretical. The admin assistant shipped broken once for exactly
this reason — the function was correct, and in the wrong file, and every
server test passed. Playwright found it in a minute.

What this proves:
  - choosing a file on the gallery page results in a photo being saved
  - what gets saved is a short /uploads/ path, not megabytes of base64
  - the image the page then shows actually loads (this is the check that
    would have caught the missing Caddy route)
  - a huge camera-sized photo still works and comes back scaled down
  - a file that isn't an image is refused with a message, not a crash
  - View Only cannot upload from the page either, not just from the API

Run:  python3 tests/test_upload_e2e.py
Needs playwright. It starts and stops its own backend.
"""
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
API = "http://127.0.0.1:5000"
BASE = "http://127.0.0.1:8112/"
SHARED = "SharedChurch1"
ADMIN = "tester@test.invalid"

passed, failed = 0, 0


def check(label, ok, detail=""):
    global passed, failed
    if ok:
        print(f"  PASS  {label}")
        passed += 1
    else:
        print(f"  FAIL  {label}" + (f"  → {detail}" if detail else ""))
        failed += 1


def port_busy(port):
    with socket.socket() as s:
        s.settimeout(0.4)
        return s.connect_ex(("127.0.0.1", port)) == 0


for port, what in ((5000, "the backend"), (8112, "the test proxy")):
    if port_busy(port):
        print(f"\nSKIPPED: port {port} is already in use ({what}).")
        print("  Stop it first, or this test would talk to the wrong server:")
        print("    pkill -f 'tests/.*server.py' ; pkill -f 'backend/app.py'")
        sys.exit(0)

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("\nSKIPPED: playwright is not installed.")
    print("  pip install playwright && playwright install chromium")
    sys.exit(0)

# ---------------------------------------------------------------------------
# A throwaway Pi: the real app.py, its own folder, nothing of the live site.
# ---------------------------------------------------------------------------
TMP = Path(tempfile.mkdtemp(prefix="sabc-e2e-"))
# Every module, not just app.py — it imports its own neighbours.
for _mod in (ROOT / "backend").glob("*.py"):
    shutil.copy(_mod, TMP / _mod.name)
sys.path.insert(0, str(ROOT / "backend"))
from werkzeug.security import generate_password_hash   # noqa: E402

(TMP / "config.json").write_text(json.dumps({
    "secret_key": "test-only-not-a-real-secret",
    "cookie_secure": False,
    # The shared password is stored hashed, same as on the Pi.
    "password_hash": generate_password_hash(SHARED),
    "permanent_admin_email": ADMIN,
}))
(TMP / "admins.json").write_text(json.dumps([
    {"name": "Tester", "email": ADMIN, "access": "Full Admin"},
    {"name": "Looker", "email": "looker@test.invalid", "access": "View Only"},
]))
(TMP / "data").mkdir(exist_ok=True)

LOG = TMP / "flask.log"
procs = []


def stop_everything():
    for p in procs:
        try:
            os.killpg(os.getpgid(p.pid), signal.SIGTERM)
        except Exception:
            try:
                p.kill()
            except Exception:
                pass
    shutil.rmtree(TMP, ignore_errors=True)


def start(cmd, cwd, wait_url):
    f = open(LOG, "ab")
    p = subprocess.Popen(cmd, cwd=str(cwd), stdout=f, stderr=f,
                         start_new_session=True)
    procs.append(p)
    for _ in range(80):
        try:
            urllib.request.urlopen(wait_url, timeout=1)
            return p
        except urllib.error.HTTPError:
            return p                      # answering, just not with a 200
        except Exception:
            time.sleep(0.25)
    print(LOG.read_text(errors="replace")[-2000:])
    stop_everything()
    sys.exit("FAILED: could not start " + " ".join(cmd))


try:
    start([sys.executable, "app.py"], TMP, API + "/api/version")
    start([sys.executable, "tests/perf_server.py"], ROOT, BASE + "index.html")

    # ---- Log in over the API, the two-step way, and borrow the cookie ----
    def _body(raw):
        """Servers answer with HTML when something unexpected went wrong.
        Show it rather than dying on a JSON decode error, or the real
        problem stays hidden behind a traceback from the test itself."""
        try:
            return json.loads(raw or b"{}")
        except ValueError:
            text = (raw or b"").decode("utf-8", "replace")
            return {"_not_json": re.sub(r"<[^>]+>", " ", text)[:300].strip()}

    def post(path, body, cookie=None):
        req = urllib.request.Request(
            API + path, data=json.dumps(body).encode(), method="POST",
            headers={"Content-Type": "application/json"})
        if cookie:
            req.add_header("Cookie", cookie)
        try:
            with urllib.request.urlopen(req) as r:
                sc = r.headers.get("Set-Cookie")
                return r.status, _body(r.read()), (
                    sc.split(";")[0] if sc else cookie)
        except urllib.error.HTTPError as e:
            return e.code, _body(e.read()), cookie

    def sign_in(email):
        st, r, cookie = post("/api/auth/password",
                             {"email": email, "password": SHARED, "method": "email"})
        if st != 200:
            return None, (st, r)
        time.sleep(0.4)
        text = LOG.read_text(errors="replace")
        codes = re.findall(r"Login code for " + re.escape(email) + r".*?Code: (\d{6})", text)
        if not codes:
            return None, (0, "no login code appeared in the server log")
        st2, r2, cookie = post("/api/auth/verify",
                               {"email": email, "code": codes[-1]}, cookie)
        return (cookie if st2 == 200 else None), (st2, r2)

    print("\n=== Signing in ===")
    cookie, detail = sign_in(ADMIN)
    check("an editor can log in against the real backend", bool(cookie), detail)
    if not cookie:
        raise SystemExit("cannot continue without a session")
    name, value = cookie.split("=", 1)

    # ---- Some files to upload -------------------------------------------
    small = TMP / "small.jpg"
    Image.new("RGB", (400, 300), (180, 120, 50)).save(small)
    huge = TMP / "huge.jpg"
    Image.new("RGB", (4000, 3000), (40, 90, 150)).save(huge, quality=90)
    notaphoto = TMP / "notaphoto.jpg"
    notaphoto.write_text("I am a text file wearing a photo's name.")

    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        def page_as(cookie_value):
            ctx = browser.new_context(viewport={"width": 1280, "height": 900})
            ctx.add_cookies([{"name": name, "value": cookie_value,
                              "domain": "127.0.0.1", "path": "/"}])
            pg = ctx.new_page()
            errs = []
            pg.on("console", lambda m: m.type == "error" and errs.append(m.text))
            pg.on("pageerror", lambda e: errs.append(str(e)))
            return ctx, pg, errs

        # ==============================================================
        print("\n=== Uploading a photo from the gallery page ===")
        ctx, page, errors = page_as(value)
        page.goto(BASE + "admin/gallery.html", wait_until="networkidle")

        inputs = page.locator('input[type="file"]')
        check("the page offers a file picker", inputs.count() >= 1, inputs.count())

        before = len(list((TMP / "uploads").glob("*"))) if (TMP / "uploads").exists() else 0
        inputs.first.set_input_files(str(small))

        # The upload is a network round trip, so wait for the file to appear
        # rather than guessing at a sleep.
        got = None
        for _ in range(60):
            files = list((TMP / "uploads").glob("*.jpg")) + list((TMP / "uploads").glob("*.png"))
            if len(files) > before:
                got = files[-1]
                break
            time.sleep(0.25)
        check("choosing a file puts a real image file on the server", got is not None)

        if got:
            check("the stored file is a readable image",
                  Image.open(got).size[0] > 0)
            check("its name is a content hash, not the original filename",
                  re.fullmatch(r"[0-9a-f]{32}\.(jpg|png)", got.name) is not None, got.name)

        check("no JavaScript errors while uploading",
              not [e for e in errors if "favicon" not in e.lower()],
              errors[:2])

        # ==============================================================
        print("\n=== What the page shows afterwards ===")
        # Any <img> now pointing at /uploads/ must actually load. A broken
        # image here is what a missing server route looks like from the
        # outside, and it is invisible to every server-side test.
        page.wait_for_timeout(1200)
        shown = page.evaluate("""() => [...document.images]
            .filter(i => i.src.includes('/uploads/'))
            .map(i => ({src: i.src, w: i.naturalWidth}))""")
        check("the page is showing the photo from /uploads/", len(shown) > 0, shown)
        if shown:
            broken = [s for s in shown if s["w"] == 0]
            check("and the image actually loads (not a broken image)",
                  not broken, broken)

        # Whatever got stored must be a path, not the photo itself. This is
        # the entire point of the change.
        stored = page.evaluate("""async () => {
            const r = await fetch('/api/store/sabc_gallery');
            if (!r.ok) return null;
            return await r.json();
        }""")
        blob = json.dumps(stored or [])
        check("nothing base64 was written into the content",
              "data:image" not in blob, blob[:160])
        check("a /uploads/ path was written instead", "/uploads/" in blob, blob[:160])
        check("the content stayed small", len(blob) < 20000, f"{len(blob)} chars")

        # ==============================================================
        print("\n=== The change log, and undoing a photo ===")
        # Photo changes used to be unrevertable: the old value was base64,
        # far too big to keep a copy of in the log, so it was discarded.
        # A path is 45 characters, and the file it names is never deleted,
        # so undo should now work for photos like anything else.
        entry = page.evaluate("""async () => {
            const r = await fetch('/api/store/sabc_audit_log');
            if (!r.ok) return null;
            const log = await r.json();
            if (!Array.isArray(log)) return null;
            return log.find(e => (e.changes || []).some(
                c => String(c.new || '').includes('photo')
                  || String(c.rawNew || '').includes('/uploads/'))) || log[0] || null;
        }""")
        check("the photo change was written to the change log", entry is not None, entry)
        if entry:
            ch = [c for c in (entry.get("changes") or [])
                  if "/uploads/" in str(c.get("rawNew", ""))]
            check("the log kept the photo's path", bool(ch),
                  entry.get("changes"))
            if ch:
                check("and marked the change as undoable",
                      ch[0].get("revertable") is True, ch[0])
                check("showing a readable label, not a hash",
                      "uploads" not in str(ch[0].get("new", "")),
                      ch[0].get("new"))
            logged = json.dumps(entry)
            check("no base64 got into the log", "data:image" not in logged,
                  logged[:140])

        # ==============================================================
        print("\n=== A camera-sized photo ===")
        n_before = len(list((TMP / "uploads").glob("*")))
        inputs.first.set_input_files(str(huge))
        big_file = None
        for _ in range(80):
            files = sorted((TMP / "uploads").glob("*"), key=lambda f: f.stat().st_mtime)
            if len(files) > n_before:
                big_file = files[-1]
                break
            time.sleep(0.25)
        check("a 4000x3000 photo uploads without failing", big_file is not None)
        if big_file:
            w, h = Image.open(big_file).size
            check(f"and is stored scaled down ({w}x{h})", max(w, h) <= 2000)
            kb = big_file.stat().st_size / 1024
            check(f"at a sane size on disk ({kb:.0f} KB)", kb < 1500)

        # ==============================================================
        print("\n=== A file that isn't a photo ===")
        n_before = len(list((TMP / "uploads").glob("*")))
        errors.clear()
        inputs.first.set_input_files(str(notaphoto))
        page.wait_for_timeout(2500)
        check("nothing was stored for it",
              len(list((TMP / "uploads").glob("*"))) == n_before)
        check("the page did not throw an unhandled error",
              not [e for e in errors if "favicon" not in e.lower()], errors[:2])
        check("the page is still usable afterwards",
              page.locator('input[type="file"]').count() >= 1)
        ctx.close()

        # ==============================================================
        print("\n=== View Only, from the page ===")
        vo_cookie, detail = sign_in("looker@test.invalid")
        check("a View Only user can log in", bool(vo_cookie), detail)
        if vo_cookie:
            n_before = len(list((TMP / "uploads").glob("*")))
            ctx2, page2, errors2 = page_as(vo_cookie.split("=", 1)[1])
            page2.goto(BASE + "admin/gallery.html", wait_until="networkidle")
            refused = page2.evaluate("""async () => {
                const fd = new FormData();
                fd.append('photo', new Blob([new Uint8Array([255,216,255])],
                          {type: 'image/jpeg'}), 'x.jpg');
                const r = await fetch('/api/upload', {method: 'POST', body: fd});
                return r.status;
            }""")
            check(f"an upload from a View Only session is refused ({refused})",
                  refused in (401, 403), refused)
            check("and nothing was written",
                  len(list((TMP / "uploads").glob("*"))) == n_before)
            ctx2.close()

        browser.close()

finally:
    stop_everything()

print("\n" + "=" * 64)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 64)
sys.exit(1 if failed else 0)
