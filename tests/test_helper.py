"""The floating help button, in a real browser.

It is injected by script on every page, so there is no markup to eyeball —
the only way to know it works is to load pages and look.

What matters most here is the things it must NOT do:
  - appear at all when the assistant is switched off (no key, no button)
  - appear on the login page, over a password field
  - cover the page content, or hang off the side of a phone screen
  - offer to change the site; making changes stays on the Dashboard where
    the before-and-after has room to be read

Run:  python3 tests/test_helper.py   (starts its own fake backend)
"""
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
def _free_port():
    """Its own port, not the shared 8114. Hardcoding that one meant this
    test skipped itself whenever it ran alongside the suite's own copy of
    the fake backend — a test that quietly stands down is no test."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]

passed, failed = 0, 0


def check(label, ok, detail=""):
    global passed, failed
    if ok:
        print(f"  PASS  {label}")
        passed += 1
    else:
        print(f"  FAIL  {label}" + (f"  → {detail}" if detail else ""))
        failed += 1


PORT = _free_port()
BASE = f"http://127.0.0.1:{PORT}/"

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("\nSKIPPED: playwright is not installed.")
    sys.exit(0)

log = open(os.devnull, "wb")
srv = subprocess.Popen([sys.executable, "tests/assistant_ui_server.py", str(PORT)],
                       cwd=str(ROOT), stdout=log, stderr=log,
                       start_new_session=True)
try:
    for _ in range(60):
        try:
            urllib.request.urlopen(BASE + "index.html", timeout=1)
            break
        except Exception:
            time.sleep(0.25)

    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        def page(width=1280, height=900):
            ctx = browser.new_context(viewport={"width": width, "height": height})
            pg = ctx.new_page()
            errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.on("console", lambda m: m.type == "error" and errs.append(m.text))
            return ctx, pg, errs

        print("\n=== It shows up, on every kind of page ===")
        for path in ("index.html", "about.html", "prayer.html", "giving.html",
                     "admin/dashboard.html", "admin/settings.html"):
            ctx, pg, errs = page()
            pg.goto(BASE + path, wait_until="networkidle")
            pg.wait_for_timeout(500)
            n = pg.locator(".helper-launch").count()
            check(f"{path} has the button", n == 1, n)
            ctx.close()

        print("\n=== ...except where it would be in the way ===")
        ctx, pg, _ = page()
        pg.goto(BASE + "admin/login.html", wait_until="networkidle")
        pg.wait_for_timeout(500)
        check("not on the login page, over the password field",
              pg.locator(".helper-launch").count() == 0)
        ctx.close()

        print("\n=== Opening, asking, closing ===")
        ctx, pg, errs = page()
        pg.goto(BASE + "index.html", wait_until="networkidle")
        pg.wait_for_timeout(500)
        check("the panel starts closed", pg.locator(".helper-panel").count() == 1
              and pg.locator(".helper-panel").is_hidden())
        pg.click(".helper-launch")
        pg.wait_for_timeout(300)
        check("clicking opens it", pg.locator(".helper-panel").is_visible())
        check("and says so for screen readers",
              pg.get_attribute(".helper-launch", "aria-expanded") == "true")
        check("the question box takes focus",
              pg.evaluate("() => document.activeElement.className.includes('helper') "
                          "|| document.activeElement.tagName === 'INPUT'"))

        pg.fill(".helper-form input", "what time is the service?")
        pg.click(".helper-form button")
        pg.wait_for_timeout(900)
        answer = pg.text_content(".helper-answer") or ""
        check("an answer comes back", "10:30" in answer, answer[:90])

        pg.keyboard.press("Escape")
        pg.wait_for_timeout(300)
        check("Escape closes it", pg.locator(".helper-panel").is_hidden())
        # The verse-of-the-day box calls an outside API that this sandbox's
        # proxy blocks. That is the environment, not the page, so it is
        # named explicitly rather than filtered by a vague keyword.
        noise = ("favicon", "bible-api", "err_tunnel_connection_failed",
                 "err_name_not_resolved")
        real = [e for e in errs if not any(n in e.lower() for n in noise)]
        check("no JavaScript errors", not real, real[:2])
        ctx.close()

        print("\n=== It must not cover the page ===")
        for w, h, tag in ((1280, 900, "desktop"), (390, 740, "phone")):
            ctx, pg, _ = page(w, h)
            pg.goto(BASE + "index.html", wait_until="networkidle")
            pg.wait_for_timeout(500)
            box = pg.locator(".helper-launch").bounding_box()
            check(f"{tag}: button is fully on screen",
                  box and box["x"] >= 0 and box["y"] >= 0
                  and box["x"] + box["width"] <= w + 1
                  and box["y"] + box["height"] <= h + 1, box)
            check(f"{tag}: it is on the LEFT, away from the staging badge",
                  box and box["x"] < w / 2, box)
            pg.click(".helper-launch")
            pg.wait_for_timeout(350)
            pbox = pg.locator(".helper-panel").bounding_box()
            check(f"{tag}: the open panel fits on screen",
                  pbox and pbox["x"] >= -1 and pbox["y"] >= -1
                  and pbox["x"] + pbox["width"] <= w + 1
                  and pbox["y"] + pbox["height"] <= h + 1, pbox)
            # A panel that forces the page sideways is worse than no panel.
            check(f"{tag}: the page still does not scroll sideways",
                  pg.evaluate("() => document.documentElement.scrollWidth "
                              "<= document.documentElement.clientWidth + 1"))
            ctx.close()

        print("\n=== It answers; it does not edit ===")
        ctx, pg, _ = page()
        pg.goto(BASE + "index.html", wait_until="networkidle")
        pg.wait_for_timeout(400)
        pg.click(".helper-launch")
        pg.wait_for_timeout(300)
        text = (pg.text_content(".helper-panel") or "").lower()
        check("it does not offer to change anything",
              not any(w in text for w in ("apply change", "work out the change",
                                          "edit the site", "publish")), text[:120])
        check("it warns against typing passwords into it",
              "password" in text, text[:120])
        check("and points at a human instead",
              "contact" in text, text[:120])
        ctx.close()

        print("\n=== Switched off means invisible ===")
        # The real rule: no API key on the Pi, no button anywhere. Simulated
        # by refusing the status call the way a backend with it switched
        # off does.
        ctx, pg, _ = page()
        pg.route("**/api/ai/status", lambda route: route.fulfill(
            status=200, content_type="application/json",
            body=json.dumps({"enabled": False, "public": False})))
        pg.goto(BASE + "index.html", wait_until="networkidle")
        pg.wait_for_timeout(600)
        check("no button when the assistant is off",
              pg.locator(".helper-launch").count() == 0)
        ctx.close()

        print("\n=== And it is not hardcoded into thirty files ===")
        pages = sorted(list(ROOT.glob("*.html")) + list(ROOT.glob("admin/*.html")))
        with_script = [p for p in pages if "assets/helper.js" in p.read_text()]
        hardcoded = [p.name for p in pages if "helper-launch" in p.read_text()]
        check(f"loaded by script on {len(with_script)} pages",
              len(with_script) >= 28, len(with_script))
        check("and pasted into none of them", not hardcoded, hardcoded)

        browser.close()
finally:
    try:
        os.killpg(os.getpgid(srv.pid), signal.SIGTERM)
    except Exception:
        srv.kill()

print("\n" + "=" * 64)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 64)
sys.exit(1 if failed else 0)
