"""Checks the login brute-force lockout after the client_ip() change.

client_ip() is shared between the assistant's rate limit and the login
lockout, so changing it touches authentication. Two things have to hold:

  1. The lockout still works — someone guessing passwords gets stopped.
  2. One person guessing wrong does not lock out the whole church, which
     is the reason the forwarded header is trusted on the normal path.
  3. Forging that header from off-proxy no longer hands out a fresh
     lockout bucket per request, which would have made the lockout
     meaningless to anyone who could reach the Pi directly.

Run:  python3 tests/attack_lockout.py
"""
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path

from werkzeug.security import generate_password_hash

REAL_BACKEND = Path(__file__).resolve().parent.parent / "backend"
WHO = "someone@test.invalid"          # not a real address
OFF_PROXY = {"REMOTE_ADDR": "203.0.113.99"}

passed, failed = 0, 0


def check(label, ok, detail=""):
    global passed, failed
    if ok:
        print(f"  PASS  {label}")
        passed += 1
    else:
        print(f"  FAIL  {label}" + (f"  → {detail}" if detail else ""))
        failed += 1


tmp = Path(tempfile.mkdtemp(prefix="sabc-lockout-"))
# Every module beside app.py, not just app.py: it imports its
# neighbours and a lone copy will not start.
for _m in REAL_BACKEND.glob("*.py"):
    shutil.copy(_m, tmp / _m.name)
(tmp / "config.json").write_text(json.dumps({
    "secret_key": "test-only", "cookie_secure": False,
    "password_hash": generate_password_hash("SharedChurch1")}))
(tmp / "admins.json").write_text(json.dumps(
    [{"id": "t", "name": "Tester", "email": WHO, "access": "Full Admin"}]))
# app.py imports its own modules (livestream, and whatever comes
# next). Loading it by path does NOT put its folder on sys.path, so
# those imports fail with ModuleNotFoundError unless we say where
# to look. The real Pi never hits this: there, app.py is run from
# its own directory.
sys.path.insert(0, str(tmp))
spec = importlib.util.spec_from_file_location("lockout_app", tmp / "app.py")
mod = importlib.util.module_from_spec(spec)
sys.modules["lockout_app"] = mod
spec.loader.exec_module(mod)
client = mod.app.test_client()


def guess(password="wrong", forwarded=None, off_proxy=False):
    kwargs = {}
    if forwarded:
        kwargs["headers"] = {"CF-Connecting-IP": forwarded}
    if off_proxy:
        kwargs["environ_base"] = OFF_PROXY
    r = client.post("/api/auth/password",
                    json={"email": WHO, "password": password, "method": "email"},
                    **kwargs)
    return r.status_code, (r.get_json() or {})


print("=== 1. The lockout still stops someone guessing ===")
results = [guess(forwarded="198.51.100.5") for _ in range(12)]
locked = [r for r in results if "too many" in json.dumps(r[1]).lower()
          or r[0] == 429]
check("a run of wrong passwords gets stopped", bool(locked),
      f"last response was {results[-1]}")

print("\n=== 2. One person guessing wrong doesn't lock out the church ===")
status, body = guess(password="SharedChurch1", forwarded="198.51.100.200")
check("someone else on the same connection can still log in",
      status == 200 and body.get("ok") is True, (status, body))

print("\n=== 3. A forged header from off-proxy can't farm fresh buckets ===")
# Each request claims a different client IP. Before the fix every one of
# these landed in its own bucket, so the lockout never triggered no matter
# how many passwords were tried.
forged = [guess(forwarded=f"7.7.7.{i}", off_proxy=True) for i in range(1, 16)]
reached = sum(1 for st, b in forged
              if "too many" not in json.dumps(b).lower() and st != 429)
check("the lockout still bites despite a changing header",
      reached < 15, f"{reached} of 15 forged-header guesses reached the check")

# And the real address behind the forgery is what's actually counted.
status, body = guess(password="SharedChurch1", forwarded="7.7.7.250",
                     off_proxy=True)
check("the correct password is refused too, because that address is locked",
      "too many" in json.dumps(body).lower() or status == 429, (status, body))

print("\n=== 4. The normal path still uses the forwarded address ===")
check("a request from the proxy trusts the header",
      mod.TRUSTED_PROXY_IPS == {"127.0.0.1", "::1"}, mod.TRUSTED_PROXY_IPS)

print("\n" + "=" * 62)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 62)
sys.exit(1 if failed else 0)
