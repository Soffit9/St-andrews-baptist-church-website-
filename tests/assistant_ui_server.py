"""Serves the site with the assistant's API faked, for a browser test.

The real model is never called. This stands in for the Pi so the two front
ends can be driven for real: the public question box, and the admin
propose-review-apply flow. Whatever the browser POSTs to the store is
recorded so the test can check the merge was correct.
"""
import sys
import http.server
import json
import re
import socketserver
from pathlib import Path

# The project folder, worked out from where this file is. It used to be a
# hardcoded absolute path, which meant the tests silently served the
# original copy of the site even when run from a clone — so a change you
# made in the clone was invisible and the tests passed when they should
# not have. Derive it.
ROOT = str(Path(__file__).resolve().parent.parent)
# Default stays 8114 so the existing check and run-all keep working;
# a test that wants its own copy alongside that one passes a port.
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8114

_caddy = Path(ROOT + "/backend/Caddyfile.example").read_text()
_m = re.search(r'Content-Security-Policy "([^"]+)"', _caddy)
CSP = _m.group(1) if _m else None

CONTENT = {
    "about": {"body": "We are a church in St Andrews.", "heading": "About Us"},
    "home": {"welcome_title": "Welcome!", "service_time": "10:30 AM"},
}

# What the fake /api/ai/propose hands back.
PROPOSAL = {
    "ok": True,
    "kind": "content_edit",
    "explain": "Added the missing period and the province.",
    "changes": [{"field": "body",
                 "old": "We are a church in St Andrews.",
                 "new": "We are a church in St. Andrews, NB."}],
    "apply": {"key": "sabc_content", "op": "merge_page_fields", "page": "about",
              "fields": {"body": "We are a church in St. Andrews, NB."}},
}

SAVED = []           # every store POST the browser made
STORE_SHOULD_REFUSE = {"on": False}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def _json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/api/live":
            # Not streaming. The home page asks on every load.
            return self._json({"enabled": False, "live": False})
        if p == "/api/ai/status":
            return self._json({"enabled": True, "public": True})
        if p == "/api/auth/session":
            return self._json({"loggedIn": True, "name": "Tester",
                               "email": "tester@example.com", "access": "Can Edit"})
        if p == "/api/admins":
            return self._json([])
        if p == "/api/version":
            return self._json({"version": "ui-test"})
        if p == "/api/visits":
            return self._json({"month": 0, "days": {}})
        if p.startswith("/api/store/"):
            key = p.rsplit("/", 1)[-1]
            if key == "sabc_content":
                return self._json(CONTENT)
            return self._json([] if key != "sabc_events" else {})
        if p.startswith("/api/"):
            return self._json({"error": "not faked"}, 404)
        return super().do_GET()

    def do_POST(self):
        p = self.path.split("?")[0]
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw)
        except Exception:
            body = {}

        if p == "/api/ai/ask":
            return self._json({"ok": True,
                               "answer": "We worship on Sundays at 10:30 AM, "
                                         "at 115 King Street."})
        if p == "/api/ai/propose":
            # A hostile proposal, for the XSS test. The model's output is
            # untrusted text and lands in the page via innerHTML, so it has
            # to be escaped — this is the request that proves it.
            if body.get("request") == "__XSS__":
                return self._json({
                    "ok": True, "kind": "content_edit",
                    "explain": "<img src=x onerror=\"window.__XSS_EXPLAIN=1\">pwned",
                    "changes": [{
                        "field": "<img src=x onerror=\"window.__XSS_FIELD=1\">",
                        "old": "<script>window.__XSS_OLD=1</script>before",
                        "new": "<img src=x onerror=\"window.__XSS_NEW=1\">after",
                    }],
                    "apply": {"key": "sabc_content", "op": "merge_page_fields",
                              "page": "about", "fields": {"body": "x"}},
                })
            return self._json(PROPOSAL)
        if p.startswith("/api/store/"):
            key = p.rsplit("/", 1)[-1]
            if STORE_SHOULD_REFUSE["on"]:
                return self._json({"ok": False,
                                   "error": "View Only accounts can't save changes."}, 403)
            SAVED.append({"key": key, "value": body})
            return self._json({"ok": True})
        if p == "/api/__refuse_store":
            STORE_SHOULD_REFUSE["on"] = bool(body.get("on"))
            return self._json({"ok": True})
        if p == "/api/__saved":
            return self._json(SAVED)
        if p in ("/api/visit", "/api/visits"):   # the page records a visit on load
            return self._json({"ok": True})
        if p == "/api/prayer-requests":
            return self._json({"ok": True})
        return self._json({"error": "not faked"}, 404)

    def end_headers(self):
        if CSP and not self.path.startswith("/api/"):
            self.send_header("Content-Security-Policy", CSP)
        super().end_headers()

    def log_message(self, *a):
        pass


socketserver.TCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("127.0.0.1", PORT), Handler) as httpd:
    httpd.serve_forever()
