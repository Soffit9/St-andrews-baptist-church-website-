"""Scans the whole project for anything that must not be made public.

Run this before every upload to GitHub. A public repository is safe — the
site's security never depended on the code being hidden — but it stops
being safe the moment a secret gets committed by accident, because git
history keeps it forever even after you delete the line.

    python3 tests/check_no_secrets.py

Exit code 0 means nothing suspicious. Anything else, read what it says and
do not upload until it's clean.
"""
import fnmatch
import io
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def gitignore_patterns():
    """What .gitignore says can never reach GitHub.

    A file that git refuses to commit is not a leak, and flagging it anyway
    trains you to skim past the output — which is how a real one gets
    through. So anything ignored is skipped entirely, and what's left is
    only what would actually be published.
    """
    path = ROOT / ".gitignore"
    if not path.exists():
        return []
    out = []
    for raw in io.open(path, encoding="utf-8", errors="replace"):
        line = raw.strip()
        if not line or line.startswith("#") or line.startswith("!"):
            continue
        out.append(line.rstrip("/"))
    return out


IGNORED = gitignore_patterns()


def is_ignored(rel):
    for pat in IGNORED:
        if fnmatch.fnmatch(rel, pat) or fnmatch.fnmatch(rel, pat + "/*"):
            return True
        # A bare name in .gitignore matches that name at any depth.
        if "/" not in pat:
            parts = rel.split("/")
            if any(fnmatch.fnmatch(p, pat) for p in parts):
                return True
    return False

# Files that live on the Pi and must never be committed, whatever happens.
FORBIDDEN_FILES = [
    "backend/config.json",
    "backend/credentials.json",
    "backend/admins.local.json",
    "backend/prayer_requests.json",
    "backend/visits.json",
]
FORBIDDEN_DIRS = ["backend/data"]

# Addresses the church publishes on purpose. Anything else in the code is
# somebody's personal address that nobody agreed to make public.
ALLOWED_EMAILS = {
    "ladd@thebeggardanced.com",
    "standrewsbaptistfunds@outlook.com",
}
# Things this check is right to find, that are staying put on purpose for
# now, each with the thing that has to happen before it can go and a date
# after which this stops being an excuse and the check fails again. An
# allowlist with no expiry is how a known problem becomes a forgotten one.
KNOWN_DEFERRED = {
    ("backend/admins.json", "danteeugenemclaughlin@gmail.com"): (
        "Dante's own address, seeding the first Full Admin",
        "It can come out one release AFTER the Pi has run this version once.\n"
        "      The first run copies the roster to admins.local.json (not in git)\n"
        "      and the site reads that from then on. Remove it before that and\n"
        "      the live site has no Full Admin left — that is a lockout.\n"
        "      To check the Pi is ready:  ls -l backend/admins.local.json",
        "2026-12-31",
    ),
}

ALLOWED_EMAIL_SUFFIXES = (
    ".invalid", "example.com", "example.ca", "example.org", "example.net",
    "@test.ca", "@test.invalid", "noreply@anthropic.com",
    # The church's own role addresses are meant to be public — that is the
    # entire point of them.
    "@standrewsbaptistchurch.com",
)

PATTERNS = [
    ("an Anthropic API key",      re.compile(r"sk-ant-[A-Za-z0-9_\-]{16,}")),
    ("an OpenAI-style API key",   re.compile(r"\bsk-[A-Za-z0-9]{32,}")),
    ("a Google API key",          re.compile(r"\bAIza[A-Za-z0-9_\-]{30,}")),
    ("an AWS access key",         re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("a GitHub token",            re.compile(r"\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})")),
    ("a private key file",        re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("a password hash",           re.compile(r"\b(scrypt|pbkdf2|argon2)[:$][A-Za-z0-9:$+/=._\-]{20,}")),
    ("a session secret",          re.compile(r'"secret_key"\s*:\s*"[^"]{16,}"')),
    ("a literal password",        re.compile(r'"(password|passwd|pwd)"\s*:\s*"[^"]{6,}"')),
]
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")

# A match containing one of these is plainly a stand-in, not a real secret.
# Tests need realistic-looking fakes, and refusing to scan tests at all
# would be worse — a real key could hide in one.
FAKE_MARKERS = ("fake", "test", "example", "placeholder", "dummy", "sample",
                "not-a-real", "changeme", "xxxx", "your.", "redacted",
                "leave alone", "leave this alone", "...",
                "livekey", "secretkey123", "attack-", "staging", "scrypt:x")

SKIP_DIRS = {".git", "__pycache__", "node_modules", "venv", ".venv"}
SKIP_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".pdf",
                 ".zip", ".woff", ".woff2", ".ttf", ".mp3", ".mp4"}

findings = []


def looks_fake(text):
    low = text.lower()
    return any(m in low for m in FAKE_MARKERS)


# Test files legitimately contain invented addresses and fixture passwords —
# that is what a test is. Flagging those trains you to ignore the output,
# which is how a real one slips past. So inside tests/, the two noisy checks
# are dropped and everything genuinely dangerous is still checked: real API
# keys, private keys, password hashes and session secrets.
NOISY_IN_TESTS = {"an email address", "a literal password"}


def scan_file(path):
    rel = path.relative_to(ROOT).as_posix()
    in_tests = rel.startswith("tests/")
    try:
        text = io.open(path, encoding="utf-8", errors="replace").read()
    except Exception:
        return
    for line_no, line in enumerate(text.splitlines(), 1):
        if len(line) > 4000:
            line = line[:4000]
        for label, rx in PATTERNS:
            if in_tests and label in NOISY_IN_TESTS:
                continue
            for m in rx.finditer(line):
                if looks_fake(m.group(0)) or looks_fake(line):
                    continue
                findings.append((rel, line_no, label, m.group(0)[:48]))
        if in_tests:
            continue
        for m in EMAIL_RE.finditer(line):
            addr = m.group(0)
            low = addr.lower()
            if low in ALLOWED_EMAILS or low.endswith(ALLOWED_EMAIL_SUFFIXES):
                continue
            if looks_fake(addr):
                continue
            findings.append((rel, line_no, "an email address", addr))


print("Checking the project for anything that shouldn't be public…\n")

# 1. Pi-only files that git isn't already refusing to commit. If one of
#    these exists AND isn't gitignored, that's a real problem.
for rel in FORBIDDEN_FILES:
    if (ROOT / rel).exists() and not is_ignored(rel):
        findings.append((rel, 0, "a Pi-only file that is NOT gitignored", rel))
for rel in FORBIDDEN_DIRS:
    d = ROOT / rel
    if d.is_dir() and any(d.iterdir()) and not is_ignored(rel):
        n = len(list(d.rglob("*")))
        findings.append((rel + "/", 0, "live content that is NOT gitignored", f"{n} files"))

# 2. Everything else, by content.
scanned = 0
for path in sorted(ROOT.rglob("*")):
    if not path.is_file():
        continue
    rel = path.relative_to(ROOT).as_posix()
    parts = set(path.relative_to(ROOT).parts)
    if parts & SKIP_DIRS or path.suffix.lower() in SKIP_SUFFIXES:
        continue
    if is_ignored(rel):          # git will never publish it
        continue
    scan_file(path)
    scanned += 1

print(f"  scanned {scanned} files\n")

# Split the findings: the ones we already know about and have a plan for,
# and the ones that are news. Only the news stops an upload. A deferred
# item whose date has passed counts as news again.
today = time.strftime("%Y-%m-%d")
real, deferred, expired = [], [], []
for f in findings:
    rel, line_no, label, snippet = f
    known = KNOWN_DEFERRED.get((rel, snippet))
    if not known:
        real.append(f)
        continue
    what, unblock, until = known
    (expired if today > until else deferred).append((f, what, unblock, until))

print("=" * 66)

for (rel, line_no, label, snippet), what, unblock, until in deferred:
    print(f"KNOWN, STAYING FOR NOW — {rel}:{line_no}")
    print(f"  {snippet}")
    print(f"  {what}.")
    print(f"      {unblock}")
    print(f"  Nagging starts {until}.")
    print()

for (rel, line_no, label, snippet), what, unblock, until in expired:
    print(f"OVERDUE since {until} — {rel}:{line_no}")
    print(f"  {snippet}")
    print(f"  {what}. This was meant to be gone by now.")
    print(f"      {unblock}")
    print()

if real:
    print(f"{len(real)} THING(S) TO LOOK AT — do not upload yet\n")
    for rel, line_no, label, snippet in real:
        where = f"{rel}:{line_no}" if line_no else rel
        print(f"  {where}")
        print(f"      {label}: {snippet}")
    print()
    print("If any of that is real, take it out BEFORE committing. Once it's in")
    print("git history, deleting the line later does not remove it.")
elif expired:
    print("Nothing new, but the item above is past its date. Deal with it.")
elif deferred:
    print("Nothing new. The item above is known and safe to upload with.")
else:
    print("Nothing suspicious. Safe to upload.")

print("=" * 66)
sys.exit(1 if (real or expired) else 0)
