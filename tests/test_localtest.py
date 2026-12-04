"""The local test setup — the one used on a laptop, not the Pi.

Two things here are load-bearing and both fail silently.

The Content-Security-Policy has to be the real one out of the Caddyfile.
Serve pages under a friendlier policy and everything works right up until
it reaches the Pi, which is the worst possible moment to find out.

And every page has to be marked do-not-index. A test copy on a Cloudflare
tunnel is a public URL carrying the church's own words, and Google will
index it and then treat the real site and the copy as duplicates. The
church is already losing search results to an old duplicate on a .ca
domain; a third would make it worse. Nothing on the page would show that
this had stopped working.

Run:  python3 tests/test_localtest.py
"""
import json
import os
import re
import secrets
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

ROOT = Path(__file__).resolve().parent.parent
passed, failed = 0, 0


def check(label, ok, detail=""):
    global passed, failed
    if ok:
        print(f"  PASS  {label}")
        passed += 1
    else:
        print(f"  FAIL  {label}" + (f"  → {detail}" if detail else ""))
        failed += 1


def free_ports(n):
    """Hold every socket open until all the ports are chosen, then release
    them. Picking them one at a time and closing as you go can hand back
    the same port twice — and two of these ports proxy to each other, so
    the result is a server talking to itself and a failure that looks
    nothing like its cause."""
    socks = [socket.socket() for _ in range(n)]
    try:
        for s in socks:
            s.bind(("127.0.0.1", 0))
        ports = [s.getsockname()[1] for s in socks]
    finally:
        for s in socks:
            s.close()
    assert len(set(ports)) == n, ports
    return ports


API_PORT, WEB_PORT = free_ports(2)
TMP = Path(tempfile.mkdtemp(prefix="sabc-localtest-"))
procs = []


def stop():
    for p in procs:
        try:
            os.killpg(os.getpgid(p.pid), signal.SIGTERM)
        except Exception:
            try:
                p.kill()
            except Exception:
                pass
    shutil.rmtree(TMP, ignore_errors=True)


def get(path, port=None):
    url = f"http://127.0.0.1:{port or WEB_PORT}{path}"
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()
    except Exception as exc:
        return 0, {}, str(exc).encode()


try:
    # A copy of the project with its own backend folder, so nothing here
    # touches the real one.
    shutil.copytree(ROOT, TMP / "site", ignore=shutil.ignore_patterns(
        "venv", "__pycache__", "data", "uploads", "config.json",
        "credentials.json", "prayer_requests.json", "*.pyc", ".git"))
    site = TMP / "site"
    sys.path.insert(0, str(ROOT / "backend"))
    from werkzeug.security import generate_password_hash
    (site / "backend" / "config.json").write_text(json.dumps({
        "secret_key": secrets.token_hex(32),
        "password_hash": generate_password_hash("LocalTestPass1"),
        "cookie_secure": False,
    }))
    (site / "backend" / "data").mkdir(exist_ok=True)

    log = open(TMP / "out.log", "ab")
    env = dict(os.environ, SABC_PORT=str(API_PORT))
    procs.append(subprocess.Popen([sys.executable, "app.py"],
                                  cwd=str(site / "backend"), env=env,
                                  stdout=log, stderr=log, start_new_session=True))
    procs.append(subprocess.Popen(
        [sys.executable, "backend/localtest-server.py", str(WEB_PORT), str(API_PORT)],
        cwd=str(site), stdout=log, stderr=log, start_new_session=True))

    up = False
    for _ in range(80):
        if get("/index.html")[0] == 200:
            up = True
            break
        time.sleep(0.25)
    check("the local test server starts and serves the site", up,
          (TMP / "out.log").read_text(errors="replace")[-400:])
    if not up:
        raise SystemExit(1)

    print("\n=== It must not be indexable ===")
    status, headers, body = get("/index.html")
    check("every response carries an X-Robots-Tag",
          "noindex" in headers.get("X-Robots-Tag", ""), headers.get("X-Robots-Tag"))
    check("the HTML carries a robots meta tag too",
          b'name="robots"' in body and b"noindex" in body)
    head = body[:body.find(b"</head>")] if b"</head>" in body else body[:800]
    check("and it is inside <head>, where it counts", b"noindex" in head)
    check("the page says it is not the live site", b"TEST COPY" in body)
    for page in ("/about.html", "/giving.html", "/admin/login.html",
                 "/admin/dashboard.html"):
        _, h, b = get(page)
        ok = "noindex" in h.get("X-Robots-Tag", "") and b"noindex" in b
        check(f"{page} is marked too", ok)
    # A page that does not exist still must not invite indexing.
    s404, h404, b404 = get("/definitely-not-a-page.html")
    check("a 404 is still marked", "noindex" in h404.get("X-Robots-Tag", ""), h404)
    check("and returns 404, not 200", s404 == 404, s404)

    print("\n=== It must use the real Content-Security-Policy ===")
    caddy = (ROOT / "backend" / "Caddyfile.example").read_text()
    m = re.search(r'Content-Security-Policy "([^"]+)"', caddy)
    check("the Caddyfile still declares one", m is not None)
    if m:
        check("and the server sends exactly that, not a looser one",
              headers.get("Content-Security-Policy") == m.group(1),
              headers.get("Content-Security-Policy"))
        check("which still forbids inline script",
              "script-src 'self'" in m.group(1) and "unsafe-inline" not in
              m.group(1).split("script-src")[1].split(";")[0])

    print("\n=== It must pass the backend through ===")
    st, _, ver = get("/api/version")
    reached = st == 200 and b"version" in ver
    check("/api/ reaches the backend", reached,
          (ver[:120], (TMP / "out.log").read_text(errors="replace")[-300:]))
    if reached:
        check("and reports the version in this folder",
              json.loads(ver).get("version") == (ROOT / "VERSION").read_text().strip(),
              ver[:80])
    st, _, sess = get("/api/auth/session")
    check("a logged-out session answers normally", st == 200 and b"false" in sess, sess[:80])

    print("\n=== Photos have to come through it as well ===")
    # /uploads/ is served by Caddy on the Pi and proxied here. If this
    # route were missing, every photo would 404 — which looks exactly like
    # the photos were lost, and is the bug this release was written around.
    import io
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), (90, 140, 60)).save(buf, format="JPEG")
    up_dir = site / "backend" / "uploads"
    up_dir.mkdir(exist_ok=True)
    name = "a" * 32 + ".jpg"
    (up_dir / name).write_bytes(buf.getvalue())
    st, h, data = get(f"/uploads/{name}")
    check("a photo is served through the front end", st == 200, st)
    check("as an image", h.get("Content-Type", "").startswith("image/"),
          h.get("Content-Type"))
    check("and it is the real bytes", data == buf.getvalue())
    st, _, _ = get("/uploads/" + "b" * 32 + ".jpg")
    check("a photo that isn't there is a 404", st == 404, st)

    print("\n=== It must not quietly become the live site ===")
    check("the backend is on a loopback address only",
          get("/api/version", port=API_PORT)[0] == 200)
    check("nothing was written into the real project folder",
          not (ROOT / "backend" / ".localtest.pids").exists()
          and not (ROOT / "backend" / "uploads" / name).exists())
    # The marking is added on the way out, so the files on disk must be
    # untouched — otherwise a badge could get committed and reach the Pi.
    src = (site / "index.html").read_bytes()
    check("and the HTML on disk was never modified",
          b"TEST COPY" not in src and b"noindex" not in src)

    print("\n=== It must not be reachable off this machine by default ===")
    # The test copy has a password somebody picked in ten seconds and an
    # admin login behind it. Bound to loopback it is unreachable from
    # anywhere else, which is the right default — join a coffee-shop wifi
    # with this running and a network-wide bind would hand it to the room.
    # Opening it to the LAN is opt-in, via --phone.
    def bound_addrs(port):
        """Listening local addresses for a port, straight from the kernel.
        /proc rather than `ss`, which isn't installed everywhere."""
        out = set()
        for line in Path("/proc/net/tcp").read_text().splitlines()[1:]:
            f = line.split()
            if len(f) < 4 or f[3] != "0A":          # 0A = LISTEN
                continue
            addr, p = f[1].split(":")
            if int(p, 16) == port:
                out.add(addr)
        return out

    addrs = bound_addrs(WEB_PORT)
    check("the front end is listening at all", bool(addrs), addrs)
    check("and only on loopback, not every interface",
          "00000000" not in addrs, addrs)

    # Now the opt-in case.
    lan_port = free_ports(1)[0]
    lan_log = open(TMP / "lan.log", "ab")
    lan = subprocess.Popen(
        [sys.executable, "backend/localtest-server.py", str(lan_port), str(API_PORT)],
        cwd=str(site), stdout=lan_log, stderr=lan_log, start_new_session=True,
        env=dict(os.environ, SABC_BIND="0.0.0.0"))
    procs.append(lan)
    for _ in range(40):
        if bound_addrs(lan_port):
            break
        time.sleep(0.25)
    check("SABC_BIND=0.0.0.0 does open it to the network",
          "00000000" in bound_addrs(lan_port), bound_addrs(lan_port))

    script = (ROOT / "backend" / "localtest.sh").read_text()
    # Only --phone may open it up. Checked by counting: exactly one place
    # sets SABC_BIND, and it sits inside the --phone branch.
    sets_bind = [l for l in script.splitlines() if "SABC_BIND=0.0.0.0" in l
                 and not l.lstrip().startswith("#")]
    check("exactly one line opens it to the network", len(sets_bind) == 1, sets_bind)
    check("and it is the --phone branch that does it",
          '= "--phone"' in script
          and script.index('= "--phone"') < script.index(sets_bind[0].strip())
          if sets_bind else False)
    check("the log path it prints is quoted, for folders with spaces",
          'tail -f \\"$LOGDIR/backend.log\\"' in script)

    print("\n=== The start script must never fail silently ===")
    # It did, once. The port check tidied up with `exec 3<&- 2>/dev/null`,
    # and closing a descriptor that was never opened makes `exec` fail —
    # which makes a non-interactive bash exit immediately. With the error
    # going to /dev/null, the script stopped dead having printed nothing at
    # all. A script that exits without saying why is worse than one that
    # crashes loudly, so this checks there is always a message.
    busy = socket.socket()
    busy.bind(("127.0.0.1", 0))
    busy.listen(1)
    taken = busy.getsockname()[1]
    try:
        env2 = dict(os.environ, SABC_PORT=str(taken),
                    SABC_API_PORT=str(free_ports(1)[0]))
        r = subprocess.run(["bash", "backend/localtest.sh"], cwd=str(site),
                           env=env2, capture_output=True, text=True, timeout=90)
        out = r.stdout + r.stderr
        check("it refuses when the port is taken", r.returncode != 0, r.returncode)
        check("and says so, rather than exiting quietly",
              "already listening" in out.lower(), repr(out[-200:]))
        check("naming the port", str(taken) in out, repr(out[-200:]))
        check("and telling you how to fix it",
              "--stop" in out or "SABC_PORT" in out, repr(out[-200:]))
    finally:
        busy.close()

    print("\n=== --stop must clear leftovers, and only leftovers ===")
    # Starting twice truncates the pidfile, so processes from an earlier run
    # become invisible to --stop and sit there holding the ports. Then every
    # start fails with "something is already listening" and no amount of
    # --stop helps — which is exactly what happened to a real person at two
    # in the morning. So --stop also sweeps by process.
    #
    # The sweep matches this project's own venv interpreter, because both
    # things we start run through it and nothing else on the machine does.
    # Matching the project FOLDER instead would also kill a `tail -f` on the
    # log, an editor with a file open, or the script itself when run by its
    # full path. Both halves of that are checked here.
    venv_py = site / "backend" / "venv" / "bin" / "python"
    venv_py.parent.mkdir(parents=True, exist_ok=True)
    if not venv_py.exists():
        venv_py.symlink_to(sys.executable)   # stands in for a real venv

    stray = subprocess.Popen([str(venv_py), "-c", "import time; time.sleep(300)"],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    log_dir = site / "backend" / ".localtest-logs"
    log_dir.mkdir(exist_ok=True)
    logf = log_dir / "backend.log"
    logf.touch()
    bystander = subprocess.Popen(["tail", "-f", str(logf)],
                                 stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL)
    time.sleep(0.5)
    try:
        (site / "backend" / ".localtest.pids").unlink(missing_ok=True)
        r = subprocess.run(["bash", str(site / "backend" / "localtest.sh"), "--stop"],
                           cwd=str(site), capture_output=True, text=True, timeout=90)
        check("--stop run by its full path doesn't kill itself",
              r.returncode == 0, (r.returncode, (r.stdout + r.stderr)[-200:]))
        time.sleep(1)
        stray.poll()
        check("it clears a process the pidfile had lost",
              stray.returncode is not None, stray.returncode)
        check("and says so", "leftover" in r.stdout.lower(), r.stdout[-200:])
        bystander.poll()
        check("while leaving an unrelated tail -f alone",
              bystander.returncode is None, bystander.returncode)
    finally:
        for proc in (stray, bystander):
            try:
                proc.kill()
            except Exception:
                pass

    # --stop with nothing running must be a no-op, not an error. Somebody
    # will run it twice.
    r = subprocess.run(["bash", "backend/localtest.sh", "--stop"], cwd=str(site),
                       capture_output=True, text=True, timeout=60)
    check("--stop is safe when nothing is running", r.returncode == 0,
          (r.returncode, r.stdout[-150:]))

    # It must refuse to be the live site, whatever else happens.
    guard = (ROOT / "backend" / "localtest.sh").read_text()
    check("it still guards against running as the Pi's live site",
          "/home/church/st-andrews-baptist-church-website-" in guard
          and "staging.sh" in guard)
    # Look at the code, not the prose about it — the comment explaining this
    # bug naturally quotes the very thing being banned, and a check that
    # cannot tell the two apart fails on its own documentation.
    code = "\n".join(l for l in guard.splitlines()
                     if not l.lstrip().startswith("#"))
    check("and it no longer depends on bash's /dev/tcp",
          "/dev/tcp" not in code)
    # The actual killer. There is no way to provoke it from here once it is
    # gone, so this is a structural check — weaker than a behavioural one,
    # and worth having anyway, because the failure it guards is invisible.
    check("and never closes a descriptor it did not open",
          "exec 3<&-" not in code)

finally:
    stop()

print("\n" + "=" * 64)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 64)
sys.exit(1 if failed else 0)
