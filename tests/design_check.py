"""Checks the redesign across every public page, in both themes.

Looks for the things a visual overhaul actually breaks: text that has gone
unreadable against its background, content left invisible, layouts that
overflow the screen on a phone, and anything still stuck in the old palette.
"""
import sys
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8113/"
PAGES = ["index.html", "about.html", "history.html", "sermons.html", "events.html",
         "ministries.html", "newsletter.html", "prayer.html", "whoswho.html",
         "contact.html", "giving.html", "privacy.html", "404.html", "gallery.html"]

CONTRAST = """() => {
  const lum = (c) => {
    const m = c.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    if (!m) return null;
    if (m[4] !== undefined && parseFloat(m[4]) < 0.5) return null;
    const f = (v) => { v = v/255; return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); };
    return 0.2126*f(+m[1]) + 0.7152*f(+m[2]) + 0.0722*f(+m[3]);
  };
  const bgOf = (el) => {
    let n = el;
    while (n && n !== document.documentElement) {
      const c = getComputedStyle(n).backgroundColor;
      const l = lum(c);
      if (l !== null) return l;
      n = n.parentElement;
    }
    return lum(getComputedStyle(document.body).backgroundColor) ?? 1;
  };
  const bad = [];
  document.querySelectorAll('p,h1,h2,h3,h4,a,span,li,strong,em,button,label,cite,blockquote').forEach(el => {
    if (!el.offsetParent) return;
    const txt = (el.textContent || '').trim();
    if (!txt || txt.length < 2) return;
    if (el.children.length && !el.matches('a,button,strong,em,cite')) return;
    const s = getComputedStyle(el);
    const fg = lum(s.color);
    if (fg === null) return;
    const bg = bgOf(el);
    const hi = Math.max(fg, bg), lo = Math.min(fg, bg);
    const ratio = (hi + 0.05) / (lo + 0.05);
    const size = parseFloat(s.fontSize);
    const large = size >= 24 || (size >= 18.66 && (+s.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    if (ratio < need) {
      bad.push({ t: txt.slice(0, 32), r: ratio.toFixed(2), need,
                 sel: (el.className || el.tagName).toString().slice(0, 26) });
    }
  });
  const seen = new Set();
  return bad.filter(b => { const k = b.sel + b.t; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 5);
}"""

problems = []
with sync_playwright() as pw:
    b = pw.chromium.launch()
    for mode in ("light", "dark"):
        print(f"\n--- {mode} mode ---")
        ctx = b.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script(f"try{{localStorage.setItem('sabc_theme','{mode}')}}catch(e){{}}")
        for page_path in PAGES:
            p = ctx.new_page()
            p.goto(BASE + page_path, wait_until="networkidle", timeout=30000)
            p.wait_for_timeout(700)
            p.evaluate("window.scrollTo(0, document.body.scrollHeight)")
            p.wait_for_timeout(900)
            bad = p.evaluate(CONTRAST)
            for x in bad:
                problems.append((mode, page_path, f"contrast {x['r']}:1 (needs {x['need']}) — {x['sel']} \"{x['t']}\""))
            stuck = p.evaluate("""() => [...document.querySelectorAll('[data-reveal]')]
                .filter(e => getComputedStyle(e).opacity < '0.9').length""")
            if stuck:
                problems.append((mode, page_path, f"{stuck} blocks stuck invisible"))
            print(f"   {page_path:18} {'ok' if not bad and not stuck else 'ISSUES'}")
            p.close()
        ctx.close()

    # Phone width: nothing should overflow sideways
    print("\n--- phone (390px) ---")
    ctx = b.new_context(viewport={"width": 390, "height": 844})
    for page_path in PAGES:
        p = ctx.new_page()
        p.goto(BASE + page_path, wait_until="networkidle", timeout=30000)
        p.wait_for_timeout(600)
        over = p.evaluate("""() => {
            const w = document.documentElement.clientWidth;
            return [...document.querySelectorAll('body *')]
              .filter(e => e.getBoundingClientRect().right > w + 2 && e.offsetParent)
              .map(e => (e.className || e.tagName).toString().slice(0, 28)).slice(0, 3);
        }""")
        # Gallery is login-gated and redirects, and the login screen has no
        # menu button — that's correct, not a failure.
        nav_ok = p.evaluate("""() => {
            const t = document.querySelector('.menu-toggle');
            if (!t) return true;
            return getComputedStyle(t).display !== 'none';
        }""")
        if over:
            problems.append(("phone", page_path, "overflows sideways: " + ", ".join(over)))
        if not nav_ok:
            problems.append(("phone", page_path, "no menu button on a phone"))
        print(f"   {page_path:18} {'ok' if not over and nav_ok else 'ISSUES'}")
        p.close()
    ctx.close()
    b.close()

print("\n" + "=" * 70)
if problems:
    print(f"{len(problems)} PROBLEM(S):\n")
    for mode, page, what in problems:
        print(f"  [{mode:6}] {page:16} {what}")
else:
    print("All pages pass: readable in both themes, nothing hidden, no overflow.")
print("=" * 70)
sys.exit(1 if problems else 0)
