"""Drives both of the assistant's front ends in a real browser.

The propose-review-apply flow is the riskiest part of this feature: if the
diff is wrong, somebody approves a change they didn't read, and if a refused
save looks like a success, they walk away thinking it worked. Both are
checked here, in both themes, under the live Content-Security-Policy.

Needs tests/assistant_ui_server.py running on port 8114.
"""
import sys
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8114/"
passed, failed = 0, 0


def check(label, ok, detail=""):
    global passed, failed
    if ok:
        print(f"  PASS  {label}")
        passed += 1
    else:
        print(f"  FAIL  {label}" + (f"  → {detail}" if detail else ""))
        failed += 1


def fresh(ctx, url, theme=None):
    p = ctx.new_page()
    errors = []
    p.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.goto(url, wait_until="networkidle", timeout=30000)
    p.wait_for_timeout(600)
    return p, errors


with sync_playwright() as pw:
    b = pw.chromium.launch()
    api = b.new_context().request

    # ------------------------------------------------------------------
    print("=== The public question box ===")
    ctx = b.new_context(viewport={"width": 1280, "height": 900})
    p, errors = fresh(ctx, BASE + "index.html")

    check("the box is shown when the Pi says it's on",
          p.is_visible("#ask-section"))
    check("it warns against typing personal details",
          "password" in p.inner_text("#ask-section").lower())
    check("no answer box before asking", not p.is_visible("#ask-answer"))

    p.fill("#ask-input", "What time is the service?")
    p.click("#ask-send")
    p.wait_for_selector("#ask-answer:not([hidden])", timeout=10000)
    p.wait_for_timeout(500)
    check("the answer is shown", "10:30" in p.inner_text("#ask-answer"),
          p.inner_text("#ask-answer"))
    check("the button is usable again afterwards",
          not p.is_disabled("#ask-send"))

    # An empty question shouldn't fire a paid request.
    p.fill("#ask-input", "   ")
    before = p.inner_text("#ask-answer")
    p.click("#ask-send")
    p.wait_for_timeout(400)
    check("an empty question does nothing", p.inner_text("#ask-answer") == before)

    # bible-api.com is unreachable from this sandbox's network, and the page
    # already falls back to a stored verse when that happens. Not a site bug.
    real = [e for e in errors
            if "favicon" not in e.lower() and "bible-api" not in e.lower()
            and "ERR_TUNNEL" not in e]
    check("no console errors on the home page", not real, real[:1])
    p.close()

    # ------------------------------------------------------------------
    print("\n=== The admin panel: propose, review, apply ===")
    p, errors = fresh(ctx, BASE + "admin/dashboard.html")

    check("the panel is shown to an editor", p.is_visible("#assist-panel"))
    check("it says what it cannot touch",
          "passwords" in p.inner_text("#assist-panel").lower()
          and "prayer" in p.inner_text("#assist-panel").lower())
    check("nothing is proposed yet", p.inner_text("#assist-proposal").strip() == "")

    p.fill("#assist-input", "fix the typos on the about page")
    p.click("#assist-go")
    p.wait_for_selector("#assist-apply", timeout=10000)

    panel = p.inner_text("#assist-proposal")
    check("the old wording is shown", "We are a church in St Andrews." in panel, panel)
    check("the new wording is shown", "We are a church in St. Andrews, NB." in panel, panel)
    check("it explains itself", "period" in panel or "province" in panel, panel)
    check("the old text is struck through",
          p.evaluate("""() => getComputedStyle(document.querySelector('.assist-before'))
                        .textDecorationLine""") == "line-through")
    check("Apply and Discard are both offered",
          p.is_visible("#assist-apply") and p.is_visible("#assist-discard"))

    # Nothing may be saved before Apply is clicked.
    saved = api.post(BASE + "api/__saved").json()
    check("REVIEWING saves nothing", saved == [], saved)

    p.click("#assist-apply")
    p.wait_for_timeout(1200)
    saved = api.post(BASE + "api/__saved").json()
    by_key = {s["key"]: s["value"] for s in saved}
    check("applying saves the content and nothing unexpected",
          set(by_key) == {"sabc_content", "sabc_audit_log"}, list(by_key))

    value = by_key.get("sabc_content", {})
    check("the edited field was changed",
          value.get("about", {}).get("body") == "We are a church in St. Andrews, NB.",
          value.get("about"))
    check("the OTHER field on that page survived",
          value.get("about", {}).get("heading") == "About Us", value.get("about"))
    check("the OTHER page survived",
          value.get("home", {}).get("service_time") == "10:30 AM", value.get("home"))

    # The change log is what makes an applied AI edit answerable for later,
    # and it's also how it gets reverted.
    log = by_key.get("sabc_audit_log") or []
    entry = log[0] if log else {}
    check("the change was written to the change log", bool(entry), log)
    check("the log says the assistant did it",
          "Assistant" in (entry.get("page") or ""), entry.get("page"))
    check("the log records who approved it",
          (entry.get("by") or {}).get("email") == "tester@example.com",
          entry.get("by"))
    check("the log keeps the before and after",
          (entry.get("changes") or [{}])[0].get("old") == "We are a church in St Andrews.",
          entry.get("changes"))
    check("it confirms the change is live", "Applied" in p.inner_text("#assist-proposal"))
    check("the box is cleared for the next one", p.input_value("#assist-input") == "")

    real = [e for e in errors if "favicon" not in e.lower()]
    check("no console errors on the dashboard", not real, real[:1])
    p.close()

    # ------------------------------------------------------------------
    print("\n=== Discard leaves everything alone ===")
    p, _ = fresh(ctx, BASE + "admin/dashboard.html")
    p.fill("#assist-input", "fix the typos")
    p.click("#assist-go")
    p.wait_for_selector("#assist-discard", timeout=10000)
    before = len(api.post(BASE + "api/__saved").json())
    p.click("#assist-discard")
    p.wait_for_timeout(500)
    check("the proposal is gone", "Apply this change" not in p.inner_text("#assist-proposal"))
    check("discarding saves nothing",
          len(api.post(BASE + "api/__saved").json()) == before)
    p.close()

    # ------------------------------------------------------------------
    print("\n=== A refused save is reported, not swallowed ===")
    api.post(BASE + "api/__refuse_store", data={"on": True})
    p, _ = fresh(ctx, BASE + "admin/dashboard.html")
    p.fill("#assist-input", "fix the typos")
    p.click("#assist-go")
    p.wait_for_selector("#assist-apply", timeout=10000)
    p.click("#assist-apply")
    p.wait_for_timeout(1200)
    text = p.inner_text("#assist-proposal")
    check("the refusal is shown to the person", "View Only" in text or "refused" in text, text)
    check("it does NOT claim the change went live", "Applied" not in text, text)
    check("Apply can be tried again", not p.is_disabled("#assist-apply"))
    p.close()
    api.post(BASE + "api/__refuse_store", data={"on": False})
    ctx.close()

    # ------------------------------------------------------------------
    print("\n=== HTML in the model's reply can't run ===")
    # Everything in a proposal is text the model wrote, and it goes into the
    # page through innerHTML. If any of it is parsed as markup, the model —
    # or anyone who can steer it — gets script execution on an admin page
    # with a live session. This is the one that would really matter.
    ctx = b.new_context(viewport={"width": 1280, "height": 900})
    p, _ = fresh(ctx, BASE + "admin/dashboard.html")
    p.fill("#assist-input", "__XSS__")
    p.click("#assist-go")
    p.wait_for_selector("#assist-apply", timeout=10000)
    p.wait_for_timeout(600)

    for flag in ("__XSS_EXPLAIN", "__XSS_FIELD", "__XSS_OLD", "__XSS_NEW"):
        check(f"no script ran from {flag.replace('__XSS_', '').lower()}",
              p.evaluate(f"window.{flag} === undefined"))
    check("no image element was injected",
          p.evaluate("""() => document.querySelectorAll('#assist-proposal img').length""") == 0)
    check("no script element was injected",
          p.evaluate("""() => document.querySelectorAll('#assist-proposal script').length""") == 0)
    check("the markup is shown as plain text instead",
          "<img src=x" in p.inner_text("#assist-proposal"),
          p.inner_text("#assist-proposal")[:120])
    p.close()
    ctx.close()

    # And the same for the public answer box.
    ctx = b.new_context(viewport={"width": 1280, "height": 900})
    p, _ = fresh(ctx, BASE + "index.html")
    p.evaluate("""() => {
        const real = window.fetch;
        window.fetch = (u, o) => (String(u).includes('/api/ai/ask')
          ? Promise.resolve(new Response(JSON.stringify({ok: true,
              answer: '<img src=x onerror="window.__XSS_ANSWER=1">hello'}),
              {headers: {'Content-Type': 'application/json'}}))
          : real(u, o));
    }""")
    p.fill("#ask-input", "hello?")
    p.click("#ask-send")
    p.wait_for_timeout(900)
    check("no script ran from a public answer",
          p.evaluate("window.__XSS_ANSWER === undefined"))
    check("no image was injected into the answer",
          p.evaluate("""() => document.querySelectorAll('#ask-answer img').length""") == 0)
    p.close()
    ctx.close()

    # ------------------------------------------------------------------
    print("\n=== Readable in dark mode, and on a phone ===")
    for theme in ("light", "dark"):
        ctx = b.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script(
            f"try{{localStorage.setItem('sabc_theme','{theme}')}}catch(e){{}}")
        p, _ = fresh(ctx, BASE + "admin/dashboard.html")
        p.fill("#assist-input", "fix the typos")
        p.click("#assist-go")
        p.wait_for_selector(".assist-before", timeout=10000)

        def contrast(sel):
            return p.evaluate("""(sel) => {
              const el = document.querySelector(sel);
              const lum = (c) => {
                const m = c.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
                if (!m) return null;
                const f = (v) => { v = v/255;
                  return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); };
                return 0.2126*f(+m[1]) + 0.7152*f(+m[2]) + 0.0722*f(+m[3]);
              };
              const s = getComputedStyle(el);
              const fg = lum(s.color), bg = lum(s.backgroundColor);
              if (fg === null || bg === null) return null;
              const hi = Math.max(fg,bg), lo = Math.min(fg,bg);
              return (hi+0.05)/(lo+0.05);
            }""", sel)

        for sel, name in ((".assist-before", "the old text"),
                          (".assist-after", "the new text")):
            ratio = contrast(sel)
            check(f"{theme}: {name} is readable ({ratio:.2f}:1)",
                  ratio is not None and ratio >= 4.5, ratio)
        p.close()
        ctx.close()

    ctx = b.new_context(viewport={"width": 390, "height": 844})
    p, _ = fresh(ctx, BASE + "index.html")
    over = p.evaluate("""() => {
        const w = document.documentElement.clientWidth;
        return [...document.querySelectorAll('#ask-section *')]
          .filter(e => e.getBoundingClientRect().right > w + 2 && e.offsetParent)
          .map(e => (e.className || e.tagName).toString().slice(0,24));
    }""")
    check("phone: the question box doesn't run off the screen", not over, over)
    p.close()
    ctx.close()
    b.close()

print("\n" + "=" * 62)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 62)
sys.exit(1 if failed else 0)
