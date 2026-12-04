/* ---------------------------------------------------------------------
   Admin-only behaviour: login flow (prototype 2-step), the "which page
   do you want to edit" picker, and the edit form itself.
--------------------------------------------------------------------- */

// Password checking now happens server-side (backend/app.py) — nothing
// resembling a password lives in this file anymore, on purpose. That was
// the entire point of building the real backend: a visitor viewing this
// page's source can no longer just read the password.

function requireLogin() {
  if (!window.__adminSession || !window.__adminSession.loggedIn) {
    window.location.href = "login.html";
  }
}

/* Shows a small "logged in as X (access level)" indicator on every admin
   page, so if something seems locked/won't save, it's obvious at a glance
   whether you're on a View Only account instead of a mystery bug. */
function showWhoAmI() {
  if (document.querySelector("#login-step-1")) return; // not logged in yet on this page
  const me = cmsGetCurrentAdmin();
  if (!me) return;
  const topbar = document.querySelector(".admin-topbar") || document.querySelector(".admin-top");
  if (!topbar) return;
  const tag = document.createElement("span");
  tag.style.cssText = "font-size:12px;color:var(--muted);margin-left:auto;margin-right:12px;align-self:center";
  tag.textContent = `Logged in as ${me.name || me.email} (${me.access || "Full Admin"})`;
  topbar.appendChild(tag);
}
document.addEventListener("sabc:session-ready", showWhoAmI);

/* Small mockups of each page's editable region, used as the live preview
   pane in edit.html. Kept intentionally simple (not the full page chrome)
   so it's fast and can't drift out of sync with the real header/nav. */
function previewTemplate(pageKey, c) {
  const imgBox = (id, label) => c[id]
    ? `<div data-preview-image="${id}" style="height:${num(c[id+'_h'], 300, 20, 2000)}px;border-radius:10px;overflow:hidden"><img src="${safeUrl(c[id])}" style="width:100%;height:100%;object-fit:cover;object-position:50% ${num(c[id+'_pos'], 50, 0, 100)}%"></div>`
    : `<div class="image-placeholder" data-preview-image="${id}" style="height:${num(c[id+'_h'], 300, 20, 2000)}px;border-radius:10px">${label}</div>`;

  switch (pageKey) {
    case "global":
      return `<div style="display:flex;align-items:center;gap:10px">
        <div class="logo-placeholder" data-preview-image="logo" style="${c.logo ? `height:${num(c.logo_h, 44, 10, 400)}px;width:auto` : ""}">${c.logo ? `<img src="${safeUrl(c.logo)}" style="height:100%;width:auto;max-width:280px;display:block;object-fit:contain">` : "LOGO"}</div>
        <strong>St. Andrews Baptist Church</strong></div>
        <p class="field-hint" style="margin-top:14px">The logo appears at this height in the header — width follows the photo's real shape, so nothing gets squished.</p>`;
    case "home":
      return `<p class="eyebrow">ST. ANDREWS BAPTIST CHURCH</p>
        <h1 data-preview="hero_heading">${esc(c.hero_heading)}</h1>
        <p class="lead" data-preview="hero_sub">${esc(c.hero_sub)}</p>
        <div class="service-card"><strong>Sunday Worship</strong><span data-preview="service_time">${esc(c.service_time)}</span></div>`;
    case "about":
      return `${imgBox("church_photo", "CHURCH PHOTO")}
        <h2 style="margin-top:16px">Meet Our Pastor</h2>
        <p data-preview="pastor_note" data-multiline="true">${esc(c.pastor_note)}</p>
        <h2>Our History</h2>
        <p data-preview="history_note" data-multiline="true">${esc(c.history_note)}</p>
        <p data-preview="history_note_more" data-multiline="true" style="white-space:pre-line">${esc(c.history_note_more)}</p>
        <h2>Partner Ministries</h2>
        <p><b>Canadian Baptists of Atlantic Canada</b><br><span data-preview="partner1_desc" data-multiline="true">${esc(c.partner1_desc)}</span></p>
        <p><b>Canadian Baptist Ministries</b><br><span data-preview="partner2_desc" data-multiline="true">${esc(c.partner2_desc)}</span></p>
        <p><b>Crandall University</b><br><span data-preview="partner3_desc" data-multiline="true">${esc(c.partner3_desc)}</span></p>
        <p><b>Acadia Divinity College</b><br><span data-preview="partner4_desc" data-multiline="true">${esc(c.partner4_desc)}</span></p>
        <h2>What We Believe</h2>
        <p data-preview="what_we_believe" data-multiline="true">${esc(c.what_we_believe)}</p>
        <h2>Leadership</h2><p data-preview="leadership_note" data-multiline="true">${esc(c.leadership_note)}</p>
        <h2>Open Communion</h2><p data-preview="communion_note" data-multiline="true">${esc(c.communion_note)}</p>
        <h2>Sunday School</h2><p data-preview="sunday_school_note" data-multiline="true">${esc(c.sunday_school_note)}</p>`;
    case "sermons":
      return `<div class="video-placeholder featured" style="min-height:160px">▶</div>
        <div class="sermon-meta" style="margin-top:10px">
          <h2 data-preview="latest_title">${esc(c.latest_title)}</h2>
          <p><span data-preview="latest_speaker">${esc(c.latest_speaker)}</span> · <span data-preview="latest_passage">${esc(c.latest_passage)}</span></p>
        </div>
        <p class="field-hint">${c.youtube_id ? "A video is set — it'll replace the ▶ box above on the real page." : "No video set yet."}</p>`;
    case "events":
      return `<h1>Upcoming Events</h1><p data-preview="events_note" data-multiline="true">${esc(c.events_note)}</p>`;
    case "prayer":
      return `<h1>Prayer Request</h1><p data-preview="prayer_intro" data-multiline="true">${esc(c.prayer_intro)}</p>`;
    case "contact":
      return `<h2>Contact Us</h2>
        <p class="with-ico"><svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/></svg><span data-preview="address">${esc(c.address)}</span></p>
        <p class="with-ico"><svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6.5 3.5h3l1.5 4-2 1.5a12 12 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A17 17 0 0 1 4.5 5.7 2 2 0 0 1 6.5 3.5z"/></svg><span data-preview="phone">${esc(c.phone)}</span></p>
        <p class="with-ico"><svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg><span data-preview="email">${esc(c.email)}</span></p>`;
    case "giving":
      return `<h2>E-Transfer</h2><p data-preview="etransfer_note" data-multiline="true">${esc(c.etransfer_note)}</p>
        <h2 style="margin-top:16px">Tax Receipts</h2><p data-preview="tax_note" data-multiline="true">${esc(c.tax_note)}</p>`;
    default:
      return "<p>No preview available.</p>";
  }
}

document.addEventListener("sabc:session-ready", () => {

  if (window.location.protocol === "file:") {
    const banner = document.createElement("div");
    banner.className = "file-warning";
    banner.innerHTML = "You're opening this page directly as a file. Some browsers won't reliably save admin changes this way (photos, calendar entries, the log) — see README.md, \"Running this properly,\" for the easiest fix.";
    document.body.prepend(banner);
  }

  if (typeof cmsApplyToPage === "function") cmsApplyToPage(null); // just applies the global logo, if set

  /* ---------- Login page (2-step prototype) ---------- */
  const step1 = document.querySelector("#login-step-1");
  const stepMethod = document.querySelector("#login-step-method");
  const stepEmail = document.querySelector("#login-step-email");
  const stepTotpSetup = document.querySelector("#login-step-totp-setup");
  const step2 = document.querySelector("#login-step-2");
  if (step1 && stepMethod && stepEmail && step2) {
    let currentPassword = "";
    let chosenMethod = "email"; // "email" or "totp" — just changes the messaging, both call the same endpoints

    function showOnly(el) {
      [step1, stepMethod, stepEmail, stepTotpSetup, step2].forEach(s => s && s.classList.add("hidden-step"));
      el.classList.remove("hidden-step");
    }

    // Restore progress if the phone reloaded this tab while you were off
    // checking your email — skips straight to "enter your code" instead of
    // making you type your password again. Expires after 9 minutes to stay
    // just under the server's 10-minute code lifetime.
    (function restoreProgress() {
      try {
        const saved = JSON.parse(sessionStorage.getItem("sabc_login_progress") || "null");
        if (!saved || Date.now() - saved.ts > 9 * 60 * 1000) { sessionStorage.removeItem("sabc_login_progress"); return; }
        chosenMethod = saved.chosenMethod;
        document.querySelector("#who-email").value = saved.email;
        const codeBox = document.querySelector("#code-box");
        const resendWrap = document.querySelector("#resend-wrap");
        codeBox.innerHTML = chosenMethod === "totp"
          ? "Enter the current code from your authenticator app."
          : `A code was sent to <b>${saved.email}</b> a moment ago — enter it below, or request a new one if it's expired.`;
        resendWrap.style.display = chosenMethod === "totp" ? "none" : "";
        showOnly(step2);
        document.querySelector("#code-input").focus();
      } catch { sessionStorage.removeItem("sabc_login_progress"); }
    })();

    step1.addEventListener("submit", e => {
      e.preventDefault();
      currentPassword = document.querySelector("#password").value;
      document.querySelector("#password-message").textContent = "";
      showOnly(stepMethod);
    });

    document.querySelector("#back-to-password").addEventListener("click", () => { sessionStorage.removeItem("sabc_login_progress"); showOnly(step1); });
    const backFromCode = document.querySelector("#back-to-password-2");
    if (backFromCode) backFromCode.addEventListener("click", () => { sessionStorage.removeItem("sabc_login_progress"); showOnly(step1); });

    document.querySelector("#method-email").addEventListener("click", () => {
      chosenMethod = "email";
      showOnly(stepEmail);
      document.querySelector("#who-email").focus();
    });
    document.querySelector("#method-totp").addEventListener("click", () => {
      chosenMethod = "totp";
      showOnly(stepEmail);
      document.querySelector("#who-email").focus();
    });

    let requestInFlight = false;
    async function requestCode() {
      if (requestInFlight) return false; // already sending one — ignore a second trigger instead of sending two
      requestInFlight = true;
      const email = document.querySelector("#who-email").value.trim();
      const emailMsg = document.querySelector("#email-message");
      emailMsg.textContent = "";
      const stepEmailBtn = stepEmail.querySelector("button[type=submit]");
      const resendBtn = document.querySelector("#resend-code");
      if (stepEmailBtn) stepEmailBtn.disabled = true;
      if (resendBtn) resendBtn.disabled = true;
      try {
        const res = await fetch("/api/auth/password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ password: currentPassword, email, method: chosenMethod })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          emailMsg.className = "error";
          emailMsg.textContent = data.error || "Something went wrong — check your password and try again.";
          if ((data.error || "").toLowerCase().includes("password")) showOnly(step1);
          return false;
        }
        if (data.needsTotpSetup) {
          showOnly(stepTotpSetup);
          return false; // don't proceed to the code screen — they need to set one up first
        }
        const codeBox = document.querySelector("#code-box");
        const resendWrap = document.querySelector("#resend-wrap");
        if (chosenMethod === "totp") {
          codeBox.innerHTML = "Enter the current code from your authenticator app.";
          resendWrap.style.display = "none";
        } else if (data.emailed) {
          codeBox.innerHTML = `A code was just emailed to <b>${esc(email)}</b>. (Requesting a new one invalidates this one — only the newest code works.)`;
          resendWrap.style.display = "";
        } else {
          // The server no longer hands the code back to the browser — that
          // would have made the second step meaningless. If email can't
          // send, say so plainly instead of pretending it worked.
          codeBox.innerHTML = esc(data.error || "We couldn't send your code by email. Use your authenticator app if you've set one up, or ask an admin to check the church email settings.");
          resendWrap.style.display = "";
        }
        // Remember where we are — if the phone's browser reloads this tab
        // while you're off checking email (very common on mobile), coming
        // back should land on "enter your code," not force you to start
        // over. The code itself stays valid server-side either way.
        sessionStorage.setItem("sabc_login_progress", JSON.stringify({ email, chosenMethod, ts: Date.now() }));
        return true;
      } catch {
        emailMsg.className = "error";
        emailMsg.textContent = "Couldn't reach the server — is the backend running?";
        return false;
      } finally {
        requestInFlight = false;
        if (stepEmailBtn) stepEmailBtn.disabled = false;
        if (resendBtn) resendBtn.disabled = false;
      }
    }

    stepEmail.addEventListener("submit", async e => {
      e.preventDefault();
      if (await requestCode()) {
        showOnly(step2);
        document.querySelector("#code-input").focus();
      }
    });

    const resend = document.querySelector("#resend-code");
    if (resend) resend.addEventListener("click", requestCode);

    const setupTotpBtn = document.querySelector("#setup-totp-now-btn");
    if (setupTotpBtn) setupTotpBtn.addEventListener("click", async () => {
      const msg = document.querySelector("#totp-setup-message");
      const qrArea = document.querySelector("#login-totp-qr-area");
      msg.textContent = "";
      setupTotpBtn.disabled = true;
      try {
        const email = document.querySelector("#who-email").value.trim();
        const res = await fetch("/api/auth/setup-totp-for-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ password: currentPassword, email })
        });
        const data = await res.json();
        if (!data.ok) { msg.className = "error"; msg.textContent = data.error || "Couldn't set this up."; return; }
        qrArea.innerHTML = `
          <p>Scan this with your authenticator app, then come back and log in with the code it shows:</p>
          <img src="${safeUrl(data.qrCodePng)}" alt="QR code" style="max-width:220px;border-radius:8px">
          <p class="field-hint">Can't scan? Add manually with this key: <code>${data.secret}</code></p>
          <button type="button" class="button" id="totp-setup-done-btn" style="margin-top:14px">I've scanned it — enter my code</button>`;
        document.querySelector("#totp-setup-done-btn").addEventListener("click", () => {
          const codeBox = document.querySelector("#code-box");
          const resendWrap = document.querySelector("#resend-wrap");
          codeBox.innerHTML = "Enter the current code from your authenticator app.";
          resendWrap.style.display = "none";
          showOnly(step2);
          document.querySelector("#code-input").focus();
        });
      } catch {
        msg.className = "error";
        msg.textContent = "Couldn't reach the server.";
      } finally {
        setupTotpBtn.disabled = false;
      }
    });

    const backFromTotpSetup = document.querySelector("#back-from-totp-setup");
    if (backFromTotpSetup) backFromTotpSetup.addEventListener("click", () => {
      chosenMethod = "email";
      requestCode().then(ok => { if (ok) showOnly(step2); });
    });

    step2.addEventListener("submit", async e => {
      e.preventDefault();
      const entered = document.querySelector("#code-input").value.trim();
      const email = document.querySelector("#who-email").value.trim();
      const msg = document.querySelector("#login-message");
      try {
        const res = await fetch("/api/auth/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            email,
            code: entered,
            // Unticked by default: the session then lives only until the
            // browser is fully closed, which is what you want on the
            // shared church computer.
            remember: !!(document.querySelector("#remember-me") || {}).checked
          })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          msg.className = "error";
          msg.textContent = data.error || "That code doesn't match. Double check and try again.";
          return;
        }
        sessionStorage.removeItem("sabc_login_progress");
        window.__adminSession = { loggedIn: true, name: data.name, email: data.email, access: data.access };
        const returnTo = localStorage.getItem("sabc_return_to");
        if (returnTo) { localStorage.removeItem("sabc_return_to"); window.location.href = returnTo; }
        else window.location.href = "dashboard.html";
      } catch (err) {
        msg.className = "error";
        msg.textContent = "Couldn't reach the server — is the backend running?";
      }
    });
  }

  /* ---------- Dashboard page picker ---------- */
  const pageButtons = document.querySelectorAll("[data-goto-page]");
  if (pageButtons.length) {
    requireLogin();
    const me = cmsGetCurrentAdmin();
    const welcomeEl = document.querySelector("#welcome-heading");
    if (welcomeEl) {
      welcomeEl.textContent = (() => {
        const rawName = me ? (me.name || me.email || "Admin") : "Admin";
        const firstWord = rawName.trim().split(/\s+/)[0];
        const firstName = firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
        const hour = new Date().getHours();
        const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
        return `${greeting}, ${firstName}`;
      })();
    }
    // If this person is still on the shared church password, invite them
    // to set one of their own — once, where they'll actually see it.
    (async () => {
      try {
        const res = await fetch("/api/auth/session", { credentials: "same-origin" });
        if (!res.ok) return;
        const sess = await res.json();
        if (!sess.loggedIn || sess.hasOwnPassword) return;
        const notice = document.querySelector(".notice");
        if (!notice) return;
        const banner = document.createElement("div");
        banner.className = "notice notice-action";
        banner.innerHTML = `<b>You're using the shared church password.</b> <a class="text-link" href="settings.html">Set your own &rarr;</a>`;
        notice.parentNode.insertBefore(banner, notice);
      } catch {}
    })();

    // Show which build the Pi is actually running, so "did my update land?"
    // is something you can check instead of guess.
    (async () => {
      try {
        const res = await fetch("/api/version", { credentials: "same-origin" });
        if (!res.ok) return;
        const { version } = await res.json();
        const strip = document.querySelector(".visitor-inline");
        if (strip && version) {
          const tag = document.createElement("span");
          tag.className = "visitor-inline-num build-tag";
          tag.title = "Which version of the site this Pi is running";
          tag.textContent = "build " + version;
          strip.appendChild(tag);
        }
      } catch {}
    })();

    pageButtons.forEach(btn => {
      btn.addEventListener("click", () => {
        window.location.href = "edit.html?page=" + btn.getAttribute("data-goto-page");
      });
    });

    // Tiles that open their own admin page. These used inline onclick
    // attributes, which the Content Security Policy blocks — inline script
    // is exactly what the policy exists to stop, and the browser can't tell
    // ours apart from an attacker's. Wired up here instead.
    document.querySelectorAll("[data-goto]").forEach(btn => {
      btn.addEventListener("click", () => {
        window.location.href = btn.getAttribute("data-goto");
      });
    });

    // Hide dashboard tiles the current admin shouldn't have access to.
    // Full Admin sees everything. Can Edit sees everything except Admin
    // Users and Prayer Requests (so an editor can't grant themselves
    // Full Admin). View Only sees only Church Calendar and Gallery
    // (those two tiles are simply left with no data-min-access at all).
    const RANK = { "View Only": 0, "Can Edit": 1, "Full Admin": 2 };
    const myRank = RANK[(me && me.access) || "Full Admin"] ?? 2;
    // Not just the tiles: anything on an admin page can carry
    // data-min-access and be hidden the same way (the assistant panel
    // does). The server still enforces every level on its own — this
    // only keeps people from being shown controls they can't use.
    document.querySelectorAll("[data-min-access]").forEach(el => {
      const required = RANK[el.dataset.minAccess] ?? 0;
      if (myRank < required) el.style.display = "none";
    });
  }
  const logoutBtn = document.querySelector("#logout");
  if (logoutBtn) logoutBtn.addEventListener("click", e => {
    e.preventDefault();
    fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
    window.location.href = "login.html";
  });

  /* ---------- Edit page ---------- */
  const editRoot = document.querySelector("#edit-root");
  if (editRoot) {
    requireLogin();
    const params = new URLSearchParams(window.location.search);
    const pageKey = params.get("page");
    const schema = CMS_SCHEMA[pageKey];
    const titleEl = document.querySelector("#edit-title");

    if (!schema) {
      editRoot.innerHTML = "<p>Unknown page. <a href='dashboard.html'>Go back</a>.</p>";
    } else {
      if (titleEl) titleEl.textContent = "Edit: " + schema.label;
      const current = cmsGetPage(pageKey);

      let formHtml = "<form id='edit-form'>";

      schema.images.forEach(img => {
        const preview = current[img.id]
          ? `<img src="${safeUrl(current[img.id])}" alt="">`
          : `<span>Click to add photo</span>`;
        formHtml += `
          <div class="edit-field">
            <label>${img.label}</label>
            <p class="field-hint">${img.hint || ""}</p>
            <label class="image-upload-slot" for="img_${img.id}">${preview}</label>
            <input type="file" accept="image/*" id="img_${img.id}" data-image-id="${img.id}" style="display:none">
            ${current[img.id] ? `<button type="button" class="text-btn" data-clear-image="${img.id}" data-allow-view-only style="font-size:13px;margin-top:6px">Remove this photo</button>` : ""}`;
        if (img.sizable) {
          const minH = img.sizeMin ?? 150, maxH = img.sizeMax ?? 500, defH = current[img.id + "_h"] || img.sizeDefault || 300;
          formHtml += `
            <div class="size-field">
              <label for="size_${img.id}">Photo height <span class="size-readout" id="size_readout_${img.id}">${defH}px</span></label>
              <p class="field-hint">This box above stays the same size for easy cropping — the slider changes the *actual* size shown on the real page. Watch the Live Preview on the right to see the true result.</p>
              <input type="range" min="${minH}" max="${maxH}" step="2" id="size_${img.id}" data-size-id="${img.id}" value="${defH}">
            </div>`;
          if (img.positionable !== false) {
            formHtml += `
            <div class="size-field">
              <label for="pos_${img.id}">Focus point <span class="size-readout" id="pos_readout_${img.id}">${current[img.id + "_pos"] < 34 ? "top" : current[img.id + "_pos"] > 66 ? "bottom" : "center"}</span></label>
              <p class="field-hint">Drag left to show more of the top of the photo, right to show more of the bottom.</p>
              <input type="range" min="0" max="100" step="1" id="pos_${img.id}" data-pos-id="${img.id}" value="${current[img.id + "_pos"]}">
            </div>`;
          }
        }
        formHtml += `</div>`;
      });

      schema.fields.forEach(f => {
        const val = (current[f.id] || "").toString();
        formHtml += `<div class="edit-field"><label for="f_${f.id}">${f.label}</label>`;
        formHtml += f.type === "textarea"
          // esc() on both: without it, saved text containing "</textarea>"
          // (or a quote, in the input case) would break out of the field
          // and the rest would be parsed as real HTML.
          ? `<textarea id="f_${f.id}" data-field-id="${f.id}" rows="4">${esc(val)}</textarea>`
          : `<input id="f_${f.id}" data-field-id="${f.id}" type="text" value="${esc(val)}">`;
        formHtml += `</div>`;
      });

      formHtml += `
        <div class="edit-actions">
          <a class="button button-light" href="dashboard.html">← Back without saving</a>
          <button type="submit" class="button" data-allow-view-only>Apply Changes</button>
        </div>
      </form>`;

      editRoot.innerHTML = `
        <div class="edit-split">
          <div class="edit-col" id="edit-col"><h3>Edit</h3>${formHtml}</div>
          <div class="preview-col"><h3>Live Preview</h3><div class="preview-frame" id="preview-frame">${previewTemplate(pageKey, current)}</div></div>
        </div>`;
      cmsApplyViewOnlyLock(document.querySelector("#edit-col"));

      function refreshPreview(id, value) {
        document.querySelectorAll(`#preview-frame [data-preview="${id}"]`).forEach(el => el.textContent = value);
      }
      function refreshPreviewImage(id, dataUrl, height, pos) {
        document.querySelectorAll(`#preview-frame [data-preview-image="${id}"]`).forEach(el => {
          if (id === "logo") {
            el.style.height = height + "px";
            el.style.width = "auto";
            el.innerHTML = `<img src="${safeUrl(dataUrl)}" alt="" style="height:100%;width:auto;max-width:280px;display:block;object-fit:contain">`;
          } else {
            el.style.height = (height || 300) + "px";
            el.innerHTML = `<img src="${safeUrl(dataUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;object-position:50% ${num(pos, 50, 0, 100)}%">`;
          }
        });
      }
      function currentPos(id) {
        const range = editRoot.querySelector(`[data-pos-id="${id}"]`);
        return range ? range.value : (current[id + "_pos"] ?? 50);
      }
      function currentSize(id) {
        const range = editRoot.querySelector(`[data-size-id="${id}"]`);
        return range ? range.value : (current[id + "_h"] || 300);
      }

      // Live text updates as you type
      editRoot.querySelectorAll("[data-field-id]").forEach(input => {
        input.addEventListener("input", () => refreshPreview(input.dataset.fieldId, input.value));
      });

      // Live size updates
      editRoot.querySelectorAll("[data-size-id]").forEach(range => {
        range.addEventListener("input", () => {
          const id = range.dataset.sizeId;
          document.querySelector(`#size_readout_${id}`).textContent = range.value + "px";
          const imgInput = editRoot.querySelector(`[data-image-id="${id}"]`);
          const src = imgInput.dataset.value || current[id];
          if (src) refreshPreviewImage(id, src, range.value, currentPos(id));
        });
      });

      // Live focus-point updates
      editRoot.querySelectorAll("[data-pos-id]").forEach(range => {
        range.addEventListener("input", () => {
          const id = range.dataset.posId;
          const label = range.value < 34 ? "top" : range.value > 66 ? "bottom" : "center";
          document.querySelector(`#pos_readout_${id}`).textContent = label;
          const imgInput = editRoot.querySelector(`[data-image-id="${id}"]`);
          const src = imgInput.dataset.value || current[id];
          if (src) refreshPreviewImage(id, src, currentSize(id), range.value);
        });
      });

      // Image previews + storage as a compressed photo (keeps localStorage small
      // enough that a couple of full-size phone photos won't silently fail to save)
      editRoot.querySelectorAll("input[type=file]").forEach(input => {
        input.addEventListener("change", () => {
          const file = input.files[0];
          if (!file) return;
          compressImage(file, 1000, 0.75).then(dataUrl => {
            const slot = input.previousElementSibling;
            slot.innerHTML = `<img src="${safeUrl(dataUrl)}" alt="">`;
            input.dataset.value = dataUrl;
            delete input.dataset.cleared;
            refreshPreviewImage(input.dataset.imageId, dataUrl, currentSize(input.dataset.imageId), currentPos(input.dataset.imageId));
          }).catch(err => alert("Couldn't process that photo: " + err.message));
        });
      });

      editRoot.querySelectorAll("[data-clear-image]").forEach(btn => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.clearImage;
          const input = editRoot.querySelector(`[data-image-id="${id}"]`);
          input.dataset.cleared = "true";
          delete input.dataset.value;
          input.previousElementSibling.innerHTML = "<span>Click to add photo</span>";
          const frame = document.querySelector(`#preview-frame [data-preview-image="${id}"]`);
          if (frame) frame.innerHTML = id === "global" || id === "logo" ? "LOGO" : "";
          btn.remove();
        });
      });

      document.querySelector("#edit-form").addEventListener("submit", e => {
        e.preventDefault();
        document.querySelector("#confirm-modal").classList.add("open");
      });

      document.querySelector("#confirm-yes").addEventListener("click", async () => {
        const data = {};
        editRoot.querySelectorAll("[data-field-id]").forEach(el => { data[el.dataset.fieldId] = el.value; });
        editRoot.querySelectorAll("[data-image-id]").forEach(el => {
          if (el.dataset.cleared === "true") data[el.dataset.imageId] = null;
          else if (el.dataset.value) data[el.dataset.imageId] = el.dataset.value;
        });
        editRoot.querySelectorAll("[data-size-id]").forEach(el => { data[el.dataset.sizeId + "_h"] = el.value; });
        editRoot.querySelectorAll("[data-pos-id]").forEach(el => { data[el.dataset.posId + "_pos"] = el.value; });
        const confirmYesBtn = document.querySelector("#confirm-yes");
        confirmYesBtn.disabled = true;
        confirmYesBtn.textContent = "Saving…";
        const result = await cmsSavePage(pageKey, data);
        document.querySelector("#confirm-modal").classList.remove("open");
        confirmYesBtn.disabled = false;
        confirmYesBtn.textContent = "Yes, Apply Changes";
        if (!result.ok) {
          alert("This didn't save — the browser's storage is full (usually from too many/too-large photos). Try a smaller photo, or remove an existing one first, then try again.");
          return;
        }
        window.location.href = "dashboard.html?updated=" + encodeURIComponent(schema.label);
      });
      document.querySelector("#confirm-no").addEventListener("click", () => {
        document.querySelector("#confirm-modal").classList.remove("open");
      });
    }
  }

  /* ---------- "Updated!" toast on the dashboard ---------- */
  const params = new URLSearchParams(window.location.search);
  const updated = params.get("updated");
  if (updated) {
    const toast = document.querySelector("#updated-toast");
    if (toast) {
      toast.textContent = updated + " updated — the live pages now reflect your change.";
      toast.classList.add("show");
    }
  }
});

/* Visitor numbers on the dashboard. Counts are gathered without storing
   anything identifying — see the note in backend/app.py. */
document.addEventListener("sabc:session-ready", async () => {
  const box = document.querySelector("#visitor-stats");
  if (!box) return;
  try {
    const res = await fetch("/api/visits", { credentials: "same-origin" });
    if (!res.ok) return;
    const d = await res.json();
    if (!d.ok) return;
    const peak = Math.max(1, ...d.recent.map(r => r.visitors));
    box.innerHTML = `
      <span class="visitor-inline-num"><strong>${d.today.visitors}</strong> today</span>
      <span class="visitor-inline-num"><strong>${d.today.views}</strong> views</span>
      <span class="visitor-inline-num"><strong>${d.week.visitors}</strong> this week</span>
      <span class="visitor-inline-num"><strong>${d.month.visitors}</strong> this month</span>
      <div class="visitor-chart" title="Visitors per day, last 14 days">
        ${d.recent.map(r => `<span style="height:${Math.round((r.visitors / peak) * 100)}%" title="${r.date}: ${r.visitors} visitors, ${r.views} views"></span>`).join("")}
      </div>
      <p class="field-hint">Last 14 days. Search engines and bots aren't counted, and no personal information is stored.</p>`;
    box.hidden = false;
  } catch {}
});

/* ========================= THE ASSISTANT (admin side) =========================
   Lives here rather than in features.js because the dashboard deliberately
   doesn't load that file — it's 113KB and the dashboard needs almost none
   of it. This panel is a few KB instead.

   Type what you want changed; it comes back with a before-and-after and
   waits. Nothing is written until someone reads the diff and clicks Apply.

   The apply step goes through the ordinary /api/store route, which is where
   the access-level check lives. So the assistant has no powers of its own:
   if the server refuses, the refusal is shown rather than swallowed. A save
   that silently does nothing is worse than an error. */
function initAssistant() {
  const panel = document.querySelector("#assist-panel");
  if (!panel) return;

  const input = document.querySelector("#assist-input");
  const go = document.querySelector("#assist-go");
  const statusEl = document.querySelector("#assist-status");
  const out = document.querySelector("#assist-proposal");

  // features.js has loadJSON for this; the dashboard doesn't load it.
  const fromStore = (key, fallback) => {
    const v = window.__serverStore ? window.__serverStore[key] : undefined;
    if (v && typeof v === "object" && !Array.isArray(v) && "error" in v) return fallback;
    return v ?? fallback;
  };

  // Only show the panel if the Pi has an API key configured.
  fetch("/api/ai/status", { credentials: "same-origin" })
    .then(r => r.json())
    .then(s => { if (s && s.enabled) panel.hidden = false; })
    .catch(() => {});

  function say(msg) { statusEl.textContent = msg || ""; }

  async function applyStore(key, value) {
    const res = await fetch(`/api/store/${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(value)
    });
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `The server refused the change (${res.status}).` };
    }
    window.__serverStore[key] = value;
    return { ok: true };
  }

  function renderProposal(plan) {
    if (plan.kind === "none") {
      out.innerHTML = `<div class="assist-proposal"><h4>No change made</h4>
        <p class="assist-explain">${esc(plan.explain)}</p></div>`;
      return;
    }
    const diff = (plan.changes || []).map(c => `
      <div class="assist-diff-item">
        <div class="assist-diff-field">${esc(c.field)}</div>
        <div class="assist-before">${esc(c.old)}</div>
        <div class="assist-after">${esc(c.new)}</div>
      </div>`).join("");
    out.innerHTML = `
      <div class="assist-proposal">
        <h4>Suggested change</h4>
        <p class="assist-explain">${esc(plan.explain)}</p>
        <div class="assist-diff">${diff}</div>
        <div class="assist-actions">
          <button class="button" id="assist-apply" type="button">Apply this change</button>
          <button class="button button-light" id="assist-discard" type="button">Discard</button>
          <span class="assist-status" id="assist-apply-status"></span>
        </div>
      </div>`;

    const applyStatus = out.querySelector("#assist-apply-status");
    out.querySelector("#assist-discard").addEventListener("click", () => {
      out.innerHTML = "";
      say("Discarded — nothing was changed.");
    });

    out.querySelector("#assist-apply").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      applyStatus.textContent = "Saving…";
      const a = plan.apply || {};
      let result;

      if (a.op === "merge_page_fields") {
        const all = fromStore("sabc_content", {});
        const merged = { ...all, [a.page]: { ...(all[a.page] || {}), ...a.fields } };
        result = await applyStore("sabc_content", merged);
        if (result.ok && typeof cmsLogChange === "function") {
          cmsLogChange("Assistant · " + a.page, plan.changes);
        }
      } else if (a.op === "add_event") {
        const events = fromStore("sabc_events", {});
        const day = (events[a.date] || []).slice();
        day.push(a.event);
        result = await applyStore("sabc_events", { ...events, [a.date]: day });
        if (result.ok && typeof cmsLogChange === "function") {
          cmsLogChange("Assistant · Events", plan.changes);
        }
      } else {
        result = { ok: false, error: "I don't know how to apply that." };
      }

      if (result.ok) {
        out.innerHTML = `<div class="assist-proposal"><h4>Applied</h4>
          <p class="assist-explain">The change is live, and it's in the Change
          Log if you want to undo it.</p></div>`;
        input.value = "";
        say("");
      } else {
        btn.disabled = false;
        applyStatus.textContent = result.error;
      }
    });
  }

  go.addEventListener("click", async () => {
    const asked = input.value.trim();
    if (!asked) { input.focus(); return; }
    go.disabled = true;
    out.innerHTML = "";
    say("Working it out…");
    try {
      const res = await fetch("/api/ai/propose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ request: asked })
      });
      const data = await res.json();
      if (data.ok) { say(""); renderProposal(data); }
      else if (data.off) { panel.hidden = true; }
      else { say(data.error || "Something went wrong — nothing was changed."); }
    } catch {
      say("Couldn't reach the server — nothing was changed.");
    } finally {
      go.disabled = false;
    }
  });
}

document.addEventListener("sabc:session-ready", initAssistant);
