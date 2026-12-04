"""Serves the site's static files with the same Content-Security-Policy the
live site sends, so visual work is checked under the real policy."""
import http.server
import re
import socketserver
from pathlib import Path

# The project folder, worked out from where this file is. It used to be a
# hardcoded absolute path, which meant the tests silently served the
# original copy of the site even when run from a clone — so a change you
# made in the clone was invisible and the tests passed when they should
# not have. Derive it.
ROOT = str(Path(__file__).resolve().parent.parent)
_caddy = Path(ROOT + "/backend/Caddyfile.example").read_text()
_m = re.search(r'Content-Security-Policy "([^"]+)"', _caddy)
CSP = _m.group(1) if _m else None


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        if CSP:
            self.send_header("Content-Security-Policy", CSP)
        super().end_headers()

    def log_message(self, *a):
        pass


socketserver.TCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("127.0.0.1", 8113), Handler) as httpd:
    httpd.serve_forever()
