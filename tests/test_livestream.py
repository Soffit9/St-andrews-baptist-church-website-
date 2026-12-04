"""Live-stream detection, against a fake YouTube.

Every call to YouTube is injected, so this runs with no API key, no
network, and no waiting for a Sunday. That matters for more than
convenience: the interesting cases here are the ones you cannot arrange on
demand — a funeral being streamed, the quota running out mid-service, a
reply arriving in a shape nobody expected.

The rule this is really protecting: a church website must not break, and
must not lie, because of something happening at Google. Every failure
should end with the feature quietly off, never with a 500 and never with a
wedding announced on the home page as Sunday Worship.

Run:  python3 tests/test_livestream.py
"""
import importlib.util
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("livestream", ROOT / "backend" / "livestream.py")
ls = importlib.util.module_from_spec(spec)
sys.modules["livestream"] = ls
spec.loader.exec_module(ls)

passed, failed = 0, 0


def check(label, ok, detail=""):
    global passed, failed
    if ok:
        print(f"  PASS  {label}")
        passed += 1
    else:
        print(f"  FAIL  {label}" + (f"  → {detail}" if detail else ""))
        failed += 1


CFG = {"youtube_api_key": "fake-key", "youtube_channel_handle": "@gibo2222"}


def fake_youtube(channel=True, videos=(), playlist_items=None, fail=None):
    """Stands in for the three API calls, counting what gets asked for."""
    calls = []

    def fetch(endpoint, key, **params):
        calls.append((endpoint, params))
        if fail == endpoint:
            return None
        if endpoint == "channels":
            if not channel:
                return {"items": []}
            return {"items": [{"contentDetails":
                    {"relatedPlaylists": {"uploads": "UUfake"}}}]}
        if endpoint == "playlistItems":
            items = playlist_items
            if items is None:
                items = [{"contentDetails": {"videoId": v["id"]}} for v in videos]
            return {"items": items}
        if endpoint == "videos":
            return {"items": list(videos)}
        return {}

    fetch.calls = calls
    return fetch


def vid(vid_id, title, state="none", ended=None, started=None, published="2026-11-29T15:00:00Z"):
    details = {}
    if ended:
        details["actualEndTime"] = ended
    if started:
        details["actualStartTime"] = started
    return {"id": vid_id,
            "snippet": {"title": title, "liveBroadcastContent": state,
                        "publishedAt": published},
            "liveStreamingDetails": details}


# =====================================================================
print("=== 1. Switched off until it is configured ===")
ls.reset_cache()
check("no API key means the whole feature is off",
      ls.check({})["enabled"] is False)
check("and it reports not-live rather than erroring",
      ls.check({})["live"] is False)
ls.reset_cache()
r = ls.check({"youtube_api_key": "k"})
check("a key with no channel is off too", r.get("enabled") and not r.get("live"))

print("\n=== 2. A service is live ===")
ls.reset_cache()
f = fake_youtube(videos=[
    vid("abc123", "Rev. Ladd Dunfield sermon for November 29, 2026",
        state="live", started="2026-11-29T14:30:00Z")])
r = ls.check(CFG, fetch=f)
check("it notices", r["live"] is True, r)
check("and hands back the right video", r.get("video_id") == "abc123", r)
check("with the title", "sermon" in (r.get("title") or "").lower())

print("\n=== 3. It never uses the expensive endpoint ===")
# search.list has its own allowance of about 100 calls a DAY, separate from
# everything else. Checking every few minutes would exhaust it before
# lunchtime, and then the feature silently stops working on the one morning
# it is needed.
endpoints = [c[0] for c in f.calls]
check("search.list is never called", "search" not in endpoints, endpoints)
check("it walks the uploads playlist instead", "playlistItems" in endpoints)
check(f"and the whole check is {len(endpoints)} calls", len(endpoints) <= 3, endpoints)

print("\n=== 4. Something live that is NOT a service ===")
# A funeral, a wedding, or a test broadcast must not appear on the home
# page under "Sunday Worship". This is the case where being wrong would
# actually hurt somebody.
ls.reset_cache()
f2 = fake_youtube(videos=[vid("fun1", "Funeral service for a dear friend",
                              state="live", started="2026-12-02T13:00:00Z")])
r = ls.check(CFG, fetch=f2)
check("it is NOT announced as the Sunday service", r["live"] is False, r)
check("but it is not ignored either — flagged for a person",
      r.get("unknown") and r["unknown"]["video_id"] == "fun1", r.get("unknown"))

ls.reset_cache()
f3 = fake_youtube(videos=[vid("t1", "Camera test please ignore", state="live")])
check("a test broadcast is not announced either",
      ls.check(CFG, fetch=f3)["live"] is False)

for title, should in [
    ("Funeral service for a dear friend", False),
    ("Memorial service", False),
    ("Celebration of Life for Margaret", False),
    ("Wedding of John and Jane", False),
    ("Sound check", False),
    ("Private service", False),
    ("Rev. Ladd Dunfield sermon for November 29, 2026", True),
    ("Sunday Worship", True),
    ("Morning Service", True),
]:
    ls.reset_cache()
    ff = fake_youtube(videos=[vid("x", title, state="live")])
    got = ls.check(CFG, fetch=ff)["live"]
    check(f'{"announces" if should else "refuses"}: {title}', got is should, got)

# The guard above only earns its place when somebody configures a loose
# match list — which is exactly what a hurried person would do after a
# Sunday where the detection missed. "service" catches the service, and it
# also catches the funeral. The exclusion list has to win over the config,
# or it is decoration.
print("\n--- with a deliberately loose match list ---")
LOOSE = dict(CFG, live_title_match=["service", "live"])
for title, should in [
    ("Funeral service for a dear friend", False),
    ("Memorial service, live", False),
    ("Wedding service", False),
    ("Live test of the new camera", False),
    ("Sunday service", True),
]:
    ls.reset_cache()
    ff = fake_youtube(videos=[vid("x", title, state="live")])
    got = ls.check(LOOSE, fetch=ff)["live"]
    check(f'{"announces" if should else "refuses"} (loose): {title}', got is should, got)

# And a church must be able to ADD to the list, not replace it.
ls.reset_cache()
extra = dict(CFG, live_title_match=["service"], live_title_exclude=["AGM"])
ff = fake_youtube(videos=[vid("x", "Annual AGM service", state="live")])
check("a church can add its own exclusions",
      ls.check(extra, fetch=ff)["live"] is False)
ls.reset_cache()
ff = fake_youtube(videos=[vid("x", "Funeral service", state="live")])
check("and adding one does not drop the built-in guards",
      ls.check(extra, fetch=ff)["live"] is False)

print("\n=== 5. Filing a finished broadcast ===")
ls.reset_cache()
f4 = fake_youtube(videos=[
    vid("done1", "Rev. Ladd Dunfield sermon for November 22, 2026",
        state="none", ended="2026-11-22T12:05:00Z",
        published="2026-11-22T16:00:00Z")])
r = ls.check(CFG, fetch=f4)
check("a finished service is picked up", len(r["ended"]) == 1, r["ended"])
check("and it is not treated as still live", r["live"] is False)

n = [0]
def mkid():
    n[0] += 1
    return f"auto-{n[0]}"

entries = ls.new_archive_entries(r["ended"], [], mkid)
check("it becomes one archive entry", len(entries) == 1, entries)
check("dated from the title, not the upload time",
      entries[0]["date"] == "2026-11-22", entries[0])
check("carrying the video id", entries[0]["youtube_id"] == "done1")
check("and marked as filed automatically", entries[0].get("auto") is True)

print("\n=== 6. It must never file the same service twice ===")
already = [{"id": "x", "youtube_id": "done1", "title": "Added by hand"}]
check("a recording somebody added by hand is not duplicated",
      ls.new_archive_entries(r["ended"], already, mkid) == [])
twice = ls.new_archive_entries(r["ended"], entries, mkid)
check("and running the check again adds nothing", twice == [], twice)
# Matching on the video ID rather than the title is what makes that true
# even after somebody edits the title on YouTube.
renamed = [dict(entries[0], title="A completely different title")]
check("even if the title was edited on YouTube afterwards",
      ls.new_archive_entries(r["ended"], renamed, mkid) == [])

print("\n=== 7. Dates ===")
for title, pub, want, why in [
    ("Rev. Ladd Dunfield sermon for November 22, 2026", "2026-11-23T02:00:00Z",
     "2026-11-22", "title wins over a late-night upload"),
    ("Sunday Worship", "2026-11-29T16:00:00Z", "2026-11-29", "falls back to upload date"),
    ("sermon for March 1, 2027", "", "2027-03-01", "single-digit day"),
    ("sermon for december 7 2025", "", "2025-12-07", "lowercase, no comma"),
]:
    got = ls.sermon_date(title, pub)
    check(f"{why} → {got}", got == want, f"wanted {want}")

print("\n=== 8. When YouTube misbehaves ===")
ls.reset_cache()
check("an unknown channel is reported, not crashed into",
      ls.check(CFG, fetch=fake_youtube(channel=False)).get("live") is False)
ls.reset_cache()
r = ls.check(CFG, fetch=fake_youtube(fail="playlistItems"))
check("a failed playlist call means not-live, not an exception",
      r["live"] is False and r.get("enabled") is True, r)
ls.reset_cache()
r = ls.check(CFG, fetch=fake_youtube(fail="videos"))
check("a failed video call is survivable too", r["live"] is False, r)
ls.reset_cache()
# A reply in a shape we never expected — the thing that actually happens
# when an API changes under you.
weird = lambda e, k, **p: {"items": [{"nonsense": True}]} if e != "channels" else \
    {"items": [{"contentDetails": {"relatedPlaylists": {"uploads": "UUfake"}}}]}
try:
    r = ls.check(CFG, fetch=weird)
    check("garbage from the API does not raise", r["live"] is False, r)
except Exception as e:
    check("garbage from the API does not raise", False, repr(e))

print("\n=== 9. Visitors cost no quota ===")
ls.reset_cache()
f5 = fake_youtube(videos=[vid("live9", "sermon for today", state="live")])
cfg = dict(CFG, live_poll_seconds=180)
t = 1000.0
first = ls.cached_check(cfg, fetch=f5, now=t)
calls_after_first = len(f5.calls)
for i in range(25):
    ls.cached_check(cfg, fetch=f5, now=t + i)
check("25 more visitors trigger no further API calls",
      len(f5.calls) == calls_after_first, len(f5.calls))
check("and they all get the same answer", first["live"] is True)
ls.cached_check(cfg, fetch=f5, now=t + 200)
check("but it does check again once the cache expires",
      len(f5.calls) > calls_after_first)

print("\n=== 10. A blip must not blank a player mid-service ===")
ls.reset_cache()
good = fake_youtube(videos=[vid("mid", "sermon for today", state="live")])
ls.cached_check(CFG, fetch=good, now=5000)
broken = fake_youtube(fail="playlistItems")
after = ls.cached_check(CFG, fetch=broken, now=9000)
check("the last good answer is kept when a check fails",
      after.get("live") is True, after)

print("\n" + "=" * 64)
print(f"PASSED: {passed}    FAILED: {failed}")
print("=" * 64)
sys.exit(1 if failed else 0)
