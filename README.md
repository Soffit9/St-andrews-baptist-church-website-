# St. Andrews Baptist Church — Website

**Live at [standrewsbaptistchurch.com](https://standrewsbaptistchurch.com)** · self-hosted on a Raspberry Pi 4 in the church at 115 King Street, St. Andrews, New Brunswick.

A static site with a small content-management backend, built so that a
congregation with no technical staff can run their own website on hardware
they own, for about ten dollars a year.

### What's interesting about it

- **No inline JavaScript anywhere.** A strict Content-Security-Policy
  (`script-src 'self'`) rules out a whole class of attack. It also broke
  fourteen dashboard buttons the first time it went live, which is why there
  is now a test that clicks every one of them.
- **Access levels enforced on the server, not in the browser.** Greyed-out
  fields are a courtesy; the real check is in Flask. That is what later made
  it safe to let an AI assistant act as the signed-in person.
- **An AI assistant that proposes and never applies.** It describes a change,
  shows a before-and-after, and waits for a human. It has no powers of its
  own and inherits whatever the signed-in person is allowed to do.
- **Tests that have been proved able to fail.** Each one was checked by
  deliberately breaking the thing it guards. A test that has never failed
  isn't a test.
- **Backups with a restore that has actually been run**, because a backup
  nobody has restored is a guess.

### Reading this file

Sections 1 to 10 are the handover manual — read them before changing
anything. The change history is at the bottom; it is a log, not instructions,
and the migration steps in older entries have already happened.

---

## 1. What this is and why

A small church needed a website they could **edit themselves**, without paying monthly for Wix or Squarespace and without depending on one technical person forever. So: a static site with a small admin panel, running on hardware the church owns.

The guiding constraints, in priority order:

1. **Non-technical people must be able to run it.** Every piece of content is editable through a browser by someone who has never seen a terminal.
2. **The church owns everything.** Domain, hosting, accounts. No vendor can hold it hostage, and no individual volunteer becomes a single point of failure. (This is a lesson learned the hard way — see §8.)
3. **Free or near-free to run.** Current total cost: ~$10.46/year for the domain. Nothing else.
4. **It has to survive neglect.** Power cuts, reboots, months without anyone touching it.

---

## 2. How it fits together

```
Visitor → Cloudflare (DNS + HTTPS) → Cloudflare Tunnel → Raspberry Pi
                                                            ├── Caddy  (serves files, port 80)
                                                            └── Flask  (the /api/* backend, port 5000)
```

- **Cloudflare Tunnel** means no port forwarding and nothing exposed on the church's network. The Pi makes an outbound connection; nothing reaches in.
- **Caddy** serves the HTML/CSS/JS and proxies `/api/*` to Flask.
- **Flask** handles login, content storage, prayer requests, and visitor counts.

Three systemd services, all auto-start on boot: `caddy`, `sabc-backend`, `cloudflared`.

---

## 3. Every file, and what it does

### Public pages (site root)
| File | Purpose |
|---|---|
| `index.html` | Homepage: hero with rotating photos, daily Bible verse, pastor's welcome, "who to contact" buttons, upcoming events, latest sermon |
| `about.html` | Pastor bio, church history, beliefs, partner ministries |
| `sermons.html` | Latest sermon video + archive grouped by year |
| `events.html` | Upcoming events, grouped by month |
| `ministries.html` | Ministry/group pages. `?p=slug` shows one; no parameter shows the index |
| `newsletter.html` | Newsletter issues in a newspaper layout |
| `prayer.html` | Public prayer request form |
| `whoswho.html` | Searchable, filterable, collapsible people directory |
| `contact.html` | Address, phone, service times, embedded map |
| `giving.html` | E-transfer and tax receipt info |
| `gallery.html` | Photo downloads — **login required**, not in the public nav |
| `404.html` | Custom not-found page (uses absolute paths — it renders at any URL depth) |
| `robots.txt` | Blocks `/admin/` and `/gallery.html` from search engines |
| `sitemap.xml` | Submitted to Google Search Console |

### Admin pages (`/admin/`, all login-gated)
`login.html` · `dashboard.html` (tiles + visitor stats) · `edit.html` (generic page editor driven by `CMS_SCHEMA`) · `whoswho.html` · `events.html` · `calendar.html` (volunteer roles per day) · `sermon-archive.html` · `videos.html` (stashed video links) · `gallery.html` · `hero-photos.html` · `newsletter.html` · `ministries.html` · `prayer-requests.html` · `admins.html` · `log.html` (change log) · `settings.html` (password + authenticator)

### Shared assets (`/assets/`) — **edit these, not the HTML**
| File | Contains |
|---|---|
| `content.js` | `esc()` HTML escaping · `CMS_SCHEMA` (defines every editable field) · server-store load/save · `cmsApplyToPage()` · `videoEmbedHtml()` · `compressImage()` · dark mode |
| `app.js` | Public page behaviour: nav, prayer form, Bible verse, visit beacon |
| `admin.js` | Login flow, edit page + live preview, dashboard, access-level gating |
| `features.js` | The big one: Who's Who, events, calendar, sermon archive, gallery, newsletter, ministries, prayer inbox, settings, videos |
| `style.css` | All styling, including dark mode |

**Pages load these as shared files.** Editing `assets/features.js` updates the whole site at once. (They used to be inlined into every page — 3.35 MB of HTML. Now 48 KB total.)

### Backend (`/backend/`)
| File | Purpose |
|---|---|
| `app.py` | The Flask application — everything server-side |
| `setup_admin.py` | **Run on the Pi** to set the shared password and email credentials |
| `admins.json` | Admin roster. Tracked in git (seed data); gains `totp_secret` fields at runtime |
| `requirements.txt` | flask, gunicorn, pyotp, qrcode, **Pillow** (Pillow is easy to miss — qrcode silently needs it) |
| `Caddyfile.example` | Copy to `/etc/caddy/Caddyfile` |
| `sabc-backend.service.example` | Copy to `/etc/systemd/system/` |

**Never committed** (see `.gitignore`): `config.json` (password hash + Gmail credentials), `prayer_requests.json`, `visits.json`, `data/`.

---

## 4. How content storage works

All editable content lives in `backend/data/<key>.json`, written by the server, readable through `/api/store/<key>`.

`sabc_content` (all page text/photos) · `sabc_whoswho` · `sabc_events` · `sabc_schedule` + `sabc_schedule_roles` + `sabc_roster` (volunteer calendar) · `sabc_sermon_archive` · `sabc_gallery` · `sabc_hero_photos` · `sabc_videos` · `sabc_ministries` · `sabc_newsletters` · `sabc_audit_log`

**Keys are whitelisted in `app.py`.** Adding a new content type means adding the key in *two* places: `ALLOWED_STORE_KEYS` (backend) and `STORE_KEYS` (content.js). Miss either and saves fail silently.

**How the frontend uses it:** everything is fetched once on page load into `window.__serverStore`, then `loadJSON()` / `saveJSON()` read and write that cache synchronously while saving to the server in the background. This exists so the large body of existing code didn't need rewriting to be async.

**Critical gotcha:** `saveJSON()` returns a promise. If the code navigates away immediately after saving, **you must `await` it** — otherwise the browser cancels the request mid-flight and the save silently vanishes. This caused a long-running "nothing saves" bug.

---

## 5. Security — what's been done and why

This site takes submissions from the public and stores private prayer requests, so this section matters.

- **Passwords** are hashed server-side. Nothing resembling a password exists in any browser-readable file.
- **Two-step login:** shared password, then either an emailed code or a **per-person** authenticator app. Each person's authenticator secret is their own — setting one up never affects anyone else.
- **One account is permanently Full Admin**, set as `permanent_admin_email` in `backend/config.json`, which is gitignored and never leaves the Pi. Deliberate lockout protection; it can't be removed through the UI. If the setting is missing, the first Full Admin already in the roster is used, so a half-finished setup can't lock everyone out.
- **Access levels:** Full Admin (everything) · Can Edit (no Admin Users, no Prayer Requests) · View Only (Church Calendar + Gallery). **Enforced server-side**, not just hidden buttons.
- **Brute-force protection:** 8 failed attempts → 15-minute lockout, keyed on the real client IP from `CF-Connecting-IP` (using `remote_addr` alone would lock out the entire church, since everything arrives from the tunnel). **That header is only believed when the request actually came from the local proxy.** It is just something the sender typed, so before this, anyone able to reach the Pi without going through Cloudflare — on the church wifi, say — could send a different address on every request and land in a fresh bucket each time. Fifteen of fifteen wrong passwords got through in testing. `tests/attack_lockout.py` guards it.
- **Idle sessions end after two hours**, and "Keep me signed in" is off by default — this gets used on a shared church computer.
- **Login codes are never returned to the browser.** If email fails, the code goes to the server log where only someone with Pi access can read it.
- **XSS:** every piece of user-entered text passes through `esc()` before display. The prayer form takes input from anyone on the internet and admins view it logged-in — unescaped, that was a privilege-escalation path.
- **`/backend/*` is blocked in Caddy**, and sensitive files are written `0600`. Without this, `config.json` and prayer requests were publicly downloadable.
- **Session cookies:** HttpOnly, SameSite=Lax, Secure, 14-day expiry.
- **Uploads capped at 25 MB.** Prayer form has a honeypot spam trap.

**If you add a feature that displays user input, use `esc()`.** That is the single easiest way to reintroduce a real vulnerability here.

---

## 6. Running it

### Routine update
```bash
cd ~/st-andrews-baptist-church-website-
git pull
sudo systemctl restart caddy
sudo systemctl restart sabc-backend
```
If `requirements.txt` changed:
```bash
source backend/venv/bin/activate && pip install -r backend/requirements.txt
```

**If `backend/Caddyfile.example` changed, `git pull` does not apply it.** The
live config is `/etc/caddy/Caddyfile`; the file in the repo is only a copy to
install from. Restarting Caddy without copying it first re-reads the *old*
config and nothing changes. So:
```bash
sudo cp backend/Caddyfile.example /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile   # before restarting, not after
sudo systemctl restart caddy
```
To see whether it changed in a pull: `git log -1 --stat | grep Caddyfile`.

### Updating to 2026-11-27a — two extra steps, in this order
This release moves every photo out of the content files and into real files
on disk. Both steps below are needed; doing only the first leaves the site
with no photos.

```bash
cd ~/st-andrews-baptist-church-website-
git pull
source backend/venv/bin/activate && pip install -r backend/requirements.txt

# 1. Caddy has to learn where photos live now, or every one of them 404s.
sudo cp backend/Caddyfile.example /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl restart caddy
sudo systemctl restart sabc-backend

# 2. Move the existing photos. Have a look first — this changes nothing:
python3 backend/migrate-photos.py --dry-run
# Then do it:
python3 backend/migrate-photos.py
sudo systemctl restart sabc-backend
```

The migration copies `backend/data/` aside before it touches anything, counts
the photos going in and coming out, and refuses to write if those two numbers
disagree. If it reports a problem, nothing was changed and the copy it took is
named in its output. Running it twice is safe and does nothing the second time.

Afterwards, open the gallery, Who's Who and the home page and check the photos
are there. `curl -I http://localhost/uploads/<any filename from backend/uploads/>`
should give a 200; a 404 means step 1 was missed.

**Uploading to GitHub:** choose **"Commit directly to the main branch."** Creating a pull request instead means `git pull` fetches nothing.

### Turning backups on WITHOUT deploying the site

The three backup scripts depend on nothing else — no `app.py`, no version,
no Python beyond a one-line JSON check. So backups can be running tonight
while the site itself stays on whatever is currently live. That matters,
because the content worth protecting is the content that is already there.

Do NOT `git pull` for this: the static pages are served straight out of the
repo folder, so a pull puts the new design live immediately. Copy just these
five files instead, from the unzipped release on your own machine:

```bash
scp backend/backup.sh backend/restore.sh backend/install-backup.sh \
    backend/sabc-backup.service.example backend/sabc-backup.timer.example \
    church@<pi-address>:/home/church/st-andrews-baptist-church-website-/backend/
```

Then on the Pi:

```bash
cd /home/church/st-andrews-baptist-church-website-
chmod +x backend/backup.sh backend/restore.sh backend/install-backup.sh
sudo backend/install-backup.sh
```

Nothing a visitor sees changes. When the site is eventually updated, a
`git pull` will bring these same files and overwrite the copies with
identical content.

### Testing it on your own computer (not the Pi)

`staging.sh` is for the Pi — it looks for the live site to copy content from
and refuses without it. On a laptop or desktop, use this instead:

```bash
bash backend/localtest.sh
```

First run makes a virtualenv, installs Flask and Pillow, and asks you to pick
a password (any password — it is not the church's and has nothing to do with
the live site; press Enter to skip the Gmail part and login codes will print
on screen). After that it starts in a few seconds. Then:

To look at it on your phone, the simplest way needs no Cloudflare, no
account and nothing on the internet — your phone and the computer are on the
same wifi, so let the phone reach the computer directly:

```bash
bash backend/localtest.sh --phone
```

It prints the address to type into the phone, e.g. `http://192.168.1.42:8080`.
Everything works that way: admin, login, photo uploads, real content. While it
runs, anyone else on your wifi can open it too; `--stop` closes it.

If you need a link that works away from the house — to send to somebody, or
from mobile data — then a tunnel:

```bash
cloudflared tunnel --url http://localhost:8080      # in a second terminal
```

That gives a `https://....trycloudflare.com` link: a random address nobody
can guess, which stops working when you close the terminal. It sometimes
fails with a `429`; that is Cloudflare's shared pool being busy, not
anything at your end, and retrying in a few minutes usually works.

```bash
bash backend/localtest.sh --stop        # stop it
bash backend/localtest.sh --reset       # throw the test content away
SABC_PORT=8090 bash backend/localtest.sh   # if 8080 is taken
```

What it does that matters:

- **Serves the real Content-Security-Policy**, read out of
  `Caddyfile.example` rather than invented. A page that only works under a
  friendlier policy is a page that breaks when it reaches the Pi.
- **Marks every page do-not-index**, by header and by meta tag, and stamps a
  TEST COPY badge in the corner. This is not cosmetic: a tunnel link is a
  public URL carrying the church's own words, and Google will index it and
  then treat the real site and the test copy as duplicates of each other. The
  church is already losing search results to an old duplicate on
  `standrewsbaptistchurch.ca`; a third would make it worse.
- **Adds the badge to the response, not to the files.** `staging.sh` edits the
  HTML on disk, which is safe there because it runs on a throwaway clone. On
  your own machine the folder is probably the one you would zip up or push
  from, and a TEST COPY badge committed by accident would reach the real
  site. Nothing on disk is touched.
- Turns `cookie_secure` off in that `config.json`, because the tunnel is
  https but talks to the server over plain local http — leave it on and you
  can never stay logged in.

API keys go in `backend/config.json` **on that machine**. It is gitignored, so
it cannot be committed by accident. Nothing in this script can reach the
church's Pi; they are different computers.

### First-time setup on a fresh Pi
```bash
python3 -m venv backend/venv
source backend/venv/bin/activate
pip install -r backend/requirements.txt
python3 backend/setup_admin.py          # sets password + email
sudo cp backend/sabc-backend.service.example /etc/systemd/system/sabc-backend.service
sudo cp backend/Caddyfile.example /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl enable --now sabc-backend caddy
chmod o+rx /home/church && chmod -R o+rX ~/st-andrews-baptist-church-website-
```
Caddy runs as its own user — without those `chmod`s it returns 403 on everything.

### Health check
```bash
systemctl status caddy sabc-backend cloudflared
curl -I http://localhost/                      # 200
curl -I http://localhost/backend/config.json   # 404 — security working
curl http://localhost/api/auth/session         # {"loggedIn":false}

# Photos are served from backend/uploads/ by Caddy, not from the project root.
# A 404 here means /etc/caddy/Caddyfile is older than the repo's copy.
curl -I "http://localhost/uploads/$(ls backend/uploads | head -1)"   # 200
```

---

## 7. Known quirks and hard-won lessons

- **IPv6 on the church network is advertised but doesn't route.** IPv6 is disabled on the Pi in `/etc/sysctl.d/99-disable-ipv6.conf`. Without it, the Pi can't reach Cloudflare at all. If the site dies after a network change, check this first.
- **Facebook video embeds are unreliable** regardless of our code — Facebook often blocks embedding. Every Facebook video therefore also gets a "Watch on Facebook" button. YouTube embeds work normally.
- **Photos are stored as base64 data URLs** inside the JSON, not as image files. Fine at current scale; would need rethinking at hundreds of photos.
- **No file locking.** Two admins saving the same page in the same second could overwrite each other. Unlikely with a small team, but real.
- **`object-fit: cover` only crops one axis** — whichever direction the photo overflows. That's why Who's Who photos have *both* horizontal and vertical focus sliders; a vertical-only slider does nothing for a wide photo.
- **Load tested:** 50 concurrent users, 0 failures, ~2,300 req/s for static pages.

---

---

## 8. Accounts

**Not in this repository.** Which accounts own the domain, the DNS, the
tunnel and the search console is written in `ACCOUNTS.local.md`, which lives
on the Pi and is gitignored.

That is deliberate. Naming the account that controls a domain, in a public
repository, is a shopping list for anyone who wants to take that domain. The
church has already lost one domain this way — see §1 — and once is enough.

If `ACCOUNTS.local.md` is missing from a fresh clone, that is expected. Ask
whoever runs the site, or look on the Pi at
`~/st-andrews-baptist-church-website-/ACCOUNTS.local.md`.

**One thing from it belongs here, because it is a dated risk and forgetting
it loses the domain:** the domain auto-renews each September. Check every
August that the card on file is still valid. A lapsed church domain gets
taken by a squatter and does not come back.

---

## 9. Outstanding work

**Needs someone else to act**
- **`standrewsbaptistchurch.ca` still exists and outranks this site.** It is
  an old church website on a domain registered to an unreachable volunteer.
  Google splits its attention between the two and the older one wins. A
  redirect probably isn't available, so the path is to out-rank it.
- **Google Business Profile** appears to be claimed by an unknown account
  (masked as `j...@gmail.com`). It is the most prominent thing in search
  results and nobody at the church controls it. Ask members first; otherwise
  Google's Request Access flow can transfer it after about a week.
- **A link from the Facebook page to this site.** Facebook has years of
  authority and is what Google currently trusts. Probably the
  highest-value SEO action available.
- Deacon profiles and photos for Who's Who — but see the note on consent
  below before copying the bulletin.
- Hero photos of the building and sanctuary.
- Young Adults content: description, photos from past Friday meetings.

**A consent question, not a technical one.** The Sunday bulletin lists
personal mobile numbers and email addresses for about a dozen volunteers. A
printed bulletin goes to the congregation; a website goes to the entire
internet, including address harvesters. Role addresses
(`worship@`, `deacons@`) are the answer, and whether any individual wants to
be reachable directly should be asked of them, not assumed.

**Worth building**
- Automatic live-stream detection: a Sunday broadcast appears on the home
  page by itself and files into the archive when it ends. *Blocked on three
  things from Dante: the YouTube channel URL, a YouTube Data API key, and
  confirmation of the video title format — the last of these is settled
  (`Rev. Ladd Dunfield sermon for <date>`).*
- **Event file attachments** still store the file inline, the way photos used
  to. They were left out of the photo change on purpose: an attachment can be
  any file type, and accepting arbitrary uploads is a different security
  question from accepting photos — it needs its own decision about which
  types are allowed and how they are served.
- Tuesday Bible study detection — phase two of live-stream detection. The
  rule is "it's a Tuesday and it isn't a sermon", with a tray for anything
  unrecognised so nothing is silently misfiled.
- A repeatable page type the assistant can create instances of — fixed
  layout, unlimited pages. See the note below on why not a free-form builder.
- Church email addresses via Cloudflare Email Routing (free, receive-only).
- Automatic security updates on the Pi.
- Branded HTML login email (currently plain text).
- A self-hosted display typeface. The current stack is system fonts.

**Deliberately not built**
- **A free-form page builder.** A repeatable page *type* instead: fixed
  layout, unlimited instances. Letting anything generate arbitrary markup
  puts code on the public site, and arbitrary layout produces broken,
  off-brand pages that someone then has to fix for free.
- **Signing in through the AI chat box.** It was asked for. A password typed
  there leaves the Pi for a third party, bypasses the second factor and the
  lockout, and trains people to type passwords into any box that asks.

---

## 10. If you're an AI assistant picking this up

- **Run `python3 tests/check_no_secrets.py` before anything is committed.**
  The repository is public. Git history is permanent.
- **No inline JavaScript. Ever.** The Content-Security-Policy blocks it,
  including `onclick`. Wire everything with `addEventListener`.
- **Edit `assets/*.js` and `assets/*.css` directly.** Pages reference them as
  shared files. Don't inline.
- **`esc()` on all user input that gets displayed.** Non-negotiable.
- **`await` saves before navigating away.**
- **New content type = add the key in both `ALLOWED_STORE_KEYS` and
  `STORE_KEYS`.**
- **The live admin roster is `backend/admins.local.json`**, which is
  gitignored. `backend/admins.json` is only a seed for a fresh install.
  Don't write to it.
- **Prove a test can fail before trusting it.** Break the thing it guards,
  watch it go red, put it back.
- **Test against a real running backend** before claiming something works.
- The user runs all Pi-side commands himself. Give exact commands, and say
  whether a backend restart is needed.
- Never ask him to paste a password or an API key into a chat. They go on
  the Pi, into `config.json`, which is gitignored.

---

# Change history

Newest first. These are a record of what changed and why. **The migration
steps in older entries have already been carried out** — they are here for
context, not to follow.


## Build 2026-11-27a — photos become real files

**The gallery page was 27MB.** Every photo on the site was stored as text
inside the content JSON — a base64 data URI pasted straight into
`sabc_gallery.json` and friends. That meant loading the gallery downloaded
every photo at full size whether you scrolled to it or not, each one about a
third bigger than the original file because base64 is a text encoding of
binary, and all of it on one request that the browser could not cache in
pieces or re-use between pages. It also meant the content files were too
large to open by hand when something needed checking.

Photos now go to `backend/uploads/` as actual JPG/PNG files, and the content
stores a path like `/uploads/4f3a…b1.jpg` instead. What that gets you:

- **The filename is a hash of the file's contents.** The same photo uploaded
  twice is stored once. Nothing can collide, nothing can be guessed from the
  original filename, and because the name changes whenever the contents do,
  photos can be cached in the browser forever — so a returning visitor
  downloads none of them again.
- **Caddy serves them off the disk**, not through Python. The backend is one
  gunicorn worker with four threads; a gallery page is dozens of image
  requests arriving together, which is a web server's job.
- **Metadata is stripped by construction.** Every upload is re-encoded
  through Pillow, which writes only pixels — so the camera serial, and more
  to the point the GPS coordinates that phones put in photos, are gone. These
  are pictures of people at a named address.
- Anything over 2000px on its long edge is scaled down, and anything claiming
  an enormous canvas is rejected rather than drawn.

### Two steps on the Pi, in order

Section 6 has the commands. The short version: **copy the Caddyfile** (a
`git pull` does not apply it — `/etc/caddy/Caddyfile` is the live one), then
run `python3 backend/migrate-photos.py`. Skip the first and every photo on
the site returns 404, which looks exactly like the photos were lost.

The migration copies `backend/data/` aside before touching anything, counts
the photos going in and coming out, and refuses to write if the counts
disagree. A photo it cannot decode is left exactly as it was and reported,
not dropped. Running it twice does nothing the second time.

### Also in this build

- `backup.sh` and `restore.sh` now include `backend/uploads/`. They had to be
  taught: photos used to be *inside* `data/`, so they were covered for free.
  Missing it would have meant a restore that brought back a site with every
  picture gone — and nobody would have found out until the day it mattered.
- `staging.sh` copies the photos too, so staging looks like the real site.
- `tests/test_caddy.sh` is new. It builds a fake copy of the Pi's folder
  layout, runs the real Caddy config against it, and checks that photos are
  served, that `backend/config.json` and the prayer requests are not, and
  that a request cannot climb out of `uploads/`. The whole reason it exists
  is that the missing photo route was a one-block omission in a config file
  that no Python test could have seen.
- `check_no_secrets.py` separates "this is new" from "this is known and
  staying for now, here is what has to happen first, and here is the date
  after which it starts nagging". It was reporting Dante's own address in
  `admins.json` as a reason not to upload, when the correct action is to
  upload anyway — that address is the seed Full Admin and removing it before
  the Pi has run the roster migration once is a lockout. A check that cries
  wolf is a check you learn to ignore.
- Photo writes are atomic: written under a temporary name and renamed into
  place. Because the code skips writing when the hash-named file already
  exists, a write interrupted half-way — power cut, restart mid-upload —
  would otherwise have left a truncated file that was never rewritten.
- **Undoing a photo change works now.** It never did before, and the reason
  was the storage: a photo's old value was base64, far too large to keep a
  copy of in the change log, so it was thrown away and the only way back was
  to find the original and upload it again. A path is 45 characters, and the
  file it names can never be overwritten by a different photo — the name is
  the contents — so the old path is kept and Undo restores it like any other
  edit. Photos uploaded before this build are the exception: their old values
  were already discarded and cannot be recovered.
- The change log says "(a photo)" rather than printing a 32-character hash.
- **The migration preserves each content file's owner and permissions.** It
  replaces files by renaming new ones over them, and a rename hands the file
  to whoever ran the script — so running it as yourself, or under `sudo`,
  would have left every content file owned by you while the website runs as
  `church`. The site would have kept serving and silently stopped being able
  to save, and the first sign of it would have been a volunteer saying their
  edit didn't stick. The `600` mode would have relaxed to `644` at the same
  time. It now copies both across, and refuses to start at all if it is
  running as a user who cannot do that, printing the `sudo -u` command that
  works.
- `tests/run-all.sh` runs all 15 suites with one command and starts the four
  test servers they need on their four different ports. It exits non-zero if
  anything failed, so it works as a gate before uploading. The friction of
  starting those by hand is the sort that ends in the tests not being run.
- `tests/package.sh` builds the upload zip. It runs the secrets check first
  and refuses if it fails, then — and this is the part worth having — unzips
  the finished file and checks that none of `config.json`,
  `credentials.json`, `admins.local.json`, the prayer requests, the live
  content or the photos actually ended up inside it. Trusting the exclude
  patterns is not the same as checking them, and a typo in one is silent.
- The test servers worked out their own location instead of a hardcoded
  `/home/claude/site`. That path meant the browser tests served the original
  copy of the site even when run from a clone — so a change made in the clone
  was invisible and the tests passed when they should have failed. Found by
  deliberately breaking the upload code and watching the tests stay green.

Event file attachments (`features.js`) still use the old inline approach.
That is deliberate: they can be any file type, not just images, and
accepting arbitrary uploads is a different security question than accepting
photos. It is on the outstanding list.


## Build 2026-11-24b

This build changes how logins work and **moves everyone's password and
authenticator secret out of `backend/admins.json`**. That file is tracked in
git, so anything stored in it was one `git pull` away from being wiped. They
now live in `backend/credentials.json`, which is gitignored.

The move happens automatically the first time the backend starts. But the
pull itself can overwrite `admins.json` *before* the backend gets a chance to
read the old secrets out of it — so take a copy first:

```bash
cd ~/st-andrews-baptist-church-website-

# 1. Safety copy of the current roster (this holds everyone's 2FA secrets)
cp backend/admins.json ~/admins-backup.json

# 2. Park any local edits so the pull can't fail halfway
git stash

# 3. Get the new code
git pull

# 4. Put the real roster back if the pull reset it
cp ~/admins-backup.json backend/admins.json

# 5. Restart — this is when the secrets get moved to safety
sudo systemctl restart sabc-backend
sudo systemctl restart caddy

# 6. Confirm it worked
ls -l backend/credentials.json          # should exist, -rw-------
grep -c totp_secret backend/admins.json # should print 0
curl -s localhost/api/version           # should say 2026-11-24b
```

If step 6 looks right, everyone's authenticator apps still work and nothing
was lost. Keep `~/admins-backup.json` for a week, then delete it.

### What changed about logging in

- **Everyone can set their own password** — Settings → Your Own Password.
  Until someone does, the shared church password still works *for them*, so
  the switch happens person by person and nobody gets locked out mid-way.
- **Once you set your own, the shared password stops working for you.**
- **Forgot yours?** A Full Admin hits *Reset their password* on the Admin
  Users page. That drops you back to the shared password so you can get in
  and pick a new one. Nobody can read anyone's password, ever.
- **Unknown emails are now refused.** Previously, any email address not on
  the admin list was let in *as Full Admin* if you knew the shared password.
  You must now actually be on the Admin Users list.
  (one account is always on it, so the church can never
  be locked out of its own site.)
- **The login code is never shown on screen any more.** When email sending
  failed, the old build printed the 6-digit code straight onto the login
  page, which quietly made the second step meaningless. If email can't send,
  the code goes to the Pi's log instead:
  `sudo journalctl -u sabc-backend | grep "Login code"`
- **A bad password no longer locks out the whole church.** Failures are
  counted per person now, not per internet connection.
- Minimum password length is 8 characters.

### 2026-11-24b — the visual pass

Worked from a reference Dante sent (a Church Co site). What that design is
actually doing, and what was taken from it:

- a large display serif, set big and unbolded, as the main voice
- a quiet humanist sans for everything else
- photography carried full width with a dark scrim over it
- pill buttons, outlined rather than filled
- warm bronze and stone instead of navy and white
- a lot more space between things

**Colours were contrast-checked, not eyeballed.** Every text colour clears
WCAG AA against its background. The gold is the one that does NOT (2.6:1 on
a light page), so it is used only for borders, rules and accents — never for
text. In dark mode the accent becomes gold and the filled button flips to
dark text, because white on gold is 2.1:1 and unreadable.

**The desktop navigation came back.** It had been collapsed to a hamburger
at every width because eleven links needed 1120px and only 837px was free.
Rather than hide navigation on a big monitor, three links — Our History,
Ministries, Newsletter — step off the bar above 1000px. They are still in
the phone menu, on the homepage cards, and now in the footer. Contact gets
the accent outline, like the reference.

**The footer is now four columns** listing every page, so nothing is only
reachable from a menu. On the 404 page those links are absolute, because a
404 can be served at any URL depth and relative links would break there.

**127 hardcoded cool-toned hex values** were swapped for warm ones. They
were written as literals rather than variables, so the palette change left
them behind — the welcome panel, photo placeholders, input borders, badges.

Checked afterwards in a browser: all 14 public pages, light and dark, plus
390px phone width. Readable throughout, nothing left invisible, nothing
overflowing sideways. `tests/design_check.py` runs that check.

### Fonts — the one upgrade left

The design calls for a proper display serif. The build environment could not
reach a font service, so this uses a stack of fonts already on most
machines: Iowan Old Style, then Palatino, then Georgia. It looks good, but
it is not the same as the reference's typeface.

To go further, download a display serif (Fraunces, Playfair Display and
Cormorant all suit a church site) as `.woff2`, drop the files in
`assets/fonts/`, and add an `@font-face` block. Self-hosting rather than
linking to Google Fonts is deliberate: no third party sees who visits the
site, nothing breaks if that service is slow, and the Content Security
Policy does not have to be widened.

### 2026-11-24a — BACKUPS, and fade-in on scroll

**Backups finally exist.** Everything the church would actually lose if the
SD card died — all site content, photos, prayer requests, visitor counts,
the admin roster and the login secrets — is copied nightly to a USB stick.
None of it is in git; git only has the code.

Set it up once (see "Turning backups on" below). After that it runs at
2:20am and survives the Pi being off at the time.

Three things it does that a plain `cp` would not:

- **Checks its own work.** Every copied file is confirmed to exist, to be
  non-empty, and to be valid JSON. A backup nobody verifies is a guess.
- **Refuses to lie about success.** If a file is damaged it says so and
  skips the cleanup step, so a bad night can never delete a good backup.
- **Warns if the USB is not really mounted.** A stick that silently
  unmounted leaves a writable-looking folder behind, and backups then go
  quietly onto the SD card — the exact thing they are meant to survive.

The copies are locked to owner-only, because they hold prayer requests
people shared in confidence and the scrambled admin passwords. A note on
the stick explains what it is and how to restore, for whoever finds it.

**`restore.sh` is the other half.** It lists the backups, asks which one,
makes a copy of the current state first in case you picked the wrong one,
stops the site, restores, fixes ownership, and starts it again. Tested by
wrecking a site and bringing it back.

**Do a practice restore once**, while nothing is wrong. A backup you have
never restored is a guess.

**Fade-in on scroll.** Sections rise and fade as you scroll. Three rules it
follows: content stays readable if the script never runs (the hiding is done
by CSS that only applies once the script has added a class); nothing above
the fold is hidden, since fading in what someone is already looking at reads
as a glitch; and anyone whose device asks for reduced motion gets none of
it. Verified all three in a browser, including with JavaScript turned off.

### Turning backups on

```bash
cd ~/st-andrews-baptist-church-website-

# 1. Find the USB stick
lsblk
ls /media/church/

# 2. Make the scripts runnable
chmod +x backend/backup.sh backend/restore.sh

# 3. Run one by hand and read what it says
sudo ./backend/backup.sh

# 4. If that looked right, make it nightly
sudo cp backend/sabc-backup.service.example /etc/systemd/system/sabc-backup.service
sudo cp backend/sabc-backup.timer.example /etc/systemd/system/sabc-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now sabc-backup.timer

# 5. Confirm it's scheduled
systemctl list-timers sabc-backup
```

If step 3 warns that the backup is on the same drive as the system, the USB
is not mounted where the script looked. Find the real path with `lsblk` and
put it in `BACKUP_ROOT` at the top of `backup.sh`.

Check on it any time with:

```bash
sudo journalctl -u sabc-backup -n 30 --no-pager
```

### 2026-10-23a — line breaks, shared-computer logins, homepage links

**Line breaks in admin text now survive.** Typing a list one-per-line came
out as one run-on sentence. `textContent` keeps the newline characters, but
HTML collapses them into spaces when drawing the page. Multi-line fields are
now marked `data-multiline` and CSS `white-space: pre-line` honours the
breaks. Done in CSS rather than by inserting `<br>` tags, so no HTML is
assembled from stored text and there's no new injection surface. Which
fields count as multi-line is read from `CMS_SCHEMA`, so it can't drift.

**Logins on a shared computer.** Closing a tab never ended a session — that
is how every website works, and it is not a vulnerability — but on the
church's shared computer it meant the next person could inherit a logged-in
admin session. Two changes:

- **A two-hour idle timeout.** A session untouched for two hours is ended
  server-side, with a clear message. Active editing keeps it alive.
- **"Keep me signed in on this device", unticked by default.** Unticked
  gives a session cookie, which the browser discards when it fully closes.
  Ticked keeps the old 14-day behaviour.

The checkbox helps but is not absolute — "continue where you left off"
settings can preserve session cookies across a restart. **The idle timeout
is the reliable protection**, which is why both exist. Logging out properly
is still the surest thing.

**Homepage "Find what you're looking for"** — six link cards to Prayer,
Newsletter, Gallery, Giving, Ministries and Our History, so visitors don't
have to work out the navigation menu.

### Dark mode fixes in 2026-10-22g

Six elements stayed bright when the rest of the page went dark. Same root
cause in different clothing — a light background set somewhere the dark-mode
rules couldn't reach:

- **The "set your own password" panel on Settings** used an inline `style`
  attribute. Inline styles beat every stylesheet rule, including dark mode,
  so it stayed white on a dark page. Now a class (`.role-panel.needs-doing`)
  that dark mode can override.
- **Bare `<button>` elements** — the verse "Previous day" arrows and the
  calendar month arrows — had no background set, so they fell back to the
  browser's default white.
- **Event date badges** were a pale blue tile: fine on white, a beacon on
  dark.

`tests/dark_check.py` now switches every page to dark mode and reports any
element with a light background against a dark page, naming the selector to
fix. Run it after any styling change.

**Rule of thumb: never set a colour in an inline `style` attribute.** It
cannot be overridden by dark mode. Put it in `style.css` with a
`[data-theme="dark"]` counterpart.

### Small fixes in 2026-10-22f

- Visitor stats showed twice on the dashboard — a compact row and a large
  stacked block. The large one was marked `hidden`, but a class rule setting
  `display` beats the `hidden` attribute, so it showed anyway. Removed
  outright rather than hidden, and "this month" moved into the compact row.
- Two yellow bars stacked on the dashboard read as two warnings. The
  "set your own password" one is information, not a warning, so it is now
  blue and much shorter. The selector uses `.notice.notice-action` so it
  can't lose to the plain `.notice` rule.
- Removed the "About this history" box from the history page.
- **Assets no longer cache for 10 minutes.** `Cache-Control` for
  `/assets/*` is now `no-cache`, which means "check with the server first",
  not "don't store". Caddy still answers with a 304 and no body when
  nothing changed, so it stays fast — but a browser can no longer serve a
  stale copy of the admin JavaScript after an update. The old 10-minute
  cache saved almost nothing on a site this size and cost real confusion:
  after every update there was a window where things looked broken when it
  was only an old file being held.

### Fixed in 2026-10-22e: dashboard tiles stopped working

The Content Security Policy added in `d` blocked fourteen dashboard tiles.
They navigated using inline `onclick="window.location.href=..."` attributes,
and `script-src 'self'` blocks inline script — which is the whole point of
the policy, since the browser cannot tell our inline script from an
attacker's. The tiles that kept working used event listeners already.

All fourteen now use a `data-goto` attribute wired up in `admin.js`. The
policy stays strict.

**The testing lesson, because it matters more than the bug.** Two mistakes
let this through:

1. The browser tests loaded admin pages **logged out**, so every one of them
   bounced to the login screen. Fifteen "passing" admin pages were really the
   login page fifteen times. `tests/admin_check.py` now logs in through the
   real API first and fails loudly if a page redirects.
2. The tests served pages **without the CSP header**, so the policy under
   test was not the policy in production. `tests/perf_server.py` now reads
   the header straight out of `Caddyfile.example`.

And the deeper one: the dashboard *rendered* perfectly while broken — only
clicking did nothing. Checking that a page loads is not checking that it
works. `tests/nav_check.py` clicks every tile and asserts it navigates.

**When adding anything to the admin area: no inline `onclick`, no inline
`<script>`.** Put it in `assets/*.js` and attach it with `addEventListener`.
Run `tests/nav_check.py` afterwards.

### Speed — why pages used to pause, and what changed

Every page was downloading **all thirteen** stored data sets before showing
anything. Opening the homepage also pulled down the entire photo gallery,
every newsletter and every ministry page — none of which the homepage
displays. Photos are stored inline as base64 text, so that was megabytes
standing between a visitor and the first thing they see.

Measured in a real browser against a realistic amount of content
(3 hero photos, 12 gallery photos, 10 people with photos, 2 newsletters,
3 ministries):

| Page | Before | After | Less |
|---|---|---|---|
| Homepage | 19.2 MB | 2.2 MB | 89% |
| Who's Who | 19.2 MB | 2.0 MB | 90% |
| Sermons | 19.2 MB | 0.2 MB | 99% |
| Contact | 19.1 MB | 0.1 MB | 99% |

Three changes did it:

1. **Each page loads only the data it shows** (`PAGE_KEYS` in `content.js`).
   Admin pages still load everything — the editing screens are interlinked,
   and a handful of admins matter less than every visitor.
2. **The store API now sends an ETag.** A returning visitor's browser asks
   "has this changed?" and gets a 304 with no body — a 1.9 MB hero photo
   set becomes 0 bytes on repeat visits. It still updates the instant an
   admin saves, because the tag is built from the file's modification time.
3. **Images are lazy-loaded**, so a phone only decodes the photos actually
   scrolled into view.

**The Gallery is still heavy (~27 MB)** and this is the honest limit of the
current design: gallery photos genuinely are the page, and they all live in
one JSON file, so they all arrive at once. The real fix is storing uploaded
photos as actual image files rather than base64 inside JSON — then Caddy
serves them individually, with compression and caching, and lazy loading
means a visitor downloads only what they scroll to. That is the next
worthwhile piece of work. The Gallery is login-gated, so it affects church
members rather than the public.

**If you add a new page**, add its key list to `PAGE_KEYS` in `content.js`.
A page that isn't listed falls back to loading everything — slower, but it
can never come up blank because a key was missed.

### Security review — what was found and fixed (Oct 2026)

A full pass over the code before opening it up to more people. Six real
issues, all now closed and covered by tests.

| What was wrong | Why it mattered |
|---|---|
| The 6-digit login code was printed on the login page whenever email failed | Anyone past step one read their own second factor. Two-factor login was doing nothing. |
| Any email not on the admin list was let in **as Full Admin** | Shared password + a made-up address = complete control of the site. |
| Passwords and 2FA secrets were stored in a git-tracked file | A routine `git pull` could wipe everyone's login. |
| `/api/admins` sent password hashes to the browser | Hashes have no business leaving the Pi. |
| The sermon link, event flyer name and photo fields went into the page unescaped | Someone with only "Can Edit" could plant a `javascript:` link or `"` breakout and take a Full Admin's session when they clicked it. |
| Anyone who knew a working password could overwrite another person's authenticator app | Account takeover, and it locked the real owner out. |

Also added, as defence in depth rather than fixes:

- **A Content Security Policy.** Every script on this site is an external
  file in `/assets/` — there is no inline JavaScript anywhere — so the
  browser is told to run scripts only from this site's own files. If markup
  ever did get injected, it would not execute. Verified by loading all 30
  pages in a real browser and confirming zero violations.
- **`safeUrl()` in `content.js`.** Every URL that ends up in an `href` or
  `src` is scheme-checked. `javascript:`, `vbscript:`, `data:text/html` and
  `data:image/svg+xml` are all refused. Escaping alone does not stop these —
  `javascript:alert(1)` contains no HTML special characters.
- **`num()` in `content.js`.** Stored numbers (photo focus points, heights)
  are forced to real numbers before going into a `style="..."` attribute,
  so a poisoned value can't break out of the attribute.

**If you add code, keep these two rules:** any URL rendered into a page goes
through `safeUrl()`, and any stored value rendered into a `style` attribute
goes through `num()`. Plain text still goes through `esc()`, as before.

#### Running the tests

One command runs everything and prints one summary:

```bash
bash tests/run-all.sh             # everything, a few minutes
bash tests/run-all.sh --quick     # skips the slow browser ones, ~30 seconds
```

It exits 0 only if everything passed, so it is a safe gate before uploading.
Several of the tests need a web server on a specific port and the ports are
all different; the runner starts what each one needs and cleans up after. If
it says a port is already in use, stop the leftovers (`pkill -f
'tests/.*server.py'`) rather than ignoring it — a stale test server answers
with old data and fails tests for reasons that have nothing to do with the
code.

What is in there, and what each one is actually for:

| Suite | Checks |
|---|---|
| `test_photos.py` | Uploads, EXIF stripping, dedupe, path traversal, and a migration that proves no photo is lost |
| `test_assistant.py` | The admin assistant's permissions, limits and refusals |
| `attack_assistant.py` | 41 deliberate attempts to make the assistant exceed its powers |
| `attack_lockout.py` | That repeated password guesses actually get locked out |
| `test_admin_migration.py` | The roster move off git, including that it cannot lock you out |
| `test_backup.sh` | That a backup contains everything a restore needs |
| `test_install_backup.sh` | The one-command backup installer, including refusing a "USB stick" that is really the SD card |
| `test_staging.sh` | That staging cannot touch live content |
| `test_caddy.sh` | The real Caddy config against a fake Pi: photos served, secrets not, no climbing out of `uploads/` |
| `test_localtest.py` | The laptop test setup: real CSP, every page marked do-not-index, photos proxied |
| `check_no_secrets.py` | Anything in the repo that must not be public |
| `csp_check.py` | All 30 pages load clean under the live Content-Security-Policy |
| `xss_attack.py` | Stored attack payloads render as text and never execute |
| `design_check.py` | Every page readable in both themes, nothing hidden, no sideways overflow, down to 390px |
| `assistant_ui_check.py` | The assistant's panel end to end in a real browser |
| `test_helper.py` | The floating help button: shows up, stays out of the way, hides when the assistant is off |
| `test_livestream.py` | Live detection against a fake YouTube: never announces a funeral as the service, never uses the 100-a-day endpoint, survives the API failing |

Two of these are worth understanding, because they are the pattern the rest
should follow.

The **XSS test** poisons stored content with real attack payloads, loads the
public pages in a real browser, and fails if anything executes. It was itself
verified by deliberately re-introducing the old vulnerable code and
confirming it caught all nine holes.

The **Caddy test** exists because the bug it was written for could not have
been caught any other way. Moving photos to real files needed one new block
in `Caddyfile.example`; without it every photo on the site returns 404, which
looks precisely like the photos were lost. No Python test touches Caddy, and
the config is only exercised on the live Pi — so the test builds a fake copy
of the Pi's folder layout and runs the real config against it.

**A test is only worth having if you have watched it fail.** Every suite here
was checked by deliberately breaking the thing it guards and confirming it
went red — a test that cannot fail is just a comment that takes time to run.

### Going live with the team — the order that works

1. **Update the Pi** using the steps at the top of this file.
2. **Check the build tag** on the admin dashboard says `2026-10-22d`.
3. **Set your own password** — Settings → Your Own Password.
4. **Set up your authenticator app** — Settings → Your Authenticator App.
5. **Log out and back in** with your new password to prove it works
   *before* anyone else is depending on it.
6. **Add the team** — Admin Users. Use each person's **personal** email,
   not a shared one, and give the lowest access level that lets them do
   their job.
7. **Tell each person** to log in with the shared church password, then set
   their own in Settings. Point them at Dashboard → How Do I…?
8. **Once everyone has their own**, change the shared password (Settings →
   Change Shared Password). From then on it is only a fallback for new
   people and for password resets.

Do not skip step 5. It is the step that catches a mistake while it is still
only your problem.

### Church email addresses (Cloudflare Email Routing)

Free, and the domain is already there. Addresses like
`worship@standrewsbaptistchurch.com` forward to whoever's personal inbox.

1. Cloudflare dashboard → the `standrewsbaptistchurch.com` domain
2. **Email** → **Email Routing** → **Get started** (it adds the MX records
   itself — don't add them by hand)
3. **Destination addresses** → add each person's personal email. Each one
   gets a verification link they must click; nothing works until they do.
4. **Routing rules** → **Create rule**: custom address `worship@…` →
   send to that person's verified address. Repeat per role.
5. Optional **catch-all** → send anything else to the main church inbox, so
   a typo'd address doesn't bounce.

**It is receive-only.** Mail forwards in; nobody can *send* as
`worship@standrewsbaptistchurch.com`. Sending — including this site's login
codes — still goes through the real church mailbox. Keep role addresses for
the public contact page, and use personal addresses for admin logins so a
login code reaches one person rather than a shared inbox.

### Checking which build is actually live

The admin dashboard's top strip now shows `build <version>`, read from the
`VERSION` file. If it doesn't match what you just pushed, the Pi didn't get
it — the usual cause is a GitHub pull request that was never merged into
`main`. Choose **"Commit directly to the main branch"** when uploading.

---
