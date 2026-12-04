"""Stands in for Caddy on a machine that isn't the Pi.

On the Pi, Caddy serves the pages, proxies /api/* to Flask, serves the
photos out of backend/uploads/, and sends the Content-Security-Policy.
On a laptop there is no Caddy, so this does the same four things — and
reads the policy out of the real Caddyfile rather than inventing a
friendlier one, because a page that only works under a permissive policy
is a page that breaks when it reaches the Pi.

It also does one thing Caddy does not: it marks every page as "do not
index" and stamps a badge in the corner.

That matters more than it sounds. A test copy on a Cloudflare tunnel is a
public URL with the church's words on it, and Google will index it and
then treat the real site and the test copy as duplicates of each other.
The church is already losing search results to a duplicate — an old site
on standrewsbaptistchurch.ca — and a third one would make that worse.

The marking is done to the response on its way out, not to the files.
staging.sh edits the HTML on disk, which is safe there because it runs on
a throwaway clone. Here the folder is probably the same one you would zip
up or push from, and a STAGING badge committed by accident would end up on
the real site. Nothing on disk is touched.

Run it through localtest.sh rather than directly.
"""
import http.server
import os
import re
import socketserver
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
API = "http://127.0.0.1:" + (sys.argv[2] if len(sys.argv) > 2 else "5000")

# Which addresses to answer on. Default is loopback only, so nothing
# outside this computer can reach it at all. SABC_BIND=0.0.0.0 opens it to
# the local network, which is how you look at the site on your phone
# without putting anything on the internet. The Flask backend stays on
# loopback either way — only this front end is ever exposed, and it is the
# one that adds the do-not-index marking.
BIND = os.environ.get("SABC_BIND", "127.0.0.1")

_caddy = (ROOT / "backend" / "Caddyfile.example").read_text()
_m = re.search(r'Content-Security-Policy "([^"]+)"', _caddy)
CSP = _m.group(1) if _m else None

BADGE = (
    '<div style="position:fixed;right:10px;bottom:10px;z-index:9999;'
    'background:#a62929;color:#fff;font:700 11px -apple-system,Arial,sans-serif;'
    'letter-spacing:.08em;padding:6px 10px;border-radius:6px;opacity:.92;'
    'pointer-events:none">TEST COPY &mdash; NOT LIVE</div>'
).encode()
NOINDEX = b'<meta name="robots" content="noindex, nofollow">'


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    # ---- Proxy the two things Flask owns --------------------------------
    def _proxy(self, method):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        req = urllib.request.Request(API + self.path, data=body, method=method)
        for h in ("Content-Type", "Cookie", "If-None-Match", "Accept"):
            if self.headers.get(h):
                req.add_header(h, self.headers[h])
        try:
            with urllib.request.urlopen(req) as r:
                self._relay(r.status, r.headers, r.read())
        except urllib.error.HTTPError as e:
            self._relay(e.code, e.headers, e.read())
        except Exception as exc:
            self.send_error(502, f"The backend did not answer: {exc}")

    def _relay(self, status, headers, data):
        self.send_response(status)
        for k, v in headers.items():
            if k.lower() not in ("transfer-encoding", "connection", "content-length"):
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if data:
            try:
                self.wfile.write(data)
            except BrokenPipeError:
                pass          # the browser gave up on an image; harmless

    def do_POST(self):
        return self._proxy("POST")

    def do_GET(self):
        if self.path.startswith("/api/") or self.path.startswith("/uploads/"):
            return self._proxy("GET")
        return self._serve_page()

    # ---- Pages, with the markings added on the way out ------------------
    def _serve_page(self):
        path = self.translate_path(self.path)
        p = Path(path)
        if p.is_dir():
            p = p / "index.html"
        if not p.is_file():
            nf = ROOT / "404.html"
            if nf.is_file():
                self._send_html(nf.read_bytes(), status=404)
            else:
                self.send_error(404, "Not found")
            return
        if p.suffix.lower() in (".html", ".htm"):
            self._send_html(p.read_bytes())
        else:
            return super().do_GET()

    def _send_html(self, raw, status=200):
        # <head> may be absent (the pages are hand-written), so fall back
        # to the start of the document rather than silently not marking it.
        if b"<head>" in raw:
            raw = raw.replace(b"<head>", b"<head>" + NOINDEX, 1)
        elif b"<title>" in raw:
            raw = raw.replace(b"<title>", NOINDEX + b"<title>", 1)
        if b"</body>" in raw:
            raw = raw.replace(b"</body>", BADGE + b"</body>", 1)
        else:
            raw += BADGE
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            self.wfile.write(raw)
        except BrokenPipeError:
            pass

    def end_headers(self):
        if CSP and not self.path.startswith("/api/"):
            self.send_header("Content-Security-Policy", CSP)
        # The header version, which search engines honour even for things
        # that are not HTML and cannot carry a meta tag.
        self.send_header("X-Robots-Tag", "noindex, nofollow, noarchive")
        super().end_headers()

    def log_message(self, fmt, *args):
        # Quiet about the ordinary, loud about anything that failed, so a
        # problem is visible without scrolling through every image request.
        line = fmt % args
        if " 200 " not in line and " 304 " not in line:
            sys.stderr.write(f"  {line}\n")


if CSP is None:
    print("  WARNING: could not read the Content-Security-Policy out of")
    print("           backend/Caddyfile.example, so pages are being served")
    print("           without it. Anything you test now may still break on")
    print("           the Pi. Worth sorting out before trusting this.")

socketserver.TCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer((BIND, PORT), Handler) as httpd:
    where = "every interface" if BIND == "0.0.0.0" else BIND
    print(f"  Front end on {where} port {PORT}  (api → {API})")
    sys.stdout.flush()
    httpd.serve_forever()
