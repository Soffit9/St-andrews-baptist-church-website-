"""Checks the move of the admin roster off git, and the lockout safety net.

Changing where the roster lives touches who can log in, so the thing being
proved here is mostly negative: there is no sequence of updates that leaves
the site with nobody able to get in.

Also guards the reason for the change — no email address is allowed in the
JavaScript the site serves to visitors.

Run:  python3 tests/test_admin_migration.py
"""
import importlib.util
import io
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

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


def fresh_pi(config, shipped_roster, local_roster=None):
    """A throwaway copy of the backend, standing in for the Pi."""
    tmp = Path(tempfile.mkdtemp(prefix="sabc-roster-"))
    # Every module beside app.py, not just app.py: it imports its
    # neighbours and a lone copy will not start.
    for _m in REAL_BACKEND.glob("*.py"):
        shutil.copy(_m, tmp / _m.name)
    (tmp / "config.json").write_text(json.dumps(config))
    if shipped_roster is not None:
        (tmp / "admins.json").write_text(json.dumps(shipped_roster))
    if local_roster is not None:
        (tmp / "admins.local.json").write_text(json.dumps(local_roster))
    return tmp


def boot(tmp, name=None):
    """Start the app against that directory, as a restart would."""
    mod_name = name or ("roster_" + tmp.name.replace("-", "_"))
    # app.py imports its own modules (livestream, and whatever comes
    # next). Loading it by path does NOT put its folder on sys.path, so
    # those imports fail with ModuleNotFoundError unless we say where
    # to look. The real Pi never hits this: there, app.py is run from
    # its own directory.
    sys.path.insert(0, str(tmp))
    spec = importlib.util.spec_from_file_location(mod_name, tmp / "app.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


CFG = {"secret_key": "test-only", "cookie_secure": False}
OWNER = {"id": "o", "name": "Owner", "email": "owner@test.invalid",
         "access": "Full Admin"}
PASTOR = {"id": "p", "name": "Pastor", "email": "pastor@test.invalid",
          "access": "Full Admin"}
EDITOR = {"id": "e", "name": "Editor", "email": "editor@test.invalid",
          "access": "Can Edit"}


# =====================================================================
print("=== 1. Upgrading an existing Pi keeps everyone's access ===")
tmp = fresh_pi(CFG, [OWNER, PASTOR, EDITOR])
mod = boot(tmp, "roster_upgrade")
check("the roster moved to the gitignored file",
      (tmp / "admins.local.json").exists())
moved = json.loads((tmp / "admins.local.json").read_text())
check("all three accounts came across", len(moved) == 3, moved)
check("nobody's access level changed",
      {a["email"]: a["access"] for a in moved} ==
      {OWNER["email"]: "Full Admin", PASTOR["email"]: "Full Admin",
       EDITOR["email"]: "Can Edit"}, moved)
check("the moved file is owner-only (600)",
      oct((tmp / "admins.local.json").stat().st_mode)[-3:] == "600",
      oct((tmp / "admins.local.json").stat().st_mode)[-3:])

print("\n=== 2. A later update can't touch the live roster ===")
# Simulate `git pull` replacing the shipped template, then a restart.
(tmp / "admins.json").write_text(json.dumps(
    [{"id": "x", "name": "Template", "email": "template@example.com",
      "access": "Full Admin"}]))
mod2 = boot(tmp, "roster_after_pull")
live = [a["email"] for a in mod2.load_admins()]
check("the template did not replace the real roster",
      "template@example.com" not in live, live)
check("the real accounts are still there",
      OWNER["email"] in live and EDITOR["email"] in live, live)

print("\n=== 3. An update that DELETES the template is harmless ===")
(tmp / "admins.json").unlink()
mod3 = boot(tmp, "roster_template_gone")
live = [a["email"] for a in mod3.load_admins()]
check("the roster survives the template being deleted",
      OWNER["email"] in live and len(live) == 3, live)

# =====================================================================
print("\n=== 4. Nobody can be locked out, however config is set ===")
tmp2 = fresh_pi({**CFG, "permanent_admin_email": "owner@test.invalid"},
                [OWNER, EDITOR])
m = boot(tmp2, "roster_cfg_set")
check("the configured address is the permanent one",
      m.permanent_admin_email() == "owner@test.invalid",
      m.permanent_admin_email())

# No setting at all — the old hardcoded address is gone, so this is the
# case that would have locked someone out if it weren't handled.
tmp3 = fresh_pi(CFG, [PASTOR, EDITOR])
m = boot(tmp3, "roster_cfg_missing")
check("with no setting, the first Full Admin is used instead",
      m.permanent_admin_email() == "pastor@test.invalid",
      m.permanent_admin_email())
check("and that person really is Full Admin",
      any(a["email"] == PASTOR["email"] and a["access"] == "Full Admin"
          for a in m.load_admins()))

# An address in config that isn't in the roster yet gets added, so setting
# it on a fresh Pi is enough to get in.
tmp4 = fresh_pi({**CFG, "permanent_admin_email": "newowner@test.invalid"},
                [EDITOR])
m = boot(tmp4, "roster_cfg_new")
live = {a["email"]: a["access"] for a in m.load_admins()}
check("an address set in config is added as Full Admin",
      live.get("newowner@test.invalid") == "Full Admin", live)

# Nothing anywhere. Should not crash, and should not invent an account.
tmp5 = fresh_pi(CFG, [])
m = boot(tmp5, "roster_empty")
check("an empty roster doesn't crash", m.load_admins() == [], m.load_admins())
check("and no account is invented", m.permanent_admin_email() == "",
      m.permanent_admin_email())

# =====================================================================
print("\n=== 5. The permanent account can't be downgraded or removed ===")
tmp6 = fresh_pi({**CFG, "permanent_admin_email": "owner@test.invalid"},
                [OWNER, EDITOR])
m = boot(tmp6, "roster_downgrade")
m.save_admins([{**OWNER, "access": "View Only"}, EDITOR])
after = {a["email"]: a["access"] for a in m.load_admins()}
check("downgrading the permanent account is undone",
      after.get("owner@test.invalid") == "Full Admin", after)

m.save_admins([EDITOR])          # try to delete them outright
after = {a["email"]: a["access"] for a in m.load_admins()}
check("deleting the permanent account puts it back",
      after.get("owner@test.invalid") == "Full Admin", after)

print("\n=== 6. The admin page is told which row is permanent ===")
c = m.app.test_client()
with c.session_transaction() as s:
    s["email"] = "owner@test.invalid"
    s["name"] = "Owner"
    s["access"] = "Full Admin"
    s["last_seen"] = 9_999_999_999
rows = c.get("/api/admins").get_json()
flagged = [r for r in rows if r.get("isPermanent")]
check("exactly one row is flagged permanent", len(flagged) == 1, rows)
check("it's the right one",
      flagged and flagged[0]["email"] == "owner@test.invalid", flagged)
check("password hashes still never reach the browser",
      not any("password_hash" in r or "totp_secret" in r for r in rows))

# =====================================================================
print("\n=== 7. No email address in the JavaScript the site serves ===")
# This is the whole reason for the change: assets/*.js is downloadable by
# anyone, so an address in there is published to the world.
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")

# The one address allowed here is the church's own published contact, which
# is already printed on the About, Contact and home pages on purpose — it is
# the default value for the Contact page's email field. Anything else
# appearing in a file visitors can download is a leak, and fails.
#
# Worth replacing with a role address (office@standrewsbaptistchurch.com)
# once Cloudflare email routing is set up, so the church's public contact
# isn't tied to one person's own domain.
# Both of these are the church's own published contact points, printed in
# the Sunday bulletin and meant to be on the website. Anything else turning
# up in a file visitors can download is a leak, and fails.
PUBLISHED_CONTACT = {
    "ladd@thebeggardanced.com",              # the pastor's published address
    "standrewsbaptistfunds@outlook.com",     # e-transfer and tax receipts
}
PLACEHOLDER_SUFFIXES = (".invalid", "example.com", "example.ca",
                        "example.org", "@test.ca")

for js in sorted((ROOT / "assets").glob("*.js")):
    text = io.open(js, encoding="utf-8").read()
    hits = [h for h in EMAIL_RE.findall(text)
            if h.lower() not in PUBLISHED_CONTACT
            and not h.lower().endswith(PLACEHOLDER_SUFFIXES)]
    check(f"{js.name} carries no address it shouldn't", not hits, hits[:3])

print("\n" + "=" * 64)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 64)
sys.exit(1 if failed else 0)
