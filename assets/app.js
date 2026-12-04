// Count this page view. Public pages only — admins browsing their own
// site shouldn't inflate the numbers. Fire-and-forget: if it fails, the
// visitor never notices and nothing breaks.
if (!document.body.classList.contains("admin-page")) {
  fetch("/api/visit", { method: "POST", credentials: "same-origin" }).catch(() => {});
}

document.addEventListener("DOMContentLoaded", () => {
  const menu = document.querySelector(".menu-toggle");
  const nav = document.querySelector(".nav");
  if (menu && nav) menu.addEventListener("click", () => nav.classList.toggle("open"));

  /* ---------- Prayer request form ---------- */
  const prayerForm = document.querySelector("#prayer-form");
  if (prayerForm) {
    const requestBox = prayerForm.querySelector("textarea[name='request']");
    const warning = document.querySelector("#filter-warning");

    // Very small starter word list to catch hateful/discriminatory language.
    // Ordinary swearing is allowed through on purpose, per the church's request.
    // This is a placeholder demo filter, not a finished moderation system.
    const flaggedWords = ["nigger", "faggot", "retard", "kike", "spic", "chink"];

    function checkText() {
      if (!requestBox || !warning) return true;
      const text = requestBox.value.toLowerCase();
      const hit = flaggedWords.some(w => text.includes(w));
      warning.style.display = hit ? "block" : "none";
      return !hit;
    }
    if (requestBox) requestBox.addEventListener("input", checkText);

    // The consent tickbox. It is `required` in the markup and checked again
    // on the server, so this adds no security — it exists because the
    // browser's own "please tick this box" tooltip appears for a second,
    // explains nothing, and leaves people staring at a form that silently
    // won't send. Say what is missing and why, and keep saying it until
    // they tick it.
    const consentBox = prayerForm.querySelector(".consent-box");
    const consentInput = prayerForm.querySelector("#prayer-consent");
    const consentError = prayerForm.querySelector("#consent-error");
    function clearConsentWarning() {
      if (consentBox) consentBox.classList.remove("needs-consent");
      if (consentError) consentError.hidden = true;
    }
    if (consentInput) consentInput.addEventListener("change", () => {
      if (consentInput.checked) clearConsentWarning();
    });
    // `required` means the browser blocks the submit itself, so the submit
    // handler below never runs and never gets to explain anything. The
    // browser does fire `invalid` on the offending field first, though, so
    // that is where this has to hang. Keeping `required` also keeps the
    // native behaviour for screen readers and for the request textarea.
    if (consentInput) consentInput.addEventListener("invalid", e => {
      e.preventDefault();          // suppress the tooltip; we say it better
      if (consentBox) consentBox.classList.add("needs-consent");
      if (consentError) consentError.hidden = false;
      (consentBox || consentInput).scrollIntoView({ behavior: "smooth", block: "center" });
      consentInput.focus({ preventScroll: true });
    });

    prayerForm.addEventListener("submit", async e => {
      e.preventDefault();
      if (consentInput && !consentInput.checked) {
        if (consentBox) consentBox.classList.add("needs-consent");
        if (consentError) consentError.hidden = false;
        const msg = document.querySelector("#form-message");
        if (msg) { msg.textContent = ""; msg.className = ""; }
        (consentBox || consentInput).scrollIntoView({ behavior: "smooth", block: "center" });
        consentInput.focus({ preventScroll: true });
        return;
      }
      clearConsentWarning();
      if (!checkText()) {
        document.querySelector("#form-message").textContent =
          "This request may contain language our filter flags for review. Please rephrase, or a staff member can help if you're not sure why.";
        document.querySelector("#form-message").className = "error";
        return;
      }
      const formData = new FormData(prayerForm);
      const payload = {
        name: formData.get("name") || "",
        email: formData.get("email") || "",
        request: formData.get("request") || "",
        category: formData.get("category") || "",
        pray_aloud: formData.get("pray_aloud") === "yes",
        consent: formData.get("consent") === "on",
        website: formData.get("website") || "" // honeypot — real people never touch this field
      };
      const msgEl = document.querySelector("#form-message");
      try {
        const res = await fetch("/api/prayer-requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          msgEl.className = "error";
          msgEl.textContent = data.error || "Couldn't submit that — please try again.";
          return;
        }
        msgEl.className = "success";
        msgEl.textContent = "Thank you — your prayer request has been received.";
        prayerForm.reset();
        if (warning) warning.style.display = "none";
      } catch {
        msgEl.className = "error";
        msgEl.textContent = "Couldn't reach the server right now — please try again in a moment.";
      }
    });
  }

  /* ---------- Daily Bible verse ----------
     Pulled from bible-api.com — free, no key required, and its default
     translations (KJV / WEB / etc.) are public domain, so there's no
     copyright issue reusing the text. We can't legally copy K-LOVE's
     verse-of-the-day page itself, but this gets the same effect.
     Each day's verse is cached in localStorage the first time someone
     visits, so the site slowly builds its own year-by-year archive —
     exactly like klove.com/faith/votd, just grown locally over time. */
  const VERSE_REFERENCES = [
    "psalm+119:105","proverbs+3:5-6","philippians+4:13","psalm+23:1","deuteronomy+31:6",
    "joshua+1:9","romans+8:28","john+3:16","psalm+46:1","isaiah+41:10",
    "jeremiah+29:11","matthew+6:33","psalm+27:1","2corinthians+5:17","galatians+5:22-23",
    "psalm+121:1-2","proverbs+16:3","romans+12:2","1peter+5:7","psalm+34:18",
    "hebrews+11:1","philippians+4:6-7","matthew+11:28","psalm+91:1-2","isaiah+40:31",
    "james+1:5","psalm+37:4","john+14:27","romans+15:13","psalm+9:1"
  ];

  const verseEl = document.querySelector("#daily-verse");
  const refEl = document.querySelector("#verse-ref");
  const dateEl = document.querySelector("#verse-date");
  const prevBtn = document.querySelector("#verse-prev");
  const nextBtn = document.querySelector("#verse-next");
  const jumpInput = document.querySelector("#verse-jump");
  const jumpBtn = document.querySelector("#verse-jump-go");

  if (verseEl) {
    const VERSE_KEY = "sabc_verse_archive";
    const archive = JSON.parse(localStorage.getItem(VERSE_KEY) || "{}");

    function dayOfYear(d) {
      const start = new Date(d.getFullYear(), 0, 0);
      return Math.floor((d - start) / 86400000);
    }
    // Local calendar date (not UTC) — using toISOString() here was the bug:
    // it converts to UTC first, so anyone west of Greenwich could see "today's"
    // verse show what was actually tomorrow's, especially in the evening.
    function isoDate(d) {
      const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    }

    function referenceFor(d) {
      return VERSE_REFERENCES[((dayOfYear(d) % VERSE_REFERENCES.length) + VERSE_REFERENCES.length) % VERSE_REFERENCES.length];
    }

    async function verseFor(d) {
      const key = isoDate(d);
      if (archive[key]) return archive[key];
      try {
        const res = await fetch("https://bible-api.com/" + referenceFor(d));
        const data = await res.json();
        const verse = { text: data.text.trim(), ref: data.reference };
        archive[key] = verse;
        localStorage.setItem(VERSE_KEY, JSON.stringify(archive));
        return verse;
      } catch {
        return { text: "Your word is a lamp for my feet, a light on my path.", ref: "Psalm 119:105 (offline fallback)" };
      }
    }

    const today = new Date(); today.setHours(0, 0, 0, 0);
    let current = new Date(today);

    async function renderVerse() {
      const v = await verseFor(current);
      verseEl.textContent = "\u201C" + v.text + "\u201D";
      refEl.textContent = v.ref;
      const isToday = isoDate(current) === isoDate(today);
      if (dateEl) dateEl.textContent = isToday ? "Today" : current.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
      if (nextBtn) nextBtn.disabled = isToday;
      if (jumpInput) jumpInput.value = isoDate(current);
    }
    renderVerse();
    if (prevBtn) prevBtn.addEventListener("click", () => { current.setDate(current.getDate() - 1); renderVerse(); });
    if (nextBtn) nextBtn.addEventListener("click", () => { if (current < today) { current.setDate(current.getDate() + 1); renderVerse(); } });
    if (jumpInput) jumpInput.max = isoDate(today);
    if (jumpBtn) jumpBtn.addEventListener("click", () => {
      if (!jumpInput.value) return;
      const picked = new Date(jumpInput.value + "T00:00:00");
      if (picked > today) return;
      current = picked;
      renderVerse();
    });
  }
});

/* Apply any admin-saved text/photos for this page — waits for the real
   shared data to actually finish loading from the server first (see
   content.js), otherwise this would run too early and show the default
   placeholder text instead of what's really been saved. */
document.addEventListener("sabc:session-ready", () => {
  const pageKey = document.body.dataset.page;
  if (typeof cmsApplyToPage === "function") cmsApplyToPage(pageKey);
});

/* ---------------------------------------------------------------------
   Fade sections in as you scroll down.

   Three rules this follows, in order of importance:

   1. The content must be readable even if this never runs. The hiding is
      done by CSS that only applies once this script has added a class to
      <html>. No JavaScript, no hiding — the page just appears normally.
   2. Nothing above the fold is hidden. Fading in the thing someone is
      already looking at reads as a glitch, not a flourish.
   3. If the reader has asked their device for less motion, they get none.
      That setting is usually on for a reason — motion sickness, migraines,
      vestibular disorders — and a church site is the last place to ignore it.
--------------------------------------------------------------------- */
function initScrollReveal() {
  const reduceMotion = window.matchMedia
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion || !("IntersectionObserver" in window)) return;

  // Blocks worth revealing: the things that read as separate "cards" or
  // chunks going down the page.
  const SELECTORS = [
    ".section-heading",
    ".card",
    ".quick-link",
    ".event-row",
    ".person-card",
    ".verse-box",
    ".video-box",
    ".info-grid > article",
    ".contact-strip > *",
    ".history-body > h2",
    ".history-body > p",
    ".history-order",
    ".history-ministers",
    ".gallery-item",
    ".ministry-card",
    ".newsletter-article"
  ];

  const targets = [];
  document.querySelectorAll(SELECTORS.join(",")).forEach(el => {
    // Leave anything already on screen alone (rule 2 above).
    if (el.getBoundingClientRect().top < window.innerHeight * 0.9) return;
    targets.push(el);
  });
  if (!targets.length) return;

  document.documentElement.classList.add("sabc-reveal-ready");
  targets.forEach(el => { el.dataset.reveal = ""; });

  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const el = entry.target;
      // Stagger items that share a parent, so a row of cards arrives as a
      // run rather than all at once. Capped so a long list never crawls.
      const siblings = [...el.parentElement.children].filter(c => "reveal" in c.dataset);
      const place = Math.min(siblings.indexOf(el), 5);
      el.style.transitionDelay = (place * 70) + "ms";
      el.classList.add("is-revealed");
      observer.unobserve(el);
    });
  }, {
    // Start the fade slightly before the element reaches the bottom edge,
    // so it is finished by the time it is properly in view.
    rootMargin: "0px 0px -8% 0px",
    threshold: 0.08
  });

  targets.forEach(el => observer.observe(el));

  // Safety net: if anything goes wrong with the observer — an odd browser,
  // a layout that never triggers it — show everything after 3 seconds
  // rather than leaving a visitor with blank space.
  setTimeout(() => {
    targets.forEach(el => el.classList.add("is-revealed"));
  }, 3000);
}

document.addEventListener("DOMContentLoaded", initScrollReveal);
// Content loaded from the server arrives after the first paint, so give the
// newly-added cards the same treatment once they exist.
document.addEventListener("sabc:session-ready", () => setTimeout(initScrollReveal, 120));

/* ============================ THE ASSISTANT (public) ============================
   A question box on the home page. It can only ask; there is no route from
   here that writes anything, and it never asks anyone to sign in. The whole
   section stays hidden unless the Pi says the feature is switched on, so a
   church running without an API key sees no trace of it. */
function initAskWidget() {
  const section = document.querySelector("#ask-section");
  if (!section) return;

  const form = document.querySelector("#ask-form");
  const input = document.querySelector("#ask-input");
  const send = document.querySelector("#ask-send");
  const out = document.querySelector("#ask-answer");

  function show(text, kind) {
    out.textContent = text;
    out.className = "ask-answer" + (kind ? " is-" + kind : "");
    out.hidden = false;
  }

  // Ask the Pi whether this is turned on at all before revealing anything.
  fetch("/api/ai/status", { credentials: "same-origin" })
    .then(r => r.json())
    .then(s => { if (s && s.enabled && s.public) section.hidden = false; })
    .catch(() => { /* no backend, or switched off — leave it hidden */ });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const question = input.value.trim();
    if (!question) { input.focus(); return; }

    send.disabled = true;
    const label = send.textContent;
    send.textContent = "Asking…";
    show("Thinking…", "waiting");

    try {
      const res = await fetch("/api/ai/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ question })
      });
      const data = await res.json();
      if (data.ok) {
        show(data.answer);
      } else if (data.off) {
        section.hidden = true;
      } else {
        show(data.error || "Something went wrong. Please try again.", "error");
      }
    } catch {
      show("Couldn't reach the church's server just now. Please try again in a moment.", "error");
    } finally {
      send.disabled = false;
      send.textContent = label;
    }
  });
}

document.addEventListener("DOMContentLoaded", initAskWidget);

/* ---------- Live service banner --------------------------------------
   Shows the player on the home page while a service is actually
   streaming, and takes it away when the stream ends.

   The browser never talks to YouTube to find this out — it asks the Pi,
   which caches YouTube's answer for a few minutes. So a full church
   refreshing during a service costs the same API quota as nobody at all.

   It uses youtube-nocookie.com: same player, but it doesn't set tracking
   cookies on people who never pressed play. For a church website that
   seems like the right default. */
function initLiveBanner() {
  const section = document.querySelector("#live-now");
  if (!section) return;

  const titleEl = document.querySelector("#live-title");
  const frame = document.querySelector("#live-frame");
  const link = document.querySelector("#live-link");
  let showingId = null;

  function hide() {
    if (!section.hidden) {
      section.hidden = true;
      frame.textContent = "";      // stop the stream when it ends
      showingId = null;
    }
  }

  function show(videoId, title) {
    if (showingId === videoId) return;   // already playing: leave it alone
    showingId = videoId;
    titleEl.textContent = title || "We're live now";
    link.href = "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId);
    const iframe = document.createElement("iframe");
    iframe.src = "https://www.youtube-nocookie.com/embed/" +
      encodeURIComponent(videoId) + "?autoplay=0&rel=0";
    iframe.title = title || "Live service";
    iframe.allow = "accelerometer; encrypted-media; picture-in-picture; fullscreen";
    iframe.setAttribute("allowfullscreen", "");
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    frame.textContent = "";
    frame.appendChild(iframe);
    section.hidden = false;
  }

  async function poll() {
    try {
      const res = await fetch("/api/live", { credentials: "same-origin" });
      const data = await res.json();
      if (data && data.enabled && data.live && data.video_id) {
        show(data.video_id, data.title);
      } else {
        hide();
      }
    } catch {
      // Offline, or the Pi is restarting. Leave whatever is on screen —
      // yanking a player mid-service because one request failed would be
      // worse than showing it a minute too long.
    }
  }

  poll();
  // Only while the tab is actually being looked at.
  setInterval(() => { if (!document.hidden) poll(); }, 90000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) poll();
  });
}

document.addEventListener("DOMContentLoaded", initLiveBanner);
