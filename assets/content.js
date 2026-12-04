/* ---------------------------------------------------------------------
   esc() — escape text before putting it inside HTML.

   SECURITY: this site builds pages by dropping values into template
   strings and assigning them with innerHTML. Anything a person typed —
   a prayer request from the public form, a name in Who's Who, an event
   title — is untrusted, and without escaping, typed HTML would become
   REAL HTML that the browser runs.

   The worst case was the prayer form: it takes submissions from anyone
   on the internet with no login, and admins later open those on the
   Prayer Requests page. Injected script would run there with that
   admin's session, which could add new admins or read everything.

   Escaping the five characters below turns any such input into harmless
   visible text. Use esc() on every value that came from a person, both
   in text positions and inside quoted attributes.
--------------------------------------------------------------------- */
function esc(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* Escaping alone is NOT enough for a link or an image source.
   `javascript:alert(document.cookie)` contains no HTML special characters,
   so esc() passes it through untouched and clicking the link runs it. With
   several people able to edit content, that is a way for someone with only
   "Can Edit" to plant a link that steals a Full Admin's session the moment
   they click it. So every URL that ends up in an href or src goes through
   here, which allows only schemes that cannot execute. */
function safeUrl(value) {
  // Browsers ignore control characters inside URLs, so "java\nscript:..."
  // would still run. Strip them before working out what scheme this is.
  const s = String(value === null || value === undefined ? "" : value)
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return esc(s);
  // Photos are files now (a plain /uploads/... path, allowed by the
  // relative-path case at the end). This stays for photos uploaded before
  // that change which are still stored inline as base64. SVG is
  // deliberately left out of both — it can carry script when opened
  // directly.
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(s)) return esc(s);
  // Anything else carrying a scheme (javascript:, vbscript:, file: ...) is
  // refused outright, becoming a dead link instead of a live one.
  if (/^[a-z][a-z0-9+.\-]*:/i.test(s)) return "";
  return esc(s); // a plain relative path such as "index.html"
}

/* Stored numbers (photo focus points, heights) get written straight into a
   style="..." attribute. Anything containing a quote would break out of
   that attribute and become markup, so these never go in as free text —
   they are forced to a plain number first, falling back to a sane default. */
function num(value, fallback, min, max) {
  const n = Number(value);
  if (!isFinite(n)) return fallback;
  if (min !== undefined && n < min) return min;
  if (max !== undefined && n > max) return max;
  return n;
}

/* ---------------------------------------------------------------------
   Prototype CMS "content" layer.
   Everything a user edits in /admin/edit.html is stored in the browser's
   localStorage (key: sabc_content) and re-applied on top of the default
   text/images every time a public page loads. There's no server yet —
   this is here to prove out the editing experience before a real
   Raspberry Pi backend replaces it. Content is scoped by page + field id,
   and only the fields listed below are editable, on purpose, so nobody
   can accidentally break the page layout.
--------------------------------------------------------------------- */

/* ---------- Dark mode (works on every page, admin included; defaults to light) ---------- */
document.addEventListener("DOMContentLoaded", async () => {
  const THEME_KEY = "sabc_theme";
  const themeBtn = document.querySelector("#theme-toggle");
  const SUN_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
  const MOON_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  function applyTheme(theme) {
    if (theme === "dark") { document.documentElement.setAttribute("data-theme", "dark"); if (themeBtn) themeBtn.innerHTML = SUN_ICON; }
    else { document.documentElement.removeAttribute("data-theme"); if (themeBtn) themeBtn.innerHTML = MOON_ICON; }
  }
  applyTheme(localStorage.getItem(THEME_KEY) || "light");
  if (themeBtn) themeBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });

  // Load the REAL server-side login session before anything on the page
  // tries to check "is someone logged in, and as who" — admin.js and
  // features.js both wait for this event instead of their own
  // DOMContentLoaded, so they never run against stale/empty session data.
  await fetchSession();
  await fetchAllStoredData();
  document.dispatchEvent(new CustomEvent("sabc:session-ready"));

  // On mobile, the on-screen keyboard often covers whatever you just
  // tapped — scroll the focused field into clear view above it, on any
  // admin page. A short delay lets the keyboard actually finish opening
  // first; scrolling too early undercounts how much space the keyboard
  // will take.
  if (document.body.classList.contains("admin-page")) {
    document.addEventListener("focusin", e => {
      if (e.target.matches("input, textarea, select")) {
        setTimeout(() => e.target.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
      }
    });
  }

  // Add a show/hide toggle to every password field on the page, so typos
  // are easy to catch. Wraps each input in a small relative container and
  // drops a plain-text eye button on top of it — no layout changes needed
  // elsewhere since the wrapper takes over the input's original spot.
  document.querySelectorAll('input[type="password"]').forEach(input => {
    const wrap = document.createElement("span");
    wrap.style.cssText = "position:relative;display:block";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    input.style.paddingRight = "38px";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Show";
    btn.setAttribute("aria-label", "Show password");
    btn.style.cssText = "position:absolute;right:6px;top:50%;transform:translateY(-50%);background:none;border:0;cursor:pointer;font-size:16px;opacity:.7";
    btn.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.style.opacity = showing ? ".7" : "1";
    });
    wrap.appendChild(btn);
  });
});

/* ---------------- Real shared storage — Who's Who, Gallery, Events,
   Calendar, Sermon Archive, and page content all live on the server now,
   not per-browser. This pulls everything down ONCE per page load into an
   in-memory cache (window.__serverStore), so the rest of the existing
   code — all written against a synchronous loadJSON/saveJSON — doesn't
   need to be rewritten to be async everywhere it's used. saveJSON still
   writes to the cache immediately (so the page feels instant) and fires
   the real save to the server in the background. ---------------- */
window.__serverStore = {};
const STORE_KEYS = [
  "sabc_content", "sabc_roster", "sabc_schedule_roles", "sabc_schedule",
  "sabc_events", "sabc_whoswho", "sabc_sermon_archive", "sabc_gallery",
  "sabc_hero_photos", "sabc_videos", "sabc_ministries", "sabc_newsletters", "sabc_audit_log"
];

/* Which data each public page actually needs.

   Every page used to download all thirteen of these before showing
   anything — so opening the homepage also pulled down the whole photo
   gallery, every newsletter and every ministry page, none of which the
   homepage displays. Photos were stored inline as base64 back then, so
   that was megabytes of transfer standing between a visitor and the first
   thing they see — the pause before the hero photos appeared. Photos are
   separate files now, which removed most of that weight, but splitting the
   content per page is still worth having and still what this does.

   Admin pages still load everything: the editing screens are interlinked
   and a few people using them matters far less than every visitor. */
const PAGE_KEYS = {
  home:       ["sabc_content", "sabc_events", "sabc_hero_photos"],
  about:      ["sabc_content"],
  history:    ["sabc_content"],
  sermons:    ["sabc_content", "sabc_sermon_archive"],
  events:     ["sabc_content", "sabc_events"],
  whoswho:    ["sabc_content", "sabc_whoswho"],
  ministries: ["sabc_content", "sabc_ministries"],
  newsletter: ["sabc_content", "sabc_newsletters"],
  gallery:    ["sabc_content", "sabc_gallery"],
  prayer:     ["sabc_content"],
  contact:    ["sabc_content"],
  giving:     ["sabc_content"],
  privacy:    ["sabc_content"],
  "404":      ["sabc_content"]
};

function keysForThisPage() {
  const body = document.body;
  if (!body || body.classList.contains("admin-page")) return STORE_KEYS;
  const named = PAGE_KEYS[body.dataset.page];
  // An unknown page falls back to loading everything — slower, but it can
  // never show up blank because a key was missed.
  return named || STORE_KEYS;
}

async function fetchAllStoredData() {
  const wanted = keysForThisPage();
  // Anything not fetched stays null, which every reader already treats as
  // "nothing saved yet" and falls back to defaults for.
  STORE_KEYS.forEach(k => { if (!wanted.includes(k)) window.__serverStore[k] = null; });
  await Promise.all(wanted.map(async key => {
    try {
      const res = await fetch(`/api/store/${key}`, { credentials: "same-origin" });
      window.__serverStore[key] = await res.json();
    } catch {
      window.__serverStore[key] = null; // backend unreachable — code below falls back to defaults
    }
  }));
}

/* ---------------- Admin identity & access level — REAL now, backed by
   the Flask server's session cookie instead of a client-side guess. ---------------- */
window.__adminSession = null; // populated once, at page load, by fetchSession() below

async function fetchSession() {
  try {
    const res = await fetch("/api/auth/session", { credentials: "same-origin" });
    window.__adminSession = await res.json();
  } catch {
    // Backend unreachable (e.g. testing a page straight off disk with no
    // server behind it) — treat as logged out rather than crash the page.
    window.__adminSession = { loggedIn: false };
  }
  return window.__adminSession;
}

async function cmsGetAdminUsers() {
  try {
    const res = await fetch("/api/admins", { credentials: "same-origin" });
    return await res.json();
  } catch {
    return [];
  }
}
function cmsGetCurrentAdmin() {
  const s = window.__adminSession;
  if (!s || !s.loggedIn) return null;
  return { name: s.name, email: s.email, access: s.access };
}
function cmsCanEdit() {
  const a = cmsGetCurrentAdmin();
  return !a || a.access !== "View Only"; // no identity picked yet -> don't lock anyone out
}
/* Locks text/select fields (and "add/remove" style buttons) inside a
   container for View Only admins. File inputs and range sliders are left
   alone on purpose — "every admin can at least view and upload photos". */
function cmsApplyViewOnlyLock(container) {
  if (cmsCanEdit()) return;
  container.querySelectorAll('input[type="text"], input[type="email"], textarea').forEach(el => el.readOnly = true);
  container.querySelectorAll('select').forEach(el => el.disabled = true);
  container.querySelectorAll('button').forEach(el => {
    if (el.dataset.allowViewOnly === undefined) el.disabled = true;
  });
  const banner = document.createElement("p");
  banner.className = "notice";
  banner.style.background = "#fdeaea";
  banner.style.borderColor = "#e6a9a9";
  banner.textContent = "You're logged in with View Only access — you can browse everything and upload/reposition photos, but text and list changes are locked. Ask a Full Admin or Can-Edit admin for changes.";
  container.prepend(banner);
}

const CMS_SCHEMA = {
  global: {
    label: "Site-wide",
    fields: [
      { id: "helper_title", label: "Help button — heading", type: "text",
        default: "Need a hand?",
        hint: "The heading on the little help panel in the bottom-left corner." }
    ],
    images: [
      { id: "helper_avatar", label: "Help button — picture",
        hint: "Optional. Replaces the speech-bubble icon on the help button with a picture of your choosing. Square images work best. Leave empty for the plain icon.",
        sizable: false, positionable: false },
      { id: "logo", label: "Church Logo", hint: "Shows in the header on every page. Sizes to whatever height you set, keeping its real width/shape — no more squishing into a fixed box.", sizable: true, positionable: false, sizeMin: 32, sizeMax: 90, sizeDefault: 44 }
    ]
  },
  home: {
    label: "Homepage",
    fields: [
      { id: "hero_heading", label: "Welcome Heading", type: "text", default: "Welcome to St. Andrews Baptist Church" },
      { id: "hero_sub", label: "Tagline", type: "text", default: "Everyone Welcome" },
      { id: "service_time", label: "Sunday Service Time", type: "text", default: "10:30 AM in person · Facebook Live 6:30 PM" },
      { id: "welcome_title", label: "Welcome Message — heading", type: "text", default: "Welcome! We're so glad you're here." },
      { id: "welcome_body", label: "Welcome Message — body (leave a blank line between paragraphs)", type: "textarea", default: "On behalf of our church family, I'm delighted to welcome you to our website. Whether you're exploring faith, looking for a church community, or simply hoping to learn more about us, you belong here.\n\nOur prayer is that you'll find a place to grow in faith, build meaningful relationships, and experience the hope and love of Jesus. We'd be honoured to meet you, hear your story, and walk alongside you.\n\nPlease explore the site to learn about our services, ministries, and upcoming events. We look forward to welcoming you in person." },
      { id: "welcome_signoff", label: "Welcome Message — sign-off", type: "text", default: "With warmth and blessings," },
      { id: "welcome_name", label: "Welcome Message — name", type: "text", default: "Our Pastor" }
    ],
    images: []
  },
  about: {
    label: "About Page",
    fields: [
      { id: "pastor_note", label: "Pastor Welcome Note", type: "textarea",
        default: "Join us in person on Sunday mornings at 10:30 AM at St. Andrews Baptist Church, on Facebook for weekly Sunday messages at 6:30 PM, and on Tuesdays for Bible study at 7:00 PM." },
      { id: "history_note", label: "Our History — opening paragraph", type: "textarea",
        default: "Second St. Andrews Baptist Church organized on January 4, 1865. The building — built that year in the \"Carpenter Gothic\" style and nicknamed the \"Wedding Cake Church\" — still stands today, carrying the memory of the generations who built and cared for it." },
      { id: "history_note_more", label: "Our History — rest of the story", type: "textarea",
        default: "Over two centuries ago, St. Andrews was larger than what we think of it today. It wound along the shores of the St. Croix River in what is now Bayside, where the first St. Andrews Baptist Church was built — the \"Mother Church\" that later became Bayside United Baptist Church in 1941.\n\nIn 1796, James and Edward Manning preached up and down the shores of the St. Croix, sparking a revival that helped shape the earliest Baptist congregations in the area. Preachers like Thomas Ansley, Isaac Case, and Henry Hall continued that work through the early 1800s, and by 1806 the church membership had grown to forty-two.\n\nThe church we are part of today organized in the 1860s, as members of the original church found the winter trip into town increasingly difficult. Second St. Andrews Baptist Church was formally organized on January 4, 1865. Its handmade woodwork, the 1965 baptistery, and its stained glass windows all carry the memory of the generations who built and cared for this church.\n\nFor a century and a half, this church has been a place to worship, pray, hear God's Word, and share His love in St. Andrews and beyond." },
      { id: "partner1_desc", label: "Canadian Baptists of Atlantic Canada — description", type: "textarea",
        default: "A partnership of more than 450 Baptist churches and 21 associations across Atlantic Canada, resourcing pastors, churches, and shared mission." },
      { id: "partner2_desc", label: "Canadian Baptist Ministries — description", type: "textarea",
        default: "A global mission organization sharing God's love in word and deed, and believing God brings healing to a broken world through local churches." },
      { id: "partner3_desc", label: "Crandall University — description", type: "textarea",
        default: "Atlantic Canada's leading Christian liberal arts university, founded in 1949 in Moncton, New Brunswick." },
      { id: "partner4_desc", label: "Acadia Divinity College — description", type: "textarea",
        default: "The Faculty of Theology at Acadia University, offering the biblical and theological foundation for ministry training." },
      { id: "what_we_believe", label: "What We Believe", type: "textarea", default: "Full statement of faith to be added here." },
      { id: "leadership_note", label: "Leadership", type: "textarea", default: "Church leadership information to be added." },
      { id: "communion_note", label: "Open Communion", type: "textarea", default: "Information about open communion to be added." },
      { id: "sunday_school_note", label: "Sunday School", type: "textarea", default: "Information for children and families to be added." }
    ],
    images: [
      { id: "church_photo", label: "Church Photo", hint: "Shown near the top of the About page.", sizable: true }
    ]
  },
  sermons: {
    label: "Sermons Page",
    fields: [
      { id: "latest_title", label: "Latest Sermon Title", type: "text", default: "Sermon title" },
      { id: "latest_speaker", label: "Speaker", type: "text", default: "Speaker" },
      { id: "latest_passage", label: "Bible Passage", type: "text", default: "Bible passage" },
      { id: "youtube_id", label: "Video Link (paste a YouTube or Facebook video link)", type: "text", default: "" }
    ],
    images: []
  },
  events: {
    label: "Events Page",
    fields: [
      { id: "events_note", label: "Note above the list", type: "textarea", default: "See what's coming up at St. Andrews Baptist Church." }
    ],
    images: []
  },
  prayer: {
    label: "Prayer Page",
    fields: [
      { id: "prayer_intro", label: "Intro Text", type: "textarea", default: "We would love to pray for you." }
    ],
    images: []
  },
  contact: {
    label: "Contact Page",
    fields: [
      { id: "address", label: "Address", type: "text", default: "115 King Street, St. Andrews, NB" },
      { id: "phone", label: "Phone", type: "text", default: "(506) 529-3022" },
      { id: "email", label: "Email", type: "text", default: "ladd@thebeggardanced.com" }
    ],
    images: []
  },
  giving: {
    label: "Giving Page",
    fields: [
      { id: "etransfer_note", label: "E-Transfer Instructions", type: "textarea", default: "For your online donations and support, send an Interac e-Transfer to standrewsbaptistfunds@outlook.com." },
      { id: "tax_note", label: "Tax Receipt Note", type: "textarea", default: "Receipts are issued for donations of $20 or more. Email standrewsbaptistfunds@outlook.com for your tax receipt." }
    ],
    images: []
  }
};

const CMS_KEY = "sabc_content";

function cmsLoadAll() {
  return window.__serverStore[CMS_KEY] || {};
}

/* Fire-and-forget save to the server for any of the shared-storage keys.
   The in-memory cache is already updated by the caller before this runs,
   so the page feels instant even though the network call happens after. */
function serverStoreSave(key, value) {
  return fetch(`/api/store/${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(value)
  }).catch(err => console.error("Save to server failed for", key, err));
}

async function cmsSavePage(pageKey, data) {
  const all = cmsLoadAll();
  const before = all[pageKey] || {};
  const changes = [];
  Object.keys(data).forEach(k => {
    if (before[k] !== data[k]) {
      const rawOld = before[k] ?? null, rawNew = data[k] ?? null;
      // Only the OLD inline kind is unrevertable. Its base64 was far too
      // big to keep a copy of in the log, so the old value was thrown away
      // and undo was impossible. A photo is now a 45-character path, and
      // the file it points at is named after its own contents and never
      // deleted — so keeping the old path costs nothing and undoing a
      // photo change works like undoing any other edit.
      const tooBig = cmsIsInlinePhoto(rawOld) || cmsIsInlinePhoto(rawNew);
      const change = { field: k, old: cmsTrim(rawOld), new: cmsTrim(rawNew), revertable: !tooBig };
      if (!tooBig) { change.rawOld = rawOld; change.rawNew = rawNew; } // needed to actually revert
      changes.push(change);
    }
  });
  all[pageKey] = { ...before, ...data };
  window.__serverStore[CMS_KEY] = all;
  await serverStoreSave(CMS_KEY, all); // MUST finish before the caller is allowed to navigate away —
  // otherwise the browser cancels this request mid-flight the instant the page changes, and the
  // "save" silently never actually reaches the server. This was the "logo/sermons page doesn't save" bug.
  cmsLogChange(pageKey, changes);
  return { ok: true };
}

/* Reverts every revertable field in a log entry back to its recorded
   "old" value — photos included, since a photo is a path now and the file
   it points at is never deleted. The one exception is a photo that was
   uploaded before the 2026-11-27 change and is still stored inline: its
   old value was too large to keep a copy of, so it was not kept, and
   undoing one of those still means re-uploading by hand. */
async function cmsRevertLogEntry(entry) {
  const revertData = {};
  let any = false;
  (entry.changes || []).forEach(c => {
    if (c.revertable) { revertData[c.field] = c.rawOld; any = true; }
  });
  if (!any) return { ok: false, reason: "nothing revertable" };
  return await cmsSavePage(entry.page, revertData);
}

/* Same idea as above, but for the non-schema features (Calendar, Who's
   Who, Admin Users) that save a whole list/object straight to localStorage
   instead of going through cmsSavePage. Photo fields are stripped out
   before being kept in the log, same reasoning as above. */
function cmsStripImages(value) {
  // Inline base64 is dropped — it is the thing that would bloat the log.
  // A /uploads/ path is kept: it is short, and keeping it is what makes a
  // photo change undoable.
  if (typeof value === "string") return cmsIsInlinePhoto(value) ? "(photo — omitted from log to save space)" : value;
  if (Array.isArray(value)) return value.map(cmsStripImages);
  if (value && typeof value === "object") {
    const out = {};
    Object.keys(value).forEach(k => { out[k] = cmsStripImages(value[k]); });
    return out;
  }
  return value;
}
function cmsLogRawChange(label, revertKey, revertPath, before, after) {
  cmsLogChange(label, [{
    field: label, old: "(previous version)", new: "(updated)", revertable: true, isRaw: true,
    revertKey, revertPath, rawOld: cmsStripImages(before), rawNew: cmsStripImages(after)
  }]);
}
async function cmsRevertRawEntry(entry) {
  const c = (entry.changes || [])[0];
  if (!c || !c.revertable || !c.isRaw) return { ok: false };
  if (c.revertPath) {
    const data = window.__serverStore[c.revertKey] || {};
    data[c.revertPath] = c.rawOld;
    window.__serverStore[c.revertKey] = data;
    await serverStoreSave(c.revertKey, data);
  } else {
    window.__serverStore[c.revertKey] = c.rawOld;
    await serverStoreSave(c.revertKey, c.rawOld);
  }
  return { ok: true };
}

/* Shrinks a photo before it's stored, so a phone photo (often several MB)
   doesn't blow past the browser's ~5-10MB localStorage limit. Without this,
   uploading a couple of full-size photos can silently fail to save. */
/* Turns a pasted video link (YouTube OR Facebook) into the right embed
   iframe. The church posts sermons to both — Facebook historically,
   YouTube going forward — so this needs to handle whichever one was
   pasted rather than assuming YouTube like the old version did.
   Facebook's embed plugin is considerably less reliable than YouTube's —
   it often can't resolve "share/v/" style short-links (common when
   sharing from the mobile app), and can fail silently depending on the
   video's privacy setting. Rather than risk a dead end, Facebook links
   always get a "Watch on Facebook" fallback link alongside the embed
   attempt, so there's always a working way to actually see the video. */
function videoEmbedHtml(url, heightPx) {
  if (!url) return "";
  const str = String(url).trim();
  if (/facebook\.com/i.test(str)) {
    const encoded = encodeURIComponent(str);
    const h = heightPx || 315;
    return `<div>
      <iframe src="https://www.facebook.com/plugins/video.php?href=${encoded}&show_text=false" width="100%" height="${h}" style="border:0;overflow:hidden;max-width:100%;display:block;border-radius:8px" scrolling="no" frameborder="0" allowfullscreen allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"></iframe>
      <a class="button button-light" target="_blank" rel="noopener" href="${safeUrl(str)}" style="display:inline-block;margin-top:10px">▶ Watch on Facebook</a>
      <span style="font-size:12px;color:var(--muted);margin-left:8px">Use this if the box above says "unavailable"</span>
    </div>`;
  }
  // Otherwise assume YouTube — accepts a full link or just the bare video ID.
  const match = str.match(/(?:v=|youtu\.be\/|embed\/)?([a-zA-Z0-9_-]{11})(?:[?&]|$)/);
  const vid = match ? match[1] : str;
  return `<iframe width="100%" height="${heightPx || "100%"}" style="${heightPx ? "" : "position:absolute;inset:0;"}border:0" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}" title="Video" allowfullscreen></iframe>`;
}

/* Shrink a chosen photo, send it to the Pi, and hand back its address.

   This used to return the photo itself, as base64 text, which then got
   stored inside the page's JSON. Every photo in one file, re-sent whole on
   every save and re-parsed on every read — that is how the gallery reached
   about 27MB. Now the photo becomes a real file and only a short path like
   "/uploads/8f3c….jpg" is stored.

   Nine different places call this and none of them had to change: they all
   take what comes back and put it in an img src or save it, and a path
   works there exactly as a data URL did. Anything saved before the change
   is still a data URL and still displays — safeUrl() allows both.

   The shrink still happens here, in the browser, before anything is sent.
   On a slow connection at the church that is the difference between an
   upload that finishes and one that doesn't. */
function compressImage(file, maxDimension = 1000, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Could not read that image."));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) { height = Math.round(height * (maxDimension / width)); width = maxDimension; }
          else { width = Math.round(width * (maxDimension / height)); height = maxDimension; }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        // toBlob rather than toDataURL: base64 makes the bytes a third
        // bigger, and there is no reason to pay that on the way up.
        canvas.toBlob(blob => {
          if (!blob) { reject(new Error("Could not process that image.")); return; }
          uploadPhoto(blob).then(resolve).catch(reject);
        }, "image/jpeg", quality);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* Send one image to the Pi and return where it ended up. */
function uploadPhoto(blob) {
  const form = new FormData();
  form.append("photo", blob, "photo.jpg");
  return fetch("/api/upload", {
    method: "POST",
    credentials: "same-origin",
    body: form
  }).then(async res => {
    let data = {};
    try { data = await res.json(); } catch { /* an error page, not JSON */ }
    if (!res.ok || !data.ok || !data.url) {
      throw new Error(data.error || `The photo could not be saved (${res.status}).`);
    }
    return data.url;
  });
}

/* Safe wrapper for any other feature (calendar, Who's Who, admins) that
   writes straight to localStorage, so a storage failure shows up instead
   of silently doing nothing. */
function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.error("Storage write failed for", key, err);
    // Photos used to be the thing that filled this up, which is why the
    // old wording blamed them. They are files on the Pi now and barely
    // take any room here, so suggesting smaller photos would send someone
    // off fixing the wrong thing.
    alert("This didn't save — the browser has run out of room to store it. Close other tabs of this site and try again. If it keeps happening, tell Dante: it should not fill up any more.");
    return false;
  }
}

function cmsGetPage(pageKey) {
  const all = cmsLoadAll();
  const schema = CMS_SCHEMA[pageKey];
  const saved = all[pageKey] || {};
  const result = {};
  if (schema) {
    schema.fields.forEach(f => { result[f.id] = saved[f.id] ?? f.default; });
    schema.images.forEach(img => {
      result[img.id] = saved[img.id] || null;
      result[img.id + "_h"] = saved[img.id + "_h"] || 300;
      result[img.id + "_pos"] = saved[img.id + "_pos"] ?? 50;
    });
  }
  return result;
}

/* ---------------- Audit log ---------------- */
const CMS_LOG_KEY = "sabc_audit_log";

function cmsLogChange(page, changes) {
  if (!changes || !changes.length) return;
  // Anything but an array here used to throw on .unshift below, which meant
  // the change itself saved but the log entry vanished — and the thrown
  // error took out whatever was meant to run after it. The server sends
  // null for a log that doesn't exist yet and an {error} object to anyone
  // not allowed to read it, so both have to be tolerated, as does a file
  // that got mangled by a bad restore.
  const stored = window.__serverStore[CMS_LOG_KEY];
  const log = Array.isArray(stored) ? stored : [];
  const who = cmsGetCurrentAdmin();
  log.unshift({ ts: new Date().toISOString(), page, changes, by: who ? { name: who.name, email: who.email, access: who.access } : null });
  if (log.length > 500) log.length = 500;
  window.__serverStore[CMS_LOG_KEY] = log;
  serverStoreSave(CMS_LOG_KEY, log);
}

/* Is this value a photo? Two shapes, because both exist on the Pi: photos
   uploaded before the 2026-11-27 change are base64 text sitting inside the
   content, and everything since is a path to a file. Old ones survive a
   migration that could not decode them, so this has to keep recognising
   both for as long as any are left. */
function cmsIsPhoto(v) {
  if (typeof v !== "string") return false;
  return v.startsWith("data:image") || /^\/uploads\/[0-9a-f]{32}\.(jpg|png)$/i.test(v);
}

/* The old inline kind specifically — the one too big to keep in the log. */
function cmsIsInlinePhoto(v) {
  return typeof v === "string" && v.startsWith("data:image");
}

function cmsTrim(v) {
  if (v === null || v === undefined || v === "") return "(empty)";
  const s = String(v);
  if (cmsIsInlinePhoto(s)) return "(new photo uploaded)";
  // A stored photo is a path now, and the hash in it means nothing to
  // anybody reading the log. Say what it is instead.
  if (cmsIsPhoto(s)) return "(a photo)";
  return s.length > 70 ? s.slice(0, 70) + "…" : s;
}

/* Applies saved content to a public page. Call on DOMContentLoaded with
   the page key ("home", "about", etc). Looks for elements marked
   data-field="fieldId" (text) and data-image="imageId" (image slot). */
function cmsApplyToPage(pageKey) {
  const global = cmsGetPage("global");
  if (global.logo) {
    const logoH = global.logo_h || 44;
    document.querySelectorAll("[data-image='logo']").forEach(el => {
      el.style.height = logoH + "px";
      el.style.width = "auto";
      el.style.border = "none";
      el.style.background = "none";
      el.innerHTML = `<img src="${safeUrl(global.logo)}" alt="Church logo" style="height:100%;width:auto;max-width:280px;display:block;object-fit:contain">`;
    });
  }

  if (!pageKey || !CMS_SCHEMA[pageKey]) return;
  const content = cmsGetPage(pageKey);

  // Which fields are multi-line, so their line breaks can be kept.
  const multiline = new Set(
    (CMS_SCHEMA[pageKey].fields || [])
      .filter(f => f.type === "textarea")
      .map(f => f.id)
  );

  document.querySelectorAll("[data-field]").forEach(el => {
    const id = el.getAttribute("data-field");
    if (content[id] === undefined || content[id] === null) return;
    el.textContent = content[id];
    // Typing a list one-per-line used to come out as one run-on sentence:
    // textContent keeps the newline characters, but HTML collapses them
    // into spaces when it draws the page. Marking the element lets CSS
    // (white-space: pre-line) honour the breaks. Done in CSS rather than
    // by inserting <br> tags, so no HTML is ever built from stored text.
    if (multiline.has(id)) el.dataset.multiline = "true";
  });

  document.querySelectorAll("[data-image]").forEach(el => {
    const id = el.getAttribute("data-image");
    if (id === "logo") return; // handled above, global
    if (content[id]) {
      const h = content[id + "_h"] || 300;
      const pos = content[id + "_pos"] ?? 50;
      el.style.height = h + "px";
      el.style.overflow = "hidden";
      el.innerHTML = `<img src="${safeUrl(content[id])}" alt="" style="width:100%;height:100%;object-fit:cover;object-position:50% ${num(pos, 50, 0, 100)}%;border-radius:inherit">`;
    }
  });

  // Content is now applied — reveal the elements that were hidden to
  // avoid the flash of placeholder text (see style.css).
  document.documentElement.classList.add("sabc-content-ready");

  // Homepage welcome message: the body is a textarea, so blank lines need
  // turning into real paragraphs rather than showing as one block.
  const welcomeBody = document.querySelector("#welcome-body-render");
  if (welcomeBody) {
    const homeContent = cmsGetPage("home");
    const bodyText = homeContent.welcome_body || CMS_SCHEMA.home.fields.find(f => f.id === "welcome_body").default;
    // newsParagraphs lives in features.js, which the homepage loads — but
    // guard anyway so this can never break a page that doesn't.
    welcomeBody.innerHTML = typeof newsParagraphs === "function"
      ? newsParagraphs(bodyText)
      : `<p>${esc(bodyText)}</p>`;
  }

  // Sermons: swap in a video embed if one's been set (YouTube or Facebook)
  if (pageKey === "sermons" && content.youtube_id) {
    const slot = document.querySelector("#sermon-video");
    if (slot) {
      const isFacebook = /facebook\.com/i.test(content.youtube_id);
      slot.innerHTML = videoEmbedHtml(content.youtube_id);
      if (isFacebook) {
        // Facebook's embed isn't absolutely-positioned like YouTube's, so
        // the usual "fill the padded box" trick collapses it to zero
        // height instead of showing anything — let it size normally instead.
        slot.style.position = "static";
        slot.style.paddingBottom = "0";
        slot.style.height = "auto";
      } else {
        slot.style.position = "relative";
        slot.style.paddingBottom = "56.25%";
        slot.style.height = "0";
      }
    }
  }

  // Homepage "Latest Sermon" box always mirrors the real Sermons page content,
  // so there's one single place (Admin → Sermons) to edit it, not two.
  const homeVideoSlot = document.querySelector("#home-sermon-video");
  if (homeVideoSlot) {
    const sermonContent = cmsGetPage("sermons");
    const titleEl = document.querySelector("#home-sermon-title");
    if (titleEl && sermonContent.latest_title) titleEl.textContent = sermonContent.latest_title;
    if (sermonContent.youtube_id) {
      const isFacebook = /facebook\.com/i.test(sermonContent.youtube_id);
      homeVideoSlot.innerHTML = videoEmbedHtml(sermonContent.youtube_id);
      if (isFacebook) {
        homeVideoSlot.style.position = "static";
        homeVideoSlot.style.paddingBottom = "0";
        homeVideoSlot.style.height = "auto";
      } else {
        homeVideoSlot.style.position = "relative";
        homeVideoSlot.style.paddingBottom = "56.25%";
        homeVideoSlot.style.height = "0";
      }
      const fallback = document.querySelector("#home-sermon-fallback-text");
      if (fallback) fallback.style.display = "none";
    }
  }
}
