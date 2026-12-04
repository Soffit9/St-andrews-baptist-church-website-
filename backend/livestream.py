"""Notices when the church goes live on YouTube, and files the recording.

Two jobs:

  1. While a service is streaming, the home page shows the player instead
     of a static "watch sermons" link.
  2. When the stream ends, the finished video is added to the sermon
     archive by itself, so nobody has to remember to do it on a Sunday
     afternoon.

Why it polls the uploads playlist rather than searching
-------------------------------------------------------
YouTube's `search.list` is the obvious call and the wrong one. It has its
own allowance of about 100 calls a day, separate from everything else, so
checking every few minutes would exhaust it before lunchtime. Walking the
channel's uploads playlist and then asking about those video IDs costs
about 1 unit each out of a 10,000-a-day budget, which is roughly 1,000
checks a day. Same answer, two orders of magnitude cheaper.

What it will not do
-------------------
It will not claim a stream is the Sunday service unless the title says so.
A channel that goes live with a funeral, a wedding, a Bible study or a test
broadcast should not have that appear on the home page under the heading
"Sunday Worship". Anything live that does not match is reported separately
as "something is live, we don't know what" and left for a person to label.

Nothing here raises into a web request. Every failure — no key, bad key,
quota gone, YouTube down, a reply in a shape we didn't expect — ends with
the feature quietly switched off and a reason in the log, because a church
website must not break because Google had a bad afternoon.
"""
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

log = logging.getLogger("sabc.live")

API = "https://www.googleapis.com/youtube/v3/"
HTTP_TIMEOUT = 8

# How long an answer is reused before asking YouTube again. Visitors never
# trigger a call — they read whatever the last check found — so a busy
# Sunday morning costs exactly the same quota as a quiet one.
DEFAULT_POLL_SECONDS = 180
MIN_POLL_SECONDS = 60

# The uploads-playlist ID for a channel never changes, so it is looked up
# once and kept for the life of the process.
_uploads_cache = {}
_lock = threading.Lock()
_state = {"checked": 0.0, "value": None}


def _get(url, timeout=HTTP_TIMEOUT):
    """One GET returning parsed JSON, or None. Never raises."""
    try:
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            pass
        # 403 is nearly always either quota exhausted or a key restricted to
        # the wrong API. Both are worth saying out loud, because from the
        # outside they look identical to "the church isn't streaming".
        log.warning("YouTube API %s: %s", e.code, body)
        return None
    except Exception as e:
        log.warning("YouTube API unreachable: %s", e)
        return None


def _api(endpoint, key, **params):
    params["key"] = key
    return _get(API + endpoint + "?" + urllib.parse.urlencode(params))


def uploads_playlist_id(cfg, fetch=_api):
    """The channel's 'all uploads' playlist, from an ID or an @handle."""
    key = (cfg.get("youtube_api_key") or "").strip()
    chan = (cfg.get("youtube_channel_id") or "").strip()
    handle = (cfg.get("youtube_channel_handle") or "").strip()
    if not key or not (chan or handle):
        return None

    cache_key = chan or handle
    if cache_key in _uploads_cache:
        return _uploads_cache[cache_key]

    params = {"part": "contentDetails"}
    if chan:
        params["id"] = chan
    else:
        # A handle may be given with or without the @; the API wants it with.
        params["forHandle"] = handle if handle.startswith("@") else "@" + handle

    data = fetch("channels", key, **params)
    items = (data or {}).get("items") or []
    if not items:
        log.warning("YouTube: no channel found for %r. If a handle was used "
                    "and this keeps happening, put the channel ID "
                    "(starts UC...) in youtube_channel_id instead.", cache_key)
        return None
    try:
        pid = items[0]["contentDetails"]["relatedPlaylists"]["uploads"]
    except (KeyError, IndexError, TypeError):
        log.warning("YouTube: channel reply had no uploads playlist.")
        return None
    _uploads_cache[cache_key] = pid
    return pid


# Titles that must never be put on the home page as the Sunday service,
# whatever the match list says. "Funeral service" contains the word
# "service", which is how a funeral ended up announced as Sunday Worship
# the first time this was written. A family finding that would be a real
# harm, and no amount of configuration should be able to switch the guard
# off — a church can add to this list, not replace it.
ALWAYS_EXCLUDE = ("funeral", "memorial", "celebration of life", "visitation",
                  "wedding", "interment", "graveside", "test", "testing",
                  "rehearsal", "sound check", "private")

DEFAULT_MATCH = ("sermon", "sunday worship", "sunday service",
                 "morning worship", "morning service")


def _excluded(title, extra=()):
    # Both sides lowercased: a church adding "AGM" to the list should not
    # have it silently never match because they typed it in capitals.
    t = (title or "").lower()
    words = tuple(ALWAYS_EXCLUDE) + tuple(str(w).lower() for w in extra if w)
    return any(w in t for w in words)


def _looks_like_service(title, needles, extra_exclude=()):
    """Does this title say "the Sunday service" clearly enough to publish?

    Deliberately strict. Missing a service means the home page shows its
    normal content for an hour; getting it wrong means a funeral appears
    under a "Sunday Worship" heading. Those are not symmetrical mistakes.
    """
    if _excluded(title, extra_exclude):
        return False
    t = (title or "").lower()
    return any(n and n.lower() in t for n in needles)


def check(cfg, fetch=_api, now=None):
    """Ask YouTube what is happening. Returns a plain dict, never raises.

    {
      "enabled":   is this feature configured at all,
      "live":      a service is streaming right now,
      "video_id":  the video to embed, when live,
      "title":     its title,
      "unknown":   something is live but the title doesn't match a service,
      "ended":     [ {video_id,title,published}, ... ] recently finished
                   broadcasts that look like services, for filing
      "error":     a short reason, when something went wrong
    }
    """
    now = now or time.time()
    key = (cfg.get("youtube_api_key") or "").strip()
    if not key:
        return {"enabled": False, "live": False}

    playlist = uploads_playlist_id(cfg, fetch=fetch)
    if not playlist:
        return {"enabled": True, "live": False,
                "error": "Could not find that YouTube channel."}

    # Recent uploads. A live broadcast appears here while it is running.
    data = fetch("playlistItems", key, part="contentDetails",
                 playlistId=playlist, maxResults=8)
    # None means the call itself failed — quota gone, key revoked, YouTube
    # down. An empty list means it worked and there is nothing there. They
    # must not be confused: the first should hold the last good answer, the
    # second should genuinely report nothing live.
    if data is None:
        return {"enabled": True, "live": False,
                "error": "Could not reach YouTube."}
    items = (data or {}).get("items") or []
    ids = []
    for it in items:
        vid = (it.get("contentDetails") or {}).get("videoId")
        if vid:
            ids.append(vid)
    if not ids:
        return {"enabled": True, "live": False}

    data = fetch("videos", key, part="snippet,liveStreamingDetails",
                 id=",".join(ids[:10]))
    if data is None:
        return {"enabled": True, "live": False,
                "error": "Could not reach YouTube."}
    vids = (data or {}).get("items") or []

    needles = cfg.get("live_title_match") or list(DEFAULT_MATCH)
    if isinstance(needles, str):
        needles = [needles]
    skip = cfg.get("live_title_exclude") or []
    if isinstance(skip, str):
        skip = [skip]

    out = {"enabled": True, "live": False, "unknown": None, "ended": []}
    for v in vids:
        snip = v.get("snippet") or {}
        live_details = v.get("liveStreamingDetails") or {}
        state = snip.get("liveBroadcastContent")     # "live" | "upcoming" | "none"
        title = snip.get("title") or ""
        vid = v.get("id")

        if state == "live":
            if _looks_like_service(title, needles, skip):
                out["live"] = True
                out["video_id"] = vid
                out["title"] = title
                out["started"] = live_details.get("actualStartTime")
            elif not out["unknown"]:
                # Live, but we won't put an unidentified broadcast on the
                # home page under a service heading.
                out["unknown"] = {"video_id": vid, "title": title}
        elif live_details.get("actualEndTime") and _looks_like_service(title, needles, skip):
            out["ended"].append({
                "video_id": vid,
                "title": title,
                "published": snip.get("publishedAt") or "",
                "ended": live_details.get("actualEndTime"),
            })

    return out


def cached_check(cfg, fetch=_api, now=None):
    """check(), but reused for a few minutes so visitors cost no quota."""
    now = now or time.time()
    try:
        poll = max(MIN_POLL_SECONDS,
                   int(cfg.get("live_poll_seconds") or DEFAULT_POLL_SECONDS))
    except (TypeError, ValueError):
        poll = DEFAULT_POLL_SECONDS
    with _lock:
        fresh = _state["value"] is not None and (now - _state["checked"]) < poll
        if fresh:
            return _state["value"]
    value = check(cfg, fetch=fetch, now=now)
    with _lock:
        # Keep the last good answer if this attempt failed outright, so one
        # blip does not blank a player that is mid-service.
        if value.get("error") and _state["value"] and not _state["value"].get("error"):
            value = dict(_state["value"], error=value["error"])
        _state["checked"] = now
        _state["value"] = value
    return value


def reset_cache():
    """For tests, and for a config reload."""
    with _lock:
        _state["checked"] = 0.0
        _state["value"] = None
    _uploads_cache.clear()


# --- Filing a finished broadcast ----------------------------------------

_DATE_IN_TITLE = re.compile(
    r"(January|February|March|April|May|June|July|August|September|October|"
    r"November|December)\s+(\d{1,2}),?\s+(\d{4})", re.I)
_MONTHS = {m.lower(): i for i, m in enumerate(
    ["January", "February", "March", "April", "May", "June", "July", "August",
     "September", "October", "November", "December"], start=1)}


def sermon_date(title, published=""):
    """The date to file a recording under.

    Prefers a date written in the title, because that is the date the
    service happened. Falls back to when YouTube says it was published,
    which for a Sunday evening upload is usually the same day but can slip
    past midnight.
    """
    m = _DATE_IN_TITLE.search(title or "")
    if m:
        month = _MONTHS.get(m.group(1).lower())
        if month:
            try:
                return f"{int(m.group(3)):04d}-{month:02d}-{int(m.group(2)):02d}"
            except ValueError:
                pass
    return (published or "")[:10]


def new_archive_entries(ended, existing, make_id):
    """Entries to add, skipping anything already filed.

    Matched on the video ID rather than the title, so a recording that was
    added by hand first is never duplicated, and a title edited on YouTube
    afterwards does not create a second copy.
    """
    have = {str(s.get("youtube_id") or "") for s in existing}
    out = []
    for e in ended:
        vid = e.get("video_id")
        if not vid or vid in have:
            continue
        out.append({
            "id": make_id(),
            "date": sermon_date(e.get("title", ""), e.get("published", "")),
            "title": (e.get("title") or "Sunday Service").strip(),
            "speaker": "",
            "passage": "",
            "youtube_id": vid,
            "auto": True,     # so the Change Log can say where it came from
        })
        have.add(vid)
    return out
