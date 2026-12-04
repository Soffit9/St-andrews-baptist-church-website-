/* ---------------------------------------------------------------------
   Extra admin tools — all backed by real shared server storage now
   (window.__serverStore, populated in content.js before any of this
   runs). loadJSON/saveJSON below keep their old localStorage-style
   signatures on purpose, so nothing else in this file needed rewriting:
   - Sunday roles calendar   (sabc_schedule, sabc_roster)
   - Who's Who directory      (sabc_whoswho)
   - Admin user list          (sabc_admin_users, its own dedicated /api/admins)
   - Change log                (sabc_audit_log, via content.js)
--------------------------------------------------------------------- */

const DEFAULT_SCHEDULE_ROLES = ["Opening Prayer", "Worship / Singing", "Offering", "Sound", "Slides / Projection", "Greeting / Doors"];
function getScheduleRoles() { return loadJSON("sabc_schedule_roles", DEFAULT_SCHEDULE_ROLES); }

function loadJSON(key, fallback) {
  const v = window.__serverStore ? window.__serverStore[key] : undefined;
  if (v && typeof v === "object" && !Array.isArray(v) && "error" in v) return fallback; // access denied for this key — treat as empty rather than crash a page
  return v ?? fallback;
}
function saveJSON(key, value) {
  if (!window.__serverStore) return Promise.resolve(false);
  window.__serverStore[key] = value;
  return serverStoreSave(key, value).then(() => true);
}
// Local calendar date (not UTC) — matches the fix in app.js. Using
// toISOString() here was quietly excluding "today's" events from the
// upcoming list in the evening, since UTC had already rolled to tomorrow.
function isoDate(d) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function uid() { return Math.random().toString(36).slice(2, 9); }

document.addEventListener("sabc:session-ready", () => {
  if (document.querySelector("#cal-grid")) initCalendar();
  if (document.querySelector("#events-cal-grid")) initEventsAdmin();
  if (document.querySelector("#home-events")) renderUpcomingEvents("#home-events", 3);
  if (document.querySelector("#events-list-root")) renderUpcomingEvents("#events-list-root");
  if (document.querySelector("#whoswho-admin-root")) initWhoswhoAdmin();
  if (document.querySelector("#whoswho-public-root")) initWhoswhoPublic();
  if (document.querySelector("#admins-root")) initAdmins();
  if (document.querySelector("#log-root")) initLog();
  if (document.querySelector("#sermon-archive-admin-root")) initSermonArchiveAdmin();
  if (document.querySelector("#sermon-archive-root")) renderSermonArchivePublic();
  if (document.querySelector("#hero-bg-a")) initHeroRotation();
  if (document.querySelector("#hero-photos-admin-root")) initHeroPhotosAdmin();
  if (document.querySelector("#gallery-admin-root")) initGalleryAdmin();
  if (document.querySelector("#gallery-public-root")) renderGalleryPublic();
  if (document.querySelector("#prayer-requests-admin-root")) initPrayerRequestsAdmin();
  if (document.querySelector("#settings-admin-root")) initSettingsAdmin();
  if (document.querySelector("#help-search")) initHelpSearch();
  if (document.querySelector("#videos-admin-root")) initVideosAdmin();
  if (document.querySelector("#newsletter-admin-root")) initNewsletterAdmin();
  if (document.querySelector("#newsletter-public-root")) renderNewsletterPublic();
  if (document.querySelector("#ministries-root")) renderMinistriesPublic();
  if (document.querySelector("#ministries-admin-root")) initMinistriesAdmin();
});

/* ============================= CALENDAR ============================= */
function initCalendar() {
  requireLogin();
  const monthLabel = document.querySelector("#cal-month-label");
  const grid = document.querySelector("#cal-grid");
  const roster = document.querySelector("#roster-bar");
  const rolesBar = document.querySelector("#roles-bar");
  const panel = document.querySelector("#role-panel");
  let view = new Date(); view.setDate(1);
  let selected = null;

  function renderRolesBar() {
    if (!rolesBar) return;
    const roles = getScheduleRoles();
    rolesBar.innerHTML = roles.map(r =>
      `<span class="roster-chip">${esc(r)} <button data-remove-role="${esc(r)}" type="button">×</button></span>`
    ).join("") + `
      <input type="text" id="new-role-name" placeholder="Add a role (e.g. Nursery)" style="padding:6px 10px;border:1px solid #b9c5d3;border-radius:20px">
      <button class="button" id="add-role-name" type="button" style="padding:6px 14px">+ Add Role</button>`;
    rolesBar.querySelectorAll("[data-remove-role]").forEach(btn => btn.addEventListener("click", () => {
      const roles = getScheduleRoles().filter(r => r !== btn.dataset.removeRole);
      saveJSON("sabc_schedule_roles", roles);
      renderRolesBar();
      if (selected) renderPanel();
    }));
    rolesBar.querySelector("#add-role-name").addEventListener("click", () => {
      const input = rolesBar.querySelector("#new-role-name");
      const val = input.value.trim();
      if (!val) return;
      const roles = getScheduleRoles();
      if (!roles.includes(val)) { roles.push(val); saveJSON("sabc_schedule_roles", roles); }
      renderRolesBar();
      if (selected) renderPanel();
    });
    cmsApplyViewOnlyLock(rolesBar);
  }

  function renderRoster() {
    const names = loadJSON("sabc_roster", []);
    roster.innerHTML = names.map(n =>
      `<span class="roster-chip">${esc(n)} <button data-remove-name="${esc(n)}" type="button">×</button></span>`
    ).join("") + `
      <input type="text" id="new-roster-name" placeholder="Add a volunteer's name" style="padding:6px 10px;border:1px solid #b9c5d3;border-radius:20px">
      <button class="button" id="add-roster-name" type="button" style="padding:6px 14px">+ Add</button>`;
    roster.querySelectorAll("[data-remove-name]").forEach(btn => btn.addEventListener("click", () => {
      const names = loadJSON("sabc_roster", []).filter(n => n !== btn.dataset.removeName);
      saveJSON("sabc_roster", names);
      renderRoster(); renderNameOptions();
    }));
    document.querySelector("#add-roster-name").addEventListener("click", () => {
      const input = roster.querySelector("#new-roster-name");
      const val = input.value.trim();
      if (!val) return;
      const names = loadJSON("sabc_roster", []);
      if (!names.includes(val)) { names.push(val); saveJSON("sabc_roster", names); }
      renderRoster(); renderNameOptions();
    });
    cmsApplyViewOnlyLock(roster);
  }

  function renderNameOptions() {
    const dl = document.querySelector("#roster-datalist");
    if (!dl) return;
    dl.innerHTML = loadJSON("sabc_roster", []).map(n => `<option value="${esc(n)}">`).join("");
  }

  function renderGrid() {
    const schedule = loadJSON("sabc_schedule", {});
    monthLabel.textContent = view.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const firstDow = view.getDay();
    const daysIn = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
    let html = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => `<div class="cal-dow">${d}</div>`).join("");
    for (let i = 0; i < firstDow; i++) html += `<div class="cal-day empty"></div>`;
    for (let day = 1; day <= daysIn; day++) {
      const d = new Date(view.getFullYear(), view.getMonth(), day);
      const iso = isoDate(d);
      const isSunday = d.getDay() === 0;
      const hasData = !!schedule[iso];
      html += `<div class="cal-day clickable${isSunday ? " sunday" : ""}${hasData ? " has-data" : ""}${selected === iso ? " selected" : ""}"
                    data-date="${iso}">${day}</div>`;
    }
    grid.innerHTML = html;
    grid.querySelectorAll("[data-date]").forEach(el => el.addEventListener("click", () => {
      selected = el.dataset.date;
      renderGrid();
      renderPanel();
    }));
  }

  function renderPanel() {
    if (!selected) { panel.innerHTML = "<p class='field-hint'>Click a day above to fill in who's doing what.</p>"; return; }
    const schedule = loadJSON("sabc_schedule", {});
    const entry = schedule[selected] || {};
    const activeRoles = Object.keys(entry); // only roles explicitly added to THIS day
    const catalog = getScheduleRoles();
    const availableToAdd = catalog.filter(r => !activeRoles.includes(r));
    const niceDate = new Date(selected + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

    let html = `<h3>${niceDate}</h3>`;
    if (!activeRoles.length) {
      html += `<p class="field-hint">No roles added to this day yet. Pick one below to get started.</p>`;
    }
    activeRoles.forEach(role => {
      const cur = entry[role] || { name: "", status: "" };
      html += `
        <div class="role-row">
          <div>
            <label>${esc(role)}</label>
            <input type="text" list="roster-datalist" data-role="${esc(role)}" data-kind="name" value="${esc(cur.name)}" placeholder="Who's doing this?">
          </div>
          <select data-role="${role}" data-kind="status">
            <option value="" ${cur.status === "" ? "selected" : ""}>Unconfirmed</option>
            <option value="yes" ${cur.status === "yes" ? "selected" : ""}>Yes, confirmed</option>
            <option value="no" ${cur.status === "no" ? "selected" : ""}>No / can't make it</option>
          </select>
          <button type="button" data-remove-day-role="${esc(role)}" title="Remove this role from this day" style="background:none;border:0;color:#a62929;font-weight:800;cursor:pointer" aria-label="Remove">&times;</button>
        </div>`;
    });
    html += `<datalist id="roster-datalist"></datalist>`;
    if (availableToAdd.length) {
      html += `
        <div class="role-row" style="grid-template-columns:1fr auto">
          <select id="add-role-to-day"><option value="">+ Add a role to this day…</option>${availableToAdd.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}</select>
          <button type="button" id="add-role-to-day-btn" class="button button-light">Add</button>
        </div>`;
    } else {
      html += `<p class="field-hint">Every role in your catalog is already added to this day. Add more role types above if you need another.</p>`;
    }
    html += `<div class="edit-actions"><span></span><button class="button" id="save-schedule" type="button">Apply Changes</button></div>`;
    panel.innerHTML = html;
    renderNameOptions();
    cmsApplyViewOnlyLock(panel);

    panel.querySelectorAll("[data-remove-day-role]").forEach(btn => btn.addEventListener("click", () => {
      const schedule = loadJSON("sabc_schedule", {});
      if (schedule[selected]) { delete schedule[selected][btn.dataset.removeDayRole]; saveJSON("sabc_schedule", schedule); }
      renderPanel();
      renderGrid();
    }));
    const addBtn = panel.querySelector("#add-role-to-day-btn");
    if (addBtn) addBtn.addEventListener("click", () => {
      const roleToAdd = panel.querySelector("#add-role-to-day").value;
      if (!roleToAdd) return;
      const schedule = loadJSON("sabc_schedule", {});
      if (!schedule[selected]) schedule[selected] = {};
      schedule[selected][roleToAdd] = { name: "", status: "" };
      saveJSON("sabc_schedule", schedule);
      renderPanel();
    });

    const saveBtn = document.querySelector("#save-schedule");
    if (saveBtn) saveBtn.addEventListener("click", () => {
      const newEntry = {};
      activeRoles.forEach(role => {
        const name = panel.querySelector(`[data-role="${role}"][data-kind="name"]`).value;
        const status = panel.querySelector(`[data-role="${role}"][data-kind="status"]`).value;
        newEntry[role] = { name, status };
      });
      const schedule = loadJSON("sabc_schedule", {});
      const before = schedule[selected] || {};
      schedule[selected] = newEntry;
      saveJSON("sabc_schedule", schedule);
      cmsLogRawChange("Church Calendar — " + niceDate, "sabc_schedule", selected, before, newEntry);
      renderGrid();
      const toast = document.querySelector("#cal-toast");
      if (toast) { toast.textContent = "Saved for " + niceDate; toast.classList.add("show"); setTimeout(() => toast.classList.remove("show"), 2500); }
    });
  }

  document.querySelector("#cal-prev").addEventListener("click", () => { view.setMonth(view.getMonth() - 1); renderGrid(); });
  document.querySelector("#cal-next").addEventListener("click", () => { view.setMonth(view.getMonth() + 1); renderGrid(); });

  renderRolesBar();
  renderRoster();
  renderGrid();
  renderPanel();
}

/* ============================= EVENTS (admin) ============================= */
function initEventsAdmin() {
  requireLogin();
  const monthLabel = document.querySelector("#events-cal-month-label");
  const grid = document.querySelector("#events-cal-grid");
  const panel = document.querySelector("#events-panel");
  let view = new Date(); view.setDate(1);
  let selected = null;

  function renderGrid() {
    const events = loadJSON("sabc_events", {});
    monthLabel.textContent = view.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const firstDow = view.getDay();
    const daysIn = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
    let html = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => `<div class="cal-dow">${d}</div>`).join("");
    for (let i = 0; i < firstDow; i++) html += `<div class="cal-day empty"></div>`;
    for (let day = 1; day <= daysIn; day++) {
      const d = new Date(view.getFullYear(), view.getMonth(), day);
      const iso = isoDate(d);
      const count = (events[iso] || []).length;
      html += `<div class="cal-day clickable${count ? " has-data" : ""}${selected === iso ? " selected" : ""}" data-date="${iso}">
        ${day}${count ? `<div style="font-size:10px;color:var(--blue);font-weight:800">${count} event${count > 1 ? "s" : ""}</div>` : ""}
      </div>`;
    }
    grid.innerHTML = html;
    grid.querySelectorAll("[data-date]").forEach(el => el.addEventListener("click", () => {
      selected = el.dataset.date; renderGrid(); renderPanel();
    }));
  }

  function renderPanel() {
    if (!selected) { panel.innerHTML = "<p class='field-hint'>Click a day above to add or edit events for that date.</p>"; return; }
    const events = loadJSON("sabc_events", {});
    const dayEvents = events[selected] || [];
    const niceDate = new Date(selected + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    let html = `<h3>${niceDate}</h3><div id="events-list">`;
    dayEvents.forEach(ev => {
      html += `
        <div class="role-row" data-event-id="${ev.id}" style="grid-template-columns:1fr auto">
          <div>
            <label>Event Title</label>
            <input type="text" data-ev="title" value="${esc(ev.title)}" placeholder="e.g. Youth Group Night">
            <label style="margin-top:8px">Time</label>
            <input type="text" data-ev="time" value="${esc(ev.time)}" placeholder="e.g. 6:30 PM">
            <label style="margin-top:8px">Description</label>
            <input type="text" data-ev="description" value="${esc(ev.description)}" placeholder="Short description">
            <label style="margin-top:8px">Poster / Flyer <span style="font-weight:400;color:var(--muted)">(optional — image or PDF)</span></label>
            ${ev.file ? `<p class="field-hint">${esc(ev.fileName) || "Attached file"} — <button type="button" class="text-btn" data-remove-file="${ev.id}">remove</button></p>` : `<input type="file" accept="image/*,application/pdf" data-event-file="${ev.id}">`}
          </div>
          <button type="button" class="text-btn" data-remove-event="${ev.id}" style="color:#a62929;align-self:start">Remove</button>
        </div>`;
    });
    html += `</div>
      <button class="button button-light" id="add-event" type="button">+ Add Another Event This Day</button>
      <div class="edit-actions"><span></span><button class="button" id="save-events" type="button">Apply Changes</button></div>`;
    panel.innerHTML = html;
    cmsApplyViewOnlyLock(panel);

    panel.querySelector("#add-event").addEventListener("click", () => {
      const events = loadJSON("sabc_events", {});
      if (!events[selected]) events[selected] = [];
      events[selected].push({ id: uid(), title: "", time: "", description: "" });
      saveJSON("sabc_events", events);
      renderGrid(); renderPanel();
    });
    panel.querySelectorAll("[data-remove-event]").forEach(btn => btn.addEventListener("click", () => {
      const events = loadJSON("sabc_events", {});
      events[selected] = (events[selected] || []).filter(e => e.id !== btn.dataset.removeEvent);
      if (!events[selected].length) delete events[selected];
      saveJSON("sabc_events", events);
      renderGrid(); renderPanel();
    }));
    panel.querySelectorAll("[data-event-file]").forEach(input => input.addEventListener("change", () => {
      const file = input.files[0];
      if (!file) return;
      if (file.size > 8 * 1024 * 1024) { alert("That file's a bit large — try one under 8MB."); return; }
      const reader = new FileReader();
      reader.onload = () => {
        const events = loadJSON("sabc_events", {});
        const ev = (events[selected] || []).find(e => e.id === input.dataset.eventFile);
        if (ev) { ev.file = reader.result; ev.fileName = file.name; saveJSON("sabc_events", events); renderPanel(); }
      };
      reader.readAsDataURL(file);
    }));
    panel.querySelectorAll("[data-remove-file]").forEach(btn => btn.addEventListener("click", () => {
      const events = loadJSON("sabc_events", {});
      const ev = (events[selected] || []).find(e => e.id === btn.dataset.removeFile);
      if (ev) { delete ev.file; delete ev.fileName; saveJSON("sabc_events", events); renderPanel(); }
    }));
    const saveBtn = panel.querySelector("#save-events");
    if (saveBtn) saveBtn.addEventListener("click", () => {
      const events = loadJSON("sabc_events", {});
      const before = events[selected] || [];
      const rows = panel.querySelectorAll("[data-event-id]");
      const updated = [...rows].map(row => {
        const existing = before.find(e => e.id === row.dataset.eventId) || {};
        return {
          id: row.dataset.eventId,
          title: row.querySelector('[data-ev="title"]').value,
          time: row.querySelector('[data-ev="time"]').value,
          description: row.querySelector('[data-ev="description"]').value,
          file: existing.file,
          fileName: existing.fileName
        };
      });
      if (updated.length) events[selected] = updated; else delete events[selected];
      saveJSON("sabc_events", events);
      cmsLogRawChange("Events — " + niceDate, "sabc_events", selected, before, updated);
      renderGrid();
      const toast = document.querySelector("#events-toast");
      if (toast) { toast.textContent = "Saved for " + niceDate; toast.classList.add("show"); setTimeout(() => toast.classList.remove("show"), 2500); }
    });
  }

  document.querySelector("#events-cal-prev").addEventListener("click", () => { view.setMonth(view.getMonth() - 1); renderGrid(); });
  document.querySelector("#events-cal-next").addEventListener("click", () => { view.setMonth(view.getMonth() + 1); renderGrid(); });

  renderGrid();
  renderPanel();
}

/* ====================== EVENTS (public rendering) ====================== */
function renderUpcomingEvents(targetSelector, max) {
  const el = document.querySelector(targetSelector);
  if (!el) return;
  const events = loadJSON("sabc_events", {});
  const now = new Date();
  const today = isoDate(now);
  // Public view only shows through the end of NEXT month — "this month and
  // next month, always" — so it doesn't fill up with things a year out.
  // Nothing is ever deleted from the admin's actual data; this only limits
  // what's DISPLAYED here.
  const windowEnd = new Date(now.getFullYear(), now.getMonth() + 2, 0); // last day of next month
  const windowEndIso = isoDate(windowEnd);
  const flat = [];
  Object.keys(events).sort().forEach(dateKey => {
    if (dateKey >= today && dateKey <= windowEndIso) events[dateKey].forEach(ev => flat.push({ ...ev, date: dateKey }));
  });
  if (!flat.length) {
    el.innerHTML = `<p class="placeholder-lines center">No events scheduled at the moment — please check back soon.</p>`;
    return;
  }
  const shown = max ? flat.slice(0, max) : flat;
  let lastMonth = "";
  let html = "";
  shown.forEach(ev => {
    const d = new Date(ev.date + "T00:00:00");
    const month = d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    if (el.dataset.grouped === "true" && month !== lastMonth) {
      html += `<div class="month-heading"><h2>${month}</h2></div>`;
      lastMonth = month;
    }
    const badge = `${d.toLocaleDateString(undefined, { month: "short" }).toUpperCase()}<br><b>${d.getDate()}</b>`;
    const posterLink = ev.file ? `<a class="text-link" href="${safeUrl(ev.file)}" download="${esc(ev.fileName || "event-flyer")}"><svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 11.5l-8 8a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8"/></svg> View/Download Flyer</a>` : "";
    if (el.dataset.grouped === "true") {
      html += `<article class="event-row"><span class="date-badge">${badge}</span><div><h3>${esc(ev.title) || "Untitled Event"}</h3><p>${ev.time ? `<strong>${esc(ev.time)}</strong> · ` : ""}${esc(ev.description)}</p>${posterLink}</div></article>`;
    } else {
      html += `<article class="card"><span class="date-badge">${badge}</span><div><h3>${esc(ev.title) || "Untitled Event"}</h3><p>${ev.time ? esc(ev.time) + " · " : ""}${esc(ev.description)}</p>${posterLink}</div></article>`;
    }
  });
  el.innerHTML = html;
}
function initWhoswhoAdmin() {
  requireLogin();
  const root = document.querySelector("#whoswho-admin-root");

  // Uses the same markup and classes as the real Who's Who page, expanded
  // so photo and contact details are visible while editing. Previously this
  // drew an old card-grid layout the public page no longer uses, so the
  // preview showed something that didn't exist anymore.
  function personCardHtml(p, i) {
    const group = p.group || "Other";
    return `
      <div class="person-row">
        <div class="person-row-head open" style="cursor:default">
          <span class="person-row-name">${esc(p.name) || "(no name yet)"}</span>
          <span class="person-row-role">${esc(p.role) || esc(group)}</span>
          <span class="person-row-chevron">›</span>
        </div>
        <div class="person-row-body">
          ${p.photo ? `<div class="person-row-photo"><img loading="lazy" decoding="async" src="${safeUrl(p.photo)}" alt="" style="object-position:${num(p.photo_pos_x, 50, 0, 100)}% ${num(p.photo_pos, 50, 0, 100)}%"></div>` : ""}
          <div class="person-row-details">
            <p class="person-role">${esc(p.role)}</p>
            <p class="field-hint" style="margin:2px 0 8px">${esc(group)}</p>
            <p class="person-contact">${p.phone ? '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6.5 3.5h3l1.5 4-2 1.5a12 12 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A17 17 0 0 1 4.5 5.7 2 2 0 0 1 6.5 3.5z"/></svg>' + esc(p.phone) : ""}${p.phone && p.email ? "<br>" : ""}${p.email ? '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>' + esc(p.email) : ""}</p>
          </div>
        </div>
      </div>`;
  }

  function refreshPreview() {
    const previewEl = document.querySelector("#whoswho-preview");
    if (!previewEl) return;
    const rows = root.querySelectorAll(".person-edit-card");
    const people = [...rows].map(row => ({
      name: row.querySelector('[data-field="name"]').value,
      role: row.querySelector('[data-field="role"]').value,
      group: row.querySelector('[data-field="group"]') ? row.querySelector('[data-field="group"]').value : "Other",
      phone: row.querySelector('[data-field="phone"]').value,
      email: row.querySelector('[data-field="email"]').value,
      photo: row.querySelector("[data-photo-for]").dataset.value || row.querySelector("[data-photo-for]").previousElementSibling.querySelector("img")?.src || null,
      photo_pos: row.querySelector("[data-pos-for]").value,
      photo_pos_x: row.querySelector("[data-pos-x-for]").value
    })).filter(p => p.name || p.photo);
    previewEl.innerHTML = people.length
      ? `<p class="field-hint" style="margin-bottom:10px">This is how each person appears once opened on the public page.</p>
         ${people.map(personCardHtml).join("")}`
      : `<p class="field-hint">Add a name or photo on the left to see it appear here.</p>`;
  }

  function render() {
    const people = loadJSON("sabc_whoswho", []);
    let html = `<div class="manage-list" id="people-list">`;
    people.forEach(p => {
      html += `
        <div class="person-edit-card" data-id="${p.id}">
          <div class="person-edit-top">
            <div class="photo-col">
              <label class="image-upload-slot" style="height:90px" for="photo_${p.id}">${p.photo ? `<img loading="lazy" decoding="async" src="${safeUrl(p.photo)}" style="width:100%;height:100%;object-fit:cover;object-position:${num(p.photo_pos_x, 50, 0, 100)}% ${num(p.photo_pos, 50, 0, 100)}%">` : "Photo"}</label>
              <input type="file" accept="image/*" id="photo_${p.id}" data-photo-for="${p.id}" style="display:none">
              <label style="display:block;font-size:12px;color:var(--muted);margin-top:8px">Horizontal focus <span id="pos-x-readout-${p.id}" style="font-weight:700;color:var(--navy)">${(p.photo_pos_x ?? 50) < 34 ? "left" : (p.photo_pos_x ?? 50) > 66 ? "right" : "center"}</span> — use this if the crop is cutting the sides instead of top/bottom</label>
              <input type="range" min="0" max="100" data-pos-x-for="${p.id}" value="${p.photo_pos_x ?? 50}" style="width:100%">
              <label style="display:block;font-size:12px;color:var(--muted);margin-top:8px">Vertical focus <span id="pos-readout-${p.id}" style="font-weight:700;color:var(--navy)">${(p.photo_pos ?? 50) < 34 ? "top" : (p.photo_pos ?? 50) > 66 ? "bottom" : "center"}</span> — drag to isolate a face or crop out black bars</label>
              <input type="range" min="0" max="100" data-pos-for="${p.id}" value="${p.photo_pos ?? 50}" style="width:100%">
              ${p.photo ? `<button type="button" class="text-btn" data-clear-photo="${p.id}" data-allow-view-only style="font-size:12px;margin-top:2px">Remove photo</button>` : ""}
            </div>
            <div class="fields-col">
              <input type="text" data-field="name" placeholder="Name" value="${esc(p.name)}">
              <input type="text" data-field="role" placeholder="Role (e.g. Deacon, Worship Leader)" value="${esc(p.role)}">
              <select data-field="group">
                ${SABC_GROUPS.map(g => `<option ${(p.group || "Other") === g ? "selected" : ""}>${esc(g)}</option>`).join("")}
              </select>
              <input type="text" data-field="phone" placeholder="Phone" value="${esc(p.phone)}">
              <input type="text" data-field="email" placeholder="Email" value="${esc(p.email)}">
            </div>
          </div>
          <button type="button" class="button button-light" data-remove="${p.id}" style="margin-top:10px">Remove This Person</button>
        </div>`;
    });
    html += `</div>
      <button class="button button-light" id="add-person" type="button">+ Add Person</button>
      <div class="edit-actions"><span></span><button class="button" id="save-people" type="button" data-allow-view-only>Apply Changes</button></div>
      <p id="whoswho-toast" class="toast"></p>`;

    root.innerHTML = `
      <div class="edit-split">
        <div class="edit-col">${html}</div>
        <div class="preview-col"><h3>Live Preview</h3><div class="preview-frame" id="whoswho-preview"></div></div>
      </div>`;
    cmsApplyViewOnlyLock(root);
    refreshPreview();

    root.querySelectorAll('[data-field], [data-pos-for], [data-pos-x-for]').forEach(el => el.addEventListener("input", refreshPreview));

    root.querySelectorAll("[data-clear-photo]").forEach(btn => btn.addEventListener("click", () => {
      const people = loadJSON("sabc_whoswho", []);
      const person = people.find(p => p.id === btn.dataset.clearPhoto);
      if (person) { person.photo = null; saveJSON("sabc_whoswho", people); }
      render();
    }));

    root.querySelectorAll("[data-remove]").forEach(btn => btn.addEventListener("click", () => {
      const people = loadJSON("sabc_whoswho", []).filter(p => p.id !== btn.dataset.remove);
      saveJSON("sabc_whoswho", people);
      render();
    }));
    root.querySelectorAll("[data-photo-for]").forEach(input => input.addEventListener("change", () => {
      const file = input.files[0]; if (!file) return;
      compressImage(file, 500, 0.75).then(dataUrl => {
        const posRange = root.querySelector(`[data-pos-for="${input.dataset.photoFor}"]`);
        const posXRange = root.querySelector(`[data-pos-x-for="${input.dataset.photoFor}"]`);
        input.previousElementSibling.innerHTML = `<img loading="lazy" decoding="async" src="${safeUrl(dataUrl)}" style="width:100%;height:100%;object-fit:cover;object-position:${posXRange ? posXRange.value : 50}% ${posRange ? posRange.value : 50}%">`;
        input.dataset.value = dataUrl;
        refreshPreview();
      }).catch(err => alert("Couldn't process that photo: " + err.message));
    }));
    root.querySelectorAll("[data-pos-x-for]").forEach(range => range.addEventListener("input", () => {
      const img = root.querySelector(`#photo_${range.dataset.posXFor}`).previousElementSibling.querySelector("img");
      const posY = root.querySelector(`[data-pos-for="${range.dataset.posXFor}"]`);
      if (img) img.style.objectPosition = `${range.value}% ${posY ? posY.value : 50}%`;
      const readout = document.querySelector(`#pos-x-readout-${range.dataset.posXFor}`);
      if (readout) readout.textContent = range.value < 34 ? "left" : range.value > 66 ? "right" : "center";
    }));
    root.querySelectorAll("[data-pos-for]").forEach(range => range.addEventListener("input", () => {
      const img = root.querySelector(`#photo_${range.dataset.posFor}`).previousElementSibling.querySelector("img");
      const posX = root.querySelector(`[data-pos-x-for="${range.dataset.posFor}"]`);
      if (img) img.style.objectPosition = `${posX ? posX.value : 50}% ${range.value}%`;
      const readout = document.querySelector(`#pos-readout-${range.dataset.posFor}`);
      if (readout) readout.textContent = range.value < 34 ? "top" : range.value > 66 ? "bottom" : "center";
    }));
    document.querySelector("#add-person").addEventListener("click", () => {
      const people = loadJSON("sabc_whoswho", []);
      people.push({ id: uid(), name: "", role: "", phone: "", email: "", photo: null });
      saveJSON("sabc_whoswho", people);
      render();
    });
    document.querySelector("#save-people").addEventListener("click", () => {
      const before = loadJSON("sabc_whoswho", []);
      const rows = root.querySelectorAll(".person-edit-card");
      const people = [...rows].map(row => ({
        id: row.dataset.id,
        name: row.querySelector('[data-field="name"]').value,
        role: row.querySelector('[data-field="role"]').value,
      group: row.querySelector('[data-field="group"]') ? row.querySelector('[data-field="group"]').value : "Other",
        phone: row.querySelector('[data-field="phone"]').value,
        email: row.querySelector('[data-field="email"]').value,
        photo: row.querySelector("[data-photo-for]").dataset.value || (before.find(p => p.id === row.dataset.id) || {}).photo || null,
        photo_pos: row.querySelector("[data-pos-for]").value,
      photo_pos_x: row.querySelector("[data-pos-x-for]").value
      }));
      saveJSON("sabc_whoswho", people);
      cmsLogRawChange("Who's Who", "sabc_whoswho", null, before, people);
      const toast = document.querySelector("#whoswho-toast");
      toast.textContent = "Who's Who updated — the live page now reflects this.";
      toast.classList.add("show");
    });
  }
  render();
}

/* ============================= WHO'S WHO (public page) ============================= */
// The groups people can be sorted into. Shared by the admin editor and
// the public page so the filter buttons always match what's assignable.
const SABC_GROUPS = [
  "Pastor", "Deacons", "Worship Team", "Youth Team", "Young Adults",
  "Nursery & Children", "Ushers", "Greeters", "Social Committee",
  "Maintenance Team", "Other"
];

function initWhoswhoPublic() {
  const root = document.querySelector("#whoswho-public-root");
  const people = loadJSON("sabc_whoswho", []).filter(p => p.name);
  if (!people.length) {
    root.innerHTML = `<p class="placeholder-lines center">Our directory is being updated — please check back soon.</p>`;
    return;
  }

  // Only show filter buttons for groups that actually have someone in
  // them — an empty "Ushers" button would just be a dead end.
  const used = [];
  SABC_GROUPS.forEach(g => { if (people.some(p => (p.group || "Other") === g)) used.push(g); });

  root.innerHTML = `
    <div class="whoswho-controls">
      <input type="search" id="whoswho-search" placeholder="Search by name or role…" autocomplete="off">
      <div class="roster-bar" id="whoswho-filters">
        <button type="button" class="roster-chip active" data-group="__all">Everyone (${people.length})</button>
        ${used.map(g => `<button type="button" class="roster-chip" data-group="${esc(g)}">${esc(g)} (${people.filter(p => (p.group || "Other") === g).length})</button>`).join("")}
      </div>
    </div>
    <div id="whoswho-list">
      ${people.map((p, i) => {
        const group = p.group || "Other";
        return `
        <div class="person-row" data-group="${esc(group)}" data-search="${esc((p.name + " " + (p.role || "") + " " + group).toLowerCase())}">
          <button type="button" class="person-row-head" data-toggle-person="${i}" aria-expanded="false">
            <span class="person-row-name">${esc(p.name)}</span>
            <span class="person-row-role">${esc(p.role) || esc(group)}</span>
            <span class="person-row-chevron">›</span>
          </button>
          <div class="person-row-body" id="person-body-${i}" hidden>
            ${p.photo ? `<div class="person-row-photo"><img loading="lazy" decoding="async" src="${safeUrl(p.photo)}" alt="" style="object-position:${num(p.photo_pos_x, 50, 0, 100)}% ${num(p.photo_pos, 50, 0, 100)}%"></div>` : ""}
            <div class="person-row-details">
              <p class="person-role">${esc(p.role)}</p>
              <p class="field-hint" style="margin:2px 0 8px">${esc(group)}</p>
              <p class="person-contact">${p.phone ? '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6.5 3.5h3l1.5 4-2 1.5a12 12 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A17 17 0 0 1 4.5 5.7 2 2 0 0 1 6.5 3.5z"/></svg>' + esc(p.phone) : ""}${p.phone && p.email ? "<br>" : ""}${p.email ? '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>' + esc(p.email) : ""}</p>
            </div>
          </div>
        </div>`;
      }).join("")}
      <p class="field-hint" id="whoswho-empty" hidden>No one matches that search.</p>
    </div>`;

  // Expand / collapse a person
  root.querySelectorAll("[data-toggle-person]").forEach(btn => btn.addEventListener("click", () => {
    const body = document.querySelector(`#person-body-${btn.dataset.togglePerson}`);
    const open = !body.hidden;
    body.hidden = open;
    btn.setAttribute("aria-expanded", String(!open));
    btn.classList.toggle("open", !open);
  }));

  // Search + group filter work together: a row shows only if it passes both.
  const search = document.querySelector("#whoswho-search");
  // Homepage "Who to Contact" buttons link here with ?g=Deacons etc, so
  // people land already filtered instead of having to hunt.
  const requested = new URLSearchParams(window.location.search).get("g");
  let activeGroup = requested && used.includes(requested) ? requested : "__all";

  function applyFilters() {
    const q = (search.value || "").trim().toLowerCase();
    let shown = 0;
    root.querySelectorAll(".person-row").forEach(row => {
      const matchesGroup = activeGroup === "__all" || row.dataset.group === activeGroup;
      const matchesSearch = !q || row.dataset.search.includes(q);
      const show = matchesGroup && matchesSearch;
      row.hidden = !show;
      if (show) shown++;
    });
    document.querySelector("#whoswho-empty").hidden = shown > 0;
  }

  // Reflect a ?g= preselection in the buttons, and apply it immediately.
  if (activeGroup !== "__all") {
    root.querySelectorAll("#whoswho-filters .roster-chip").forEach(b => {
      b.classList.toggle("active", b.dataset.group === activeGroup);
    });
    applyFilters();
  }

  search.addEventListener("input", applyFilters);
  root.querySelectorAll("[data-group]").forEach(btn => {
    if (!btn.classList.contains("roster-chip")) return;
    btn.addEventListener("click", () => {
      activeGroup = btn.dataset.group;
      root.querySelectorAll("#whoswho-filters .roster-chip").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      applyFilters();
    });
  });
}

/* ============================= ADMIN USERS ============================= */
function initAdmins() {
  requireLogin();
  const root = document.querySelector("#admins-root");

  async function render() {
    let users = await cmsGetAdminUsers();
    let html = `<div class="manage-list">`;
    users.forEach(u => {
      // Which account is the permanent one is decided on the Pi and sent
      // as a flag. This file used to hold the address itself to work it
      // out — and this file is served to every visitor, so that published
      // a working admin login to anyone who opened it.
      const isPermanent = !!u.isPermanent;
      html += `
        <div class="manage-row" data-id="${u.id}" style="grid-template-columns:1fr 1fr 1fr auto">
          <input type="text" data-field="name" placeholder="Name" value="${esc(u.name)}" ${isPermanent ? "readonly" : ""}>
          <input type="text" data-field="email" placeholder="Email" value="${esc(u.email)}" ${isPermanent ? "readonly" : ""}>
          <select data-field="access" ${isPermanent ? "disabled" : ""}>
            <option ${u.access === "Full Admin" ? "selected" : ""}>Full Admin</option>
            <option ${u.access === "Can Edit" ? "selected" : ""}>Can Edit</option>
            <option ${u.access === "View Only" ? "selected" : ""}>View Only</option>
          </select>
          <button type="button" data-remove="${u.id}" ${isPermanent ? "disabled title=\"This account always stays Full Admin\"" : ""}>Remove</button>
        </div>
        <div class="admin-pw-row">
          <span class="field-hint">${u.hasOwnPassword
            ? "Has their own password" + (u.hasTotp ? " · authenticator app set up" : "")
            : "Still using the shared church password" + (u.hasTotp ? " · authenticator app set up" : "")}</span>
          ${u.hasOwnPassword ? `<button type="button" class="text-btn" data-reset-pw="${esc(u.email)}">Reset their password</button>` : ""}
        </div>`;
    });
    html += `</div>
      <button class="button button-light" id="add-admin" type="button">+ Add Admin</button>
      <div class="edit-actions"><span></span><button class="button" id="save-admins" type="button">Apply Changes</button></div>
      <p class="field-hint" style="margin-top:16px">Everyone logs in with their own password once they set one (Settings &rarr; Your Own Password). Until then the shared church password works for them. If someone forgets theirs, use <b>Reset their password</b> &mdash; that drops them back to the shared one so they can get in and pick a new one. Nobody, including you, can read anyone's password.</p>
      <p class="field-hint" style="margin-top:16px">This list is real — it's stored on the server and actually controls who can log in and what they can do. One account always stays Full Admin no matter what, as a safety net; it's the greyed-out row above, and it's set on the Pi rather than here.</p>
      <p id="admins-toast" class="toast"></p>`;
    root.innerHTML = html;
    cmsApplyViewOnlyLock(root);

    root.querySelectorAll("[data-reset-pw]").forEach(btn => btn.addEventListener("click", async () => {
      const who = btn.dataset.resetPw;
      if (!confirm("Reset the password for " + who + "?\n\nThey'll go back to using the shared church password until they set a new one of their own. Their authenticator app is not affected.")) return;
      try {
        const res = await fetch("/api/admins/clear-password", {
          method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
          body: JSON.stringify({ email: who })
        });
        const data = await res.json();
        if (!data.ok) { alert(data.error || "Couldn't reset that password."); return; }
        const toast = document.querySelector("#admins-toast");
        toast.textContent = "Password reset — " + who + " can log in with the shared church password now.";
        toast.classList.add("show");
        render();
      } catch { alert("Couldn't reach the server."); }
    }));

    root.querySelectorAll("[data-remove]:not([disabled])").forEach(btn => btn.addEventListener("click", async () => {
      const current = await cmsGetAdminUsers();
      const updated = current.filter(u => u.id !== btn.dataset.remove);
      await saveAdmins(updated);
      cmsLogRawChange("Admin Users", "sabc_admin_users", null, current, updated);
      render();
    }));
    document.querySelector("#add-admin").addEventListener("click", async () => {
      const current = await cmsGetAdminUsers();
      const updated = [...current, { id: uid(), name: "", email: "", access: "Can Edit" }];
      await saveAdmins(updated);
      cmsLogRawChange("Admin Users", "sabc_admin_users", null, current, updated);
      render();
    });
    document.querySelector("#save-admins").addEventListener("click", async () => {
      const before = await cmsGetAdminUsers();
      const rows = root.querySelectorAll(".manage-row");
      const updated = [...rows].map(row => ({
        id: row.dataset.id,
        name: row.querySelector('[data-field="name"]').value,
        email: row.querySelector('[data-field="email"]').value,
        access: row.querySelector('[data-field="access"]').value
      }));
      const result = await saveAdmins(updated);
      if (result.ok) cmsLogRawChange("Admin Users", "sabc_admin_users", null, before, updated);
      const toast = document.querySelector("#admins-toast");
      if (result.ok) {
        toast.textContent = "Admin list updated on the server.";
        toast.classList.add("show");
      } else {
        toast.textContent = "" + (result.error || "Couldn't save — check you're a Full Admin.");
        toast.classList.add("show");
      }
    });
  }

  async function saveAdmins(users) {
    try {
      const res = await fetch("/api/admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(users)
      });
      return await res.json();
    } catch {
      return { ok: false, error: "Couldn't reach the server." };
    }
  }

  render();
}

/* ============================= CHANGE LOG ============================= */
/* Turns a raw (non-CMS-schema) snapshot into something readable for the
   before/after preview — Who's Who, Admin Users, Calendar, and Events all
   store their data differently, so each gets its own small renderer. */
function renderRawSnapshot(revertKey, snapshot) {
  if (!snapshot) return "<p class='field-hint'>(empty)</p>";
  if (revertKey === "sabc_whoswho" && Array.isArray(snapshot)) {
    if (!snapshot.length) return "<p class='field-hint'>No one in the directory.</p>";
    return "<ul>" + snapshot.map(p => `<li><b>${esc(p.name) || "(no name)"}</b> — ${esc(p.role)}${p.phone ? " · " + esc(p.phone) : ""}${p.email ? " · " + esc(p.email) : ""}</li>`).join("") + "</ul>";
  }
  if (revertKey === "sabc_admin_users" && Array.isArray(snapshot)) {
    if (!snapshot.length) return "<p class='field-hint'>No admins listed.</p>";
    return "<ul>" + snapshot.map(u => `<li><b>${esc(u.name) || esc(u.email)}</b> — ${esc(u.access)}</li>`).join("") + "</ul>";
  }
  if (revertKey === "sabc_schedule" && typeof snapshot === "object") {
    const roles = Object.keys(snapshot);
    if (!roles.length) return "<p class='field-hint'>No roles set for this day.</p>";
    return "<ul>" + roles.map(r => `<li><b>${esc(r)}</b>: ${esc(snapshot[r].name) || "(nobody yet)"} — ${snapshot[r].status === "yes" ? "confirmed" : snapshot[r].status === "no" ? "can't make it" : "(unconfirmed)"}</li>`).join("") + "</ul>";
  }
  if (revertKey === "sabc_events" && Array.isArray(snapshot)) {
    if (!snapshot.length) return "<p class='field-hint'>No events that day.</p>";
    return "<ul>" + snapshot.map(e => `<li><b>${esc(e.title) || "Untitled"}</b>${e.time ? " — " + esc(e.time) : ""}</li>`).join("") + "</ul>";
  }
  return `<pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(snapshot, null, 2))}</pre>`;
}

/* Rebuilds a full-page snapshot for the CMS-schema pages (Home, About,
   etc.) so previewTemplate() — the same function that powers the live
   editor preview — can render "what it looked like" for a log entry too.
   Fields this entry didn't touch fall back to the current live value. */
function buildPreviewSnapshot(pageKey, changes, useAfter) {
  const snap = cmsGetPage(pageKey);
  changes.forEach(c => {
    if (c.isRaw || !c.revertable) return;
    snap[c.field] = useAfter ? c.rawNew : c.rawOld;
  });
  return snap;
}

function initLog() {
  requireLogin();
  const root = document.querySelector("#log-root");
  const log = loadJSON("sabc_audit_log", []);

  if (!log.length) {
    root.innerHTML = "<p class='field-hint'>No changes logged yet. Every time someone applies changes in the admin area, it'll show up here.</p>";
  } else {
    root.innerHTML = log.map((entry, idx) => {
      const isRaw = entry.changes[0] && entry.changes[0].isRaw;
      const canRevert = entry.changes.some(c => c.revertable);
      return `
      <div class="log-entry">
        <time>${new Date(entry.ts).toLocaleString()}</time>
        <span class="log-page">${esc(entry.page)}</span>
        ${entry.by ? `<p class="field-hint" style="margin:2px 0 6px">by <b>${esc(entry.by.name) || esc(entry.by.email)}</b> (${esc(entry.by.access)})</p>` : ""}
        ${entry.changes.map(c => isRaw ? "" : `<p class="log-change"><b>${esc(c.field)}</b>: "${esc(c.old)}" → "${esc(c.new)}"</p>`).join("")}
        <div class="log-actions">
          <button type="button" class="text-btn" data-toggle-preview="${idx}" data-allow-view-only>Preview before/after</button>
          ${canRevert ? `<button type="button" class="text-btn" data-revert="${idx}" style="color:#a62929">↩ Revert to before</button>` : ""}
        </div>
        <div class="log-preview" id="preview-${idx}" style="display:none"></div>
      </div>`;
    }).join("");

    root.querySelectorAll("[data-toggle-preview]").forEach(btn => btn.addEventListener("click", () => {
      const idx = btn.dataset.togglePreview;
      const entry = log[idx];
      const box = document.querySelector(`#preview-${idx}`);
      if (box.style.display === "none") {
        const isRaw = entry.changes[0] && entry.changes[0].isRaw;
        let beforeHtml, afterHtml;
        if (isRaw) {
          const c = entry.changes[0];
          beforeHtml = renderRawSnapshot(c.revertKey, c.rawOld);
          afterHtml = renderRawSnapshot(c.revertKey, c.rawNew);
        } else if (typeof previewTemplate === "function" && CMS_SCHEMA[entry.page]) {
          beforeHtml = previewTemplate(entry.page, buildPreviewSnapshot(entry.page, entry.changes, false));
          afterHtml = previewTemplate(entry.page, buildPreviewSnapshot(entry.page, entry.changes, true));
        } else {
          beforeHtml = afterHtml = "<p class='field-hint'>Preview not available for this entry.</p>";
        }
        box.innerHTML = `<div class="preview-before-after">
          <div><h4>Before</h4><div class="preview-frame">${beforeHtml}</div></div>
          <div><h4>After</h4><div class="preview-frame">${afterHtml}</div></div>
        </div>`;
        box.style.display = "block";
        btn.textContent = "Hide preview";
      } else {
        box.style.display = "none";
        btn.textContent = "Preview before/after";
      }
    }));

    root.querySelectorAll("[data-revert]").forEach(btn => btn.addEventListener("click", async () => {
      const idx = btn.dataset.revert;
      const entry = log[idx];
      if (!confirm("Revert this change? This restores the previous version (text/lists only — photos aren't auto-reverted, re-upload if one was part of this change).")) return;
      const isRaw = entry.changes[0] && entry.changes[0].isRaw;
      const result = isRaw ? await cmsRevertRawEntry(entry) : await cmsRevertLogEntry(entry);
      if (result.ok) {
        cmsLogChange(entry.page + " (reverted)", [{ field: "Revert", old: "(the change above)", new: "(restored to before)" }]);
        alert("Reverted. The live page will show this the next time it loads.");
        initLog();
      } else {
        alert("Couldn't revert this one — nothing revertable was recorded for it (usually means it was a photo-only change).");
      }
    }));
    if (!cmsCanEdit()) root.querySelectorAll("[data-revert]").forEach(b => b.disabled = true);
  }

  document.querySelector("#download-log").addEventListener("click", () => {
    const text = log.map(e => `${e.ts} — ${e.page}\n` + e.changes.map(c => `  ${c.field}: "${c.old}" → "${c.new}"`).join("\n")).join("\n\n");
    const blob = new Blob([text || "No changes logged yet."], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sabc-change-log.txt";
    a.click();
  });
}

/* ============================= SERMON ARCHIVE ============================= */
function extractYoutubeId(raw) {
  if (!raw) return "";
  const str = String(raw).trim();
  if (/facebook\.com/i.test(str)) return str; // keep Facebook links exactly as pasted — don't run YouTube-ID extraction on them
  const match = str.match(/(?:v=|youtu\.be\/|embed\/)?([a-zA-Z0-9_-]{11})(?:[?&]|$)/);
  return match ? match[1] : raw;
}

function initSermonArchiveAdmin() {
  requireLogin();
  const root = document.querySelector("#sermon-archive-admin-root");

  function render() {
    const sermons = loadJSON("sabc_sermon_archive", []);
    const byYear = {};
    sermons.forEach(s => { const y = (s.date || "").slice(0, 4) || s.year || "Undated"; (byYear[y] = byYear[y] || []).push(s); });
    const years = Object.keys(byYear).sort((a, b) => b - a);

    let html = `
      <div class="role-panel sermon-post-panel" style="margin-top:0">
        <h3>Post This Week's Sermon</h3>
        <p class="field-hint">Fill this in once. It files the sermon in the archive below and — unless you untick the box — puts it on the homepage and the Sermons page as the latest one. No second trip to another screen.</p>
        <div class="role-row" style="grid-template-columns:160px 1fr 1fr">
          <input type="date" id="new-sermon-date" value="${new Date().toISOString().slice(0, 10)}">
          <input type="text" id="new-sermon-title" placeholder="Sermon title">
          <input type="text" id="new-sermon-speaker" placeholder="Speaker">
        </div>
        <div class="role-row" style="grid-template-columns:1fr 1fr;margin-top:10px">
          <input type="text" id="new-sermon-passage" placeholder="Bible passage">
          <input type="text" id="new-sermon-youtube" placeholder="Paste the YouTube or Facebook video link">
        </div>
        <label class="consent-check" style="margin-top:14px;border-top:0;padding-top:0">
          <input type="checkbox" id="new-sermon-make-latest" checked>
          <span>Show this as the latest sermon on the homepage and Sermons page</span>
        </label>
        <div class="edit-actions"><span></span><button class="button" id="add-sermon-btn" type="button">Post Sermon</button></div>
        <p id="sermon-post-message" class="success"></p>
      </div>
      <div id="sermon-list" style="margin-top:20px">`;

    if (!years.length) {
      html += `<p class="field-hint">No sermons added yet.</p>`;
    }
    years.forEach(year => {
      html += `<h3>${year}</h3>`;
      byYear[year].sort((a, b) => (b.date || "").localeCompare(a.date || "")).forEach(s => {
        html += `
          <div class="manage-row" data-id="${s.id}" style="grid-template-columns:150px 1fr 1fr 1fr 1fr auto">
            <input type="date" data-sf="date" value="${s.date || ""}">
            <input type="text" data-sf="title" value="${esc(s.title)}" placeholder="Title">
            <input type="text" data-sf="speaker" value="${esc(s.speaker)}" placeholder="Speaker">
            <input type="text" data-sf="passage" value="${esc(s.passage)}" placeholder="Passage">
            <input type="text" data-sf="youtube_id" value="${esc(s.youtube_id)}" placeholder="YouTube or Facebook link">
            <button type="button" data-remove-sermon="${s.id}">Remove</button>
          </div>`;
      });
    });
    html += `</div>
      <div class="edit-actions"><span></span><button class="button" id="save-sermons" type="button">Apply Changes</button></div>
      <p id="sermon-toast" class="toast"></p>`;

    root.innerHTML = html;
    cmsApplyViewOnlyLock(root);

    document.querySelector("#add-sermon-btn").addEventListener("click", async () => {
      const btn = document.querySelector("#add-sermon-btn");
      const msg = document.querySelector("#sermon-post-message");
      const date = document.querySelector("#new-sermon-date").value;
      const title = document.querySelector("#new-sermon-title").value.trim();
      msg.className = "error";
      if (!date || !title) { msg.textContent = "A date and a title are needed at minimum."; return; }

      const speaker = document.querySelector("#new-sermon-speaker").value.trim();
      const passage = document.querySelector("#new-sermon-passage").value.trim();
      const link = extractYoutubeId(document.querySelector("#new-sermon-youtube").value.trim());
      const makeLatest = document.querySelector("#new-sermon-make-latest").checked;

      btn.disabled = true;
      msg.className = "success";
      msg.textContent = "Saving…";
      try {
        const before = loadJSON("sabc_sermon_archive", []);
        const sermons = [...before, { id: uid(), date, title, speaker, passage, youtube_id: link }];
        // Must await: navigating or re-rendering before the save lands
        // cancels the request mid-flight, which is what used to make
        // changes quietly vanish.
        await saveJSON("sabc_sermon_archive", sermons);
        cmsLogRawChange("Sermon Archive", "sabc_sermon_archive", null, before, sermons);

        if (makeLatest) {
          const page = cmsGetPage("sermons");
          await cmsSavePage("sermons", {
            ...page,
            latest_title: title,
            latest_speaker: speaker,
            latest_passage: passage,
            youtube_id: link
          });
        }
        msg.className = "success";
        msg.textContent = makeLatest
          ? "Posted. It's in the archive and showing as the latest sermon on the homepage."
          : "Added to the archive.";
        ["#new-sermon-title", "#new-sermon-speaker", "#new-sermon-passage", "#new-sermon-youtube"]
          .forEach(sel => { const el = document.querySelector(sel); if (el) el.value = ""; });
        render();
      } catch (err) {
        msg.className = "error";
        msg.textContent = "Couldn't save that — " + (err && err.message ? err.message : "please try again.");
      } finally {
        btn.disabled = false;
      }
    });

    root.querySelectorAll("[data-remove-sermon]").forEach(btn => btn.addEventListener("click", () => {
      const sermons = loadJSON("sabc_sermon_archive", []).filter(s => s.id !== btn.dataset.removeSermon);
      saveJSON("sabc_sermon_archive", sermons);
      render();
    }));

    document.querySelector("#save-sermons").addEventListener("click", () => {
      const before = loadJSON("sabc_sermon_archive", []);
      const rows = root.querySelectorAll("#sermon-list .manage-row");
      const updated = [...rows].map(row => ({
        id: row.dataset.id,
        date: row.querySelector('[data-sf="date"]').value,
        title: row.querySelector('[data-sf="title"]').value,
        speaker: row.querySelector('[data-sf="speaker"]').value,
        passage: row.querySelector('[data-sf="passage"]').value,
        youtube_id: extractYoutubeId(row.querySelector('[data-sf="youtube_id"]').value)
      }));
      saveJSON("sabc_sermon_archive", updated);
      cmsLogRawChange("Sermon Archive", "sabc_sermon_archive", null, before, updated);
      const toast = document.querySelector("#sermon-toast");
      toast.textContent = "Sermon archive updated.";
      toast.classList.add("show");
    });
  }
  render();
}

function renderSermonArchivePublic() {
  const root = document.querySelector("#sermon-archive-root");
  const sermons = loadJSON("sabc_sermon_archive", []);
  const byYear = {};
  sermons.forEach(s => { const y = (s.date || "").slice(0, 4) || "Undated"; (byYear[y] = byYear[y] || []).push(s); });
  const years = Object.keys(byYear).sort((a, b) => b - a);
  const thisYear = String(new Date().getFullYear());
  if (!years.includes(thisYear)) years.unshift(thisYear);

  root.innerHTML = `<div class="archive-list">` +
    years.map(y => `<button type="button" data-archive-year="${y}">${y} <span>›</span></button><div class="archive-year-panel" id="archive-panel-${y}" style="display:none"></div>`).join("") +
    `</div>`;

  root.querySelectorAll("[data-archive-year]").forEach(btn => btn.addEventListener("click", () => {
    const y = btn.dataset.archiveYear;
    const panel = document.querySelector(`#archive-panel-${y}`);
    const open = panel.style.display !== "none";
    root.querySelectorAll(".archive-year-panel").forEach(p => p.style.display = "none");
    if (open) return;
    const list = (byYear[y] || []).slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    panel.innerHTML = list.length
      ? list.map(s => `
          <div class="event-row">
            <div>
              <h3>${esc(s.title)}</h3>
              <p>${[s.date ? new Date(s.date + "T00:00:00").toLocaleDateString(undefined, { month: "long", day: "numeric" }) : "", s.speaker, s.passage].filter(Boolean).join(" · ")}</p>
              ${s.youtube_id ? (/facebook\.com/i.test(s.youtube_id)
                ? `<a class="text-link" target="_blank" rel="noopener" href="${safeUrl(s.youtube_id)}">Watch on Facebook →</a>`
                : `<a class="text-link" target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=${s.youtube_id}">Watch on YouTube →</a>`) : ""}
            </div>
          </div>`).join("")
      : `<p class="field-hint">No sermons added for ${y} yet.</p>`;
    panel.style.display = "block";
  }));
}

/* ============================= HOME PAGE PHOTO ROTATION ============================= */
function initHeroRotation() {
  const photos = loadJSON("sabc_hero_photos", []);
  if (!photos.length) return; // none set — keep the default light gradient background
  const bgA = document.querySelector("#hero-bg-a");
  const bgB = document.querySelector("#hero-bg-b");
  const overlay = document.querySelector(".hero-overlay");
  const inner = document.querySelector(".hero-inner");
  overlay.classList.add("on");
  if (inner) inner.classList.add("on-photo");

  function setBg(el, p) {
    const photo = typeof p === "string" ? p : p.photo;
    const pos = typeof p === "string" ? 50 : (p.pos ?? 50);
    // Quoted and scheme-checked: an unquoted, unvalidated value here could
    // close the url() and append CSS of someone else's choosing.
    const okPhoto = safeUrl(photo);
    el.style.backgroundImage = okPhoto ? `url("${okPhoto.replace(/"/g, "%22")}")` : "none";
    el.style.backgroundPosition = `50% ${pos}%`;
  }

  let idx = 0, useA = true;
  setBg(bgA, photos[0]);
  bgA.classList.add("active");
  if (photos.length < 2) return; // only one photo — nothing to rotate to
  setInterval(() => {
    idx = (idx + 1) % photos.length;
    const nextEl = useA ? bgB : bgA;
    const curEl = useA ? bgA : bgB;
    setBg(nextEl, photos[idx]);
    nextEl.classList.add("active");
    curEl.classList.remove("active");
    useA = !useA;
  }, 6000);
}

function initHeroPhotosAdmin() {
  requireLogin();
  const root = document.querySelector("#hero-photos-admin-root");

  function render() {
    const photos = loadJSON("sabc_hero_photos", []).map(p => typeof p === "string" ? { photo: p, pos: 50 } : p);
    let html = `<p class="field-hint">These rotate behind the homepage welcome text. Add a few, or leave empty to keep the plain background. The focus slider shifts which part shows — it never stretches or distorts the photo.</p>
      <div class="person-grid" style="margin-bottom:20px">`;
    photos.forEach((p, i) => {
      html += `<div class="person-card" style="text-align:center;padding:10px">
        <div class="person-photo" style="height:120px"><img loading="lazy" decoding="async" src="${safeUrl(p.photo)}" style="width:100%;height:100%;object-fit:cover;object-position:50% ${num(p.pos, 50, 0, 100)}%"></div>
        <label style="display:block;font-size:12px;color:var(--muted);margin-top:8px">Focus point <span id="hero-pos-readout-${i}" style="font-weight:700;color:var(--navy)">${p.pos < 34 ? "top" : p.pos > 66 ? "bottom" : "center"}</span></label>
        <input type="range" min="0" max="100" data-hero-pos="${i}" value="${p.pos}" style="width:100%">
        <button type="button" class="button button-light" data-remove-hero-photo="${i}" style="margin:10px auto;display:block">Remove</button>
      </div>`;
    });
    html += `</div>
      <label class="image-upload-slot" for="hero-photo-input" style="height:100px;max-width:300px">+ Add a photo</label>
      <input type="file" accept="image/*" id="hero-photo-input" style="display:none">
      <p id="hero-photos-toast" class="toast"></p>`;
    root.innerHTML = html;
    cmsApplyViewOnlyLock(root);

    document.querySelector("#hero-photo-input").addEventListener("change", e => {
      const file = e.target.files[0];
      if (!file) return;
      compressImage(file, 1400, 0.75).then(dataUrl => {
        const photos = loadJSON("sabc_hero_photos", []).map(p => typeof p === "string" ? { photo: p, pos: 50 } : p);
        photos.push({ photo: dataUrl, pos: 50 });
        saveJSON("sabc_hero_photos", photos);
        cmsLogRawChange("Homepage Photos", "sabc_hero_photos", null, photos.slice(0, -1), photos);
        render();
        const toast = document.querySelector("#hero-photos-toast");
        if (toast) { toast.textContent = "Photo added."; toast.classList.add("show"); }
      }).catch(err => alert("Couldn't process that photo: " + err.message));
    });

    root.querySelectorAll("[data-hero-pos]").forEach(range => range.addEventListener("input", () => {
      const photos = loadJSON("sabc_hero_photos", []).map(p => typeof p === "string" ? { photo: p, pos: 50 } : p);
      const i = Number(range.dataset.heroPos);
      photos[i].pos = Number(range.value);
      const card = range.closest(".person-card");
      const img = card ? card.querySelector(".person-photo img") : null;
      if (img) img.style.objectPosition = `50% ${range.value}%`;
      const readout = document.querySelector(`#hero-pos-readout-${i}`);
      if (readout) readout.textContent = range.value < 34 ? "top" : range.value > 66 ? "bottom" : "center";
      saveJSON("sabc_hero_photos", photos);
    }));

    root.querySelectorAll("[data-remove-hero-photo]").forEach(btn => btn.addEventListener("click", () => {
      const photos = loadJSON("sabc_hero_photos", []).map(p => typeof p === "string" ? { photo: p, pos: 50 } : p);
      photos.splice(Number(btn.dataset.removeHeroPhoto), 1);
      saveJSON("sabc_hero_photos", photos);
      render();
    }));
  }
  render();
}

/* ============================= GALLERY ============================= */
function initGalleryAdmin() {
  requireLogin();
  const root = document.querySelector("#gallery-admin-root");

  function render() {
    const photos = loadJSON("sabc_gallery", []);
    let html = `<div class="person-grid" style="margin-bottom:20px">`;
    photos.forEach(p => {
      html += `<div class="person-card" style="text-align:center;padding:10px">
        <div class="person-photo" style="height:140px;cursor:pointer" data-open-lightbox="${p.id}"><img loading="lazy" decoding="async" src="${safeUrl(p.photo)}" style="width:100%;height:100%;object-fit:cover"></div>
        <input type="text" data-gf="label" data-id="${p.id}" value="${esc(p.label)}" placeholder="Label (e.g. Christmas 2026)" style="margin:10px 0;width:100%;padding:6px;border:1px solid #b9c5d3;border-radius:6px">
        <button type="button" class="button button-light" data-remove-gallery="${p.id}">Remove</button>
        <a class="button button-light" download="church-photo.jpg" href="${safeUrl(p.photo)}" style="margin-top:6px">Download</a>
      </div>`;
    });
    html += `</div>
      <label class="image-upload-slot" for="gallery-photo-input" style="height:100px;max-width:300px">+ Add a photo</label>
      <input type="file" accept="image/*" id="gallery-photo-input" style="display:none">
      <div class="edit-actions"><span></span><button class="button" id="save-gallery-labels" type="button">Save Labels</button></div>
      <p id="gallery-toast" class="toast"></p>
      <div id="gallery-lightbox" class="modal-overlay">
        <div style="max-width:90vw;max-height:85vh;position:relative">
          <button type="button" id="gallery-lightbox-close" class="button button-light" data-allow-view-only style="position:absolute;top:-44px;right:0">Close</button>
          <img loading="lazy" decoding="async" id="gallery-lightbox-img" src="" style="max-width:90vw;max-height:85vh;border-radius:10px;display:block">
        </div>
      </div>`;
    root.innerHTML = html;
    cmsApplyViewOnlyLock(root);

    root.querySelectorAll("[data-open-lightbox]").forEach(el => el.addEventListener("click", () => {
      const p = photos.find(x => x.id === el.dataset.openLightbox);
      document.querySelector("#gallery-lightbox-img").src = p.photo;
      document.querySelector("#gallery-lightbox").classList.add("open");
    }));
    document.querySelector("#gallery-lightbox-close").addEventListener("click", () => {
      document.querySelector("#gallery-lightbox").classList.remove("open");
    });
    document.querySelector("#gallery-lightbox").addEventListener("click", e => {
      if (e.target.id === "gallery-lightbox") e.currentTarget.classList.remove("open");
    });

    document.querySelector("#gallery-photo-input").addEventListener("change", e => {
      const file = e.target.files[0];
      if (!file) return;
      compressImage(file, 1600, 0.8).then(dataUrl => {
        const photos = loadJSON("sabc_gallery", []);
        photos.push({ id: uid(), photo: dataUrl, label: "" });
        saveJSON("sabc_gallery", photos);
        cmsLogRawChange("Gallery", "sabc_gallery", null, photos.slice(0, -1), photos);
        render();
      }).catch(err => alert("Couldn't process that photo: " + err.message));
    });

    root.querySelectorAll("[data-remove-gallery]").forEach(btn => btn.addEventListener("click", () => {
      const photos = loadJSON("sabc_gallery", []).filter(p => p.id !== btn.dataset.removeGallery);
      saveJSON("sabc_gallery", photos);
      render();
    }));

    document.querySelector("#save-gallery-labels").addEventListener("click", () => {
      const photos = loadJSON("sabc_gallery", []);
      root.querySelectorAll('[data-gf="label"]').forEach(input => {
        const p = photos.find(x => x.id === input.dataset.id);
        if (p) p.label = input.value;
      });
      saveJSON("sabc_gallery", photos);
      const toast = document.querySelector("#gallery-toast");
      toast.textContent = "Labels saved.";
      toast.classList.add("show");
    });
  }
  render();
}

function renderGalleryPublic() {
  const root = document.querySelector("#gallery-public-root");
  // This page needs to be logged in — it's not meant for random visitors,
  // just admins pulling photos for slides/bulletins. Since this page lives
  // outside /admin/, it can't reuse requireLogin() directly (that redirects
  // to a relative "login.html", which only works from inside /admin/).
  if (!window.__adminSession || !window.__adminSession.loggedIn) {
    localStorage.setItem("sabc_return_to", "../gallery.html");
    window.location.href = "admin/login.html";
    return;
  }

  function render() {
    const photos = loadJSON("sabc_gallery", []);
    if (!photos.length) {
      root.innerHTML = `<p class="placeholder-lines center">No photos here yet — add some from the admin Gallery page.</p>`;
      return;
    }
    root.innerHTML = `<div class="person-grid">` + photos.map(p => `
      <div class="person-card" style="text-align:center;padding:14px">
        <div class="person-photo" style="height:180px;cursor:pointer" data-open-lightbox="${p.id}"><img loading="lazy" decoding="async" src="${safeUrl(p.photo)}" style="width:100%;height:100%;object-fit:cover"></div>
        <p style="margin:10px 0 6px;font-weight:700;color:var(--navy)">${esc(p.label)}</p>
        <div class="button-row" style="gap:8px">
          <a class="button button-light" download="church-photo.jpg" href="${safeUrl(p.photo)}">Download</a>
          <button type="button" class="button button-light" data-delete-gallery-photo="${p.id}" style="color:#a62929">Delete</button>
        </div>
      </div>`).join("") + `</div>
      <div id="gallery-lightbox" class="modal-overlay">
        <div style="max-width:90vw;max-height:85vh;position:relative">
          <button type="button" id="gallery-lightbox-close" class="button button-light" data-allow-view-only style="position:absolute;top:-44px;right:0">Close</button>
          <img loading="lazy" decoding="async" id="gallery-lightbox-img" src="" style="max-width:90vw;max-height:85vh;border-radius:10px;display:block">
        </div>
      </div>`;
    cmsApplyViewOnlyLock(root);

    root.querySelectorAll("[data-open-lightbox]").forEach(el => el.addEventListener("click", () => {
      const p = photos.find(x => x.id === el.dataset.openLightbox);
      document.querySelector("#gallery-lightbox-img").src = p.photo;
      document.querySelector("#gallery-lightbox").classList.add("open");
    }));
    document.querySelector("#gallery-lightbox-close").addEventListener("click", () => {
      document.querySelector("#gallery-lightbox").classList.remove("open");
    });
    document.querySelector("#gallery-lightbox").addEventListener("click", e => {
      if (e.target.id === "gallery-lightbox") e.currentTarget.classList.remove("open");
    });

    root.querySelectorAll("[data-delete-gallery-photo]").forEach(btn => btn.addEventListener("click", async () => {
      if (!confirm("Delete this photo? This can't be undone.")) return;
      const updated = loadJSON("sabc_gallery", []).filter(p => p.id !== btn.dataset.deleteGalleryPhoto);
      await saveJSON("sabc_gallery", updated);
      render();
    }));
  }
  render();
}

/* ============================= PRAYER REQUESTS (admin) ============================= */
// Same list as the public prayer form, plus "Uncategorized" for anything
// that arrived before categories existed or that the guesser couldn't
// place. Used for the correction dropdown on each request.
const PRAYER_CATEGORIES = [
  "Uncategorized",
  "Health & Healing", "Surgery & Medical Procedures", "Mental Health",
  "Grief & Loss", "Family", "Marriage & Relationships", "Children & Youth",
  "Pregnancy & New Babies", "Work & Employment", "Finances", "Housing",
  "School & Studies", "Guidance & Big Decisions", "Addiction & Recovery",
  "Faith & Spiritual Growth", "Salvation & Loved Ones", "Church & Ministry",
  "Missions & Outreach", "Travel & Safety", "Military & First Responders",
  "Community & Neighbours", "Country & World", "Thanksgiving & Praise",
  "Something Else"
];

function initPrayerRequestsAdmin() {
  requireLogin();
  const root = document.querySelector("#prayer-requests-admin-root");

  async function render() {
    let items;
    try {
      const res = await fetch("/api/prayer-requests", { credentials: "same-origin" });
      if (res.status === 401) { requireLogin(); return; }
      items = await res.json();
    } catch {
      root.innerHTML = "<p class='field-hint'>Couldn't reach the server — is the backend running?</p>";
      return;
    }

    if (!items.length) {
      root.innerHTML = "<p class='field-hint'>No prayer requests yet.</p>";
      return;
    }

    // Group by category so the pastor can work through one theme at a
    // time (all the health ones together, all the family ones, etc.)
    // rather than scrolling a single mixed list.
    const counts = {};
    items.forEach(i => { const cat = i.category || "Uncategorized"; counts[cat] = (counts[cat] || 0) + 1; });
    const cats = Object.keys(counts).sort();

    const filterBar = `<div class="roster-bar" style="margin-bottom:18px">
        <button type="button" class="roster-chip" data-cat-filter="__all" style="font-weight:700">All (${items.length})</button>
        ${cats.map(cat => `<button type="button" class="roster-chip" data-cat-filter="${esc(cat)}">${esc(cat)} (${counts[cat]})</button>`).join("")}
      </div>`;

    root.innerHTML = filterBar + items.map(item => {
      const cat = item.category || "Uncategorized";
      return `
      <div class="log-entry" data-id="${item.id}" data-cat="${esc(cat)}" style="${item.status === "archived" ? "opacity:.6" : ""}">
        <time>${esc(item.submitted)}${item.status === "unread" ? " · <b style='color:var(--blue)'>UNREAD</b>" : item.status === "archived" ? " · archived" : " · read"}</time>
        <p style="margin:4px 0">
          <span class="date-badge" style="display:inline-block;padding:3px 10px;font-size:12px;border-radius:20px">${esc(cat)}</span>
          ${item.category_guessed ? `<span style="font-size:11px;color:var(--muted);margin-left:6px">auto-sorted — correct it below if wrong</span>` : ""}
        </p>
        <p class="log-change"><b>${esc(item.name) || "(anonymous)"}</b>${item.email ? " · " + esc(item.email) : ""}${item.pray_aloud ? " · wants this said aloud in the prayer meeting" : ""}</p>
        <p style="white-space:pre-wrap;margin:10px 0">${esc(item.request)}</p>
        <div class="log-actions">
          ${item.status !== "read" ? `<button type="button" class="text-btn" data-mark-read="${item.id}">Mark read</button>` : ""}
          ${item.status !== "archived" ? `<button type="button" class="text-btn" data-archive="${item.id}">Archive</button>` : `<button type="button" class="text-btn" data-unarchive="${item.id}">Unarchive</button>`}
          <button type="button" class="text-btn" data-delete="${item.id}" style="color:#a62929">Delete</button>
          <select data-set-cat="${item.id}" style="margin-left:8px;font-size:12px">
            ${PRAYER_CATEGORIES.map(o => `<option ${o === cat ? "selected" : ""}>${esc(o)}</option>`).join("")}
          </select>
        </div>
      </div>`;
    }).join("");

    // Filter buttons
    root.querySelectorAll("[data-cat-filter]").forEach(btn => btn.addEventListener("click", () => {
      const want = btn.dataset.catFilter;
      root.querySelectorAll("[data-cat-filter]").forEach(b => b.style.fontWeight = "400");
      btn.style.fontWeight = "700";
      root.querySelectorAll("[data-cat]").forEach(row => {
        row.style.display = (want === "__all" || row.dataset.cat === want) ? "" : "none";
      });
    }));

    // Correcting a category
    root.querySelectorAll("[data-set-cat]").forEach(sel => sel.addEventListener("change", async () => {
      await fetch(`/api/prayer-requests/${sel.dataset.setCat}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
        body: JSON.stringify({ category: sel.value })
      });
      render();
    }));

    async function setStatus(id, status) {
      await fetch(`/api/prayer-requests/${id}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
        body: JSON.stringify({ status })
      });
      render();
    }
    root.querySelectorAll("[data-mark-read]").forEach(b => b.addEventListener("click", () => setStatus(b.dataset.markRead, "read")));
    root.querySelectorAll("[data-archive]").forEach(b => b.addEventListener("click", () => setStatus(b.dataset.archive, "archived")));
    root.querySelectorAll("[data-unarchive]").forEach(b => b.addEventListener("click", () => setStatus(b.dataset.unarchive, "read")));
    root.querySelectorAll("[data-delete]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("Delete this request permanently? This can't be undone.")) return;
      await fetch(`/api/prayer-requests/${b.dataset.delete}`, { method: "DELETE", credentials: "same-origin" });
      render();
    }));
  }
  render();
}

/* ============================= SETTINGS (admin) ============================= */
function initSettingsAdmin() {
  requireLogin();
  const root = document.querySelector("#settings-admin-root");
  const me = cmsGetCurrentAdmin();
  const isFullAdmin = me && me.access === "Full Admin";

  async function render() {
    let status = { hasTotp: false };
    try {
      const res = await fetch("/api/auth/totp-status", { credentials: "same-origin" });
      if (res.ok) status = await res.json();
    } catch {}

    // Does this person have a password of their own yet, or are they
    // still getting in with the shared church one?
    let sess = {};
    try {
      const sres = await fetch("/api/auth/session", { credentials: "same-origin" });
      if (sres.ok) sess = await sres.json();
    } catch {}

    let html = `<div class="role-panel"><h3>Your Account</h3>
      <p class="field-hint">Logged in as <b>${me ? esc(me.name || me.email) : "—"}</b> (${me ? esc(me.access) : "—"})</p>
      </div>

      <div class="role-panel${sess.hasOwnPassword ? "" : " needs-doing"}">
        <h3>Your Own Password</h3>
        ${sess.hasOwnPassword
          ? `<p class="field-hint">You have your own password. Only you know it — nobody else can see it, and changing it affects nobody else.</p>`
          : `<p class="field-hint"><b>You're still using the shared church password.</b> Set your own here. From then on it's yours alone, and the shared one stops working for your login.</p>`}
        <div class="role-row" style="grid-template-columns:1fr">
          <input type="password" id="my-current-password" placeholder="${sess.hasOwnPassword ? "Your current password" : "The shared church password"}" autocomplete="current-password">
        </div>
        <div class="role-row" style="grid-template-columns:1fr 1fr;margin-top:10px">
          <input type="password" id="my-new-password" placeholder="New password (8+ characters)" autocomplete="new-password">
          <input type="password" id="my-new-password-confirm" placeholder="Confirm new password" autocomplete="new-password">
        </div>
        <div class="edit-actions"><span></span><button class="button" id="save-my-password" type="button">${sess.hasOwnPassword ? "Change My Password" : "Set My Password"}</button></div>
        <p id="my-password-message" class="error"></p>
      </div>

      <div class="role-panel">
        <h3>Your Authenticator App</h3>
        <p class="field-hint">This is personal to your own login — setting it up or turning it off never affects anyone else's account.</p>
        <p class="field-hint">${status.hasTotp ? "Currently set up for your account." : "Not set up yet — logging in falls back to email codes for you."}</p>
        <div class="edit-actions"><span></span>
          <button class="button" id="setup-totp-btn" type="button">${status.hasTotp ? "Generate a New QR Code" : "Set Up Authenticator App"}</button>
          ${status.hasTotp ? `<button class="button button-light" id="remove-totp-btn" type="button" style="color:#a62929">Turn Off</button>` : ""}
        </div>
        <div id="totp-qr-area" style="margin-top:16px"></div>
        <p id="totp-message" class="error"></p>
      </div>`;

    if (isFullAdmin) {
      html += `
      <div class="role-panel">
        <h3>Change Shared Password</h3>
        <p class="field-hint">This is the one password everyone uses for the first login step — changing it affects everyone, which is why only Full Admin can do it.</p>
        <div class="role-row" style="grid-template-columns:1fr 1fr">
          <input type="password" id="new-password" placeholder="New password">
          <input type="password" id="new-password-confirm" placeholder="Confirm new password">
        </div>
        <div class="edit-actions"><span></span><button class="button" id="save-password" type="button">Update Password</button></div>
        <p id="password-settings-message" class="error"></p>
      </div>`;
    }

    root.innerHTML = html;

    document.querySelector("#save-my-password").addEventListener("click", async () => {
      const current = document.querySelector("#my-current-password").value;
      const pw1 = document.querySelector("#my-new-password").value;
      const pw2 = document.querySelector("#my-new-password-confirm").value;
      const msg = document.querySelector("#my-password-message");
      if (!current) { msg.className = "error"; msg.textContent = "Enter the password you log in with now."; return; }
      if (pw1 !== pw2) { msg.className = "error"; msg.textContent = "The two new passwords don't match."; return; }
      if (pw1.length < 8) { msg.className = "error"; msg.textContent = "Use at least 8 characters."; return; }
      try {
        const res = await fetch("/api/auth/set-my-password", {
          method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
          body: JSON.stringify({ current, password: pw1 })
        });
        const data = await res.json();
        msg.className = data.ok ? "success" : "error";
        msg.textContent = data.ok ? "Saved. This is your password now — use it next time you log in." : (data.error || "Something went wrong.");
        if (data.ok) setTimeout(render, 1200);
      } catch {
        msg.className = "error";
        msg.textContent = "Couldn't reach the server.";
      }
    });

    if (isFullAdmin) {
      document.querySelector("#save-password").addEventListener("click", async () => {
        const pw1 = document.querySelector("#new-password").value;
        const pw2 = document.querySelector("#new-password-confirm").value;
        const msg = document.querySelector("#password-settings-message");
        if (pw1 !== pw2) { msg.className = "error"; msg.textContent = "Those don't match."; return; }
        if (pw1.length < 8) { msg.className = "error"; msg.textContent = "Use at least 8 characters."; return; }
        try {
          const res = await fetch("/api/auth/change-password", {
            method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
            body: JSON.stringify({ password: pw1 })
          });
          const data = await res.json();
          msg.className = data.ok ? "success" : "error";
          msg.textContent = data.ok ? "Password updated." : (data.error || "Something went wrong.");
          if (data.ok) { document.querySelector("#new-password").value = ""; document.querySelector("#new-password-confirm").value = ""; }
        } catch {
          msg.className = "error";
          msg.textContent = "Couldn't reach the server.";
        }
      });
    }

    document.querySelector("#setup-totp-btn").addEventListener("click", async () => {
      const msg = document.querySelector("#totp-message");
      const qrArea = document.querySelector("#totp-qr-area");
      msg.textContent = "";
      try {
        const res = await fetch("/api/auth/setup-totp", { method: "POST", credentials: "same-origin" });
        const data = await res.json();
        if (!data.ok) { msg.className = "error"; msg.textContent = data.error || "Couldn't set this up."; return; }
        qrArea.innerHTML = `
          <p>Scan this with your authenticator app:</p>
          <img loading="lazy" decoding="async" src="${safeUrl(data.qrCodePng)}" alt="QR code" style="max-width:220px;border-radius:8px">
          <p class="field-hint">Can't scan? Add manually with this key: <code>${data.secret}</code></p>
          <p class="field-hint">This replaces your previous QR code, if you had one — the old one stops working the moment you generate a new one. Doesn't affect anyone else.</p>`;
      } catch {
        msg.className = "error";
        msg.textContent = "Couldn't reach the server.";
      }
    });

    const removeBtn = document.querySelector("#remove-totp-btn");
    if (removeBtn) removeBtn.addEventListener("click", async () => {
      if (!confirm("Turn off your authenticator app option? You'll fall back to email codes.")) return;
      try {
        await fetch("/api/auth/remove-totp", { method: "POST", credentials: "same-origin" });
        render();
      } catch {
        document.querySelector("#totp-message").textContent = "Couldn't reach the server.";
      }
    });
  }
  render();
}

/* ============================= VIDEOS (stash, admin-only) ============================= */
function initVideosAdmin() {
  requireLogin();
  const root = document.querySelector("#videos-admin-root");

  function render() {
    const videos = loadJSON("sabc_videos", []);
    let html = `
      <div class="role-panel" style="margin-top:0">
        <h3>Add a Video Link</h3>
        <div class="role-row" style="grid-template-columns:1fr 1fr">
          <input type="text" id="new-video-label" placeholder="Label (e.g. Sept 14 sermon)">
          <input type="text" id="new-video-url" placeholder="Paste a YouTube or Facebook link">
        </div>
        <div class="edit-actions"><span></span><button class="button" id="add-video-btn" type="button">+ Add Video</button></div>
      </div>
      <div id="videos-list" style="margin-top:20px">`;

    if (!videos.length) {
      html += `<p class="field-hint">No videos stashed yet.</p>`;
    }
    videos.forEach(v => {
      html += `
        <div class="role-panel" data-video-id="${v.id}">
          <div class="role-row" style="grid-template-columns:1fr 1fr">
            <input type="text" data-vf="label" value="${esc(v.label)}" placeholder="Label">
            <input type="text" data-vf="url" value="${esc(v.url)}" placeholder="Video link">
          </div>
          <div style="margin-top:12px;max-width:400px">${videoEmbedHtml(v.url, 220)}</div>
          <div class="edit-actions"><span></span><button type="button" class="text-btn" data-remove-video="${v.id}" style="color:#a62929">Remove</button></div>
        </div>`;
    });
    html += `</div>
      <div class="edit-actions"><span></span><button class="button" id="save-videos" type="button">Apply Changes</button></div>
      <p id="videos-toast" class="toast"></p>`;

    root.innerHTML = html;
    cmsApplyViewOnlyLock(root);

    document.querySelector("#add-video-btn").addEventListener("click", () => {
      const label = document.querySelector("#new-video-label").value.trim();
      const url = document.querySelector("#new-video-url").value.trim();
      if (!url) { alert("Paste a video link first."); return; }
      const videos = loadJSON("sabc_videos", []);
      videos.push({ id: uid(), label, url });
      saveJSON("sabc_videos", videos);
      cmsLogRawChange("Videos", "sabc_videos", null, videos.slice(0, -1), videos);
      render();
    });

    root.querySelectorAll("[data-remove-video]").forEach(btn => btn.addEventListener("click", () => {
      const videos = loadJSON("sabc_videos", []).filter(v => v.id !== btn.dataset.removeVideo);
      saveJSON("sabc_videos", videos);
      render();
    }));

    document.querySelector("#save-videos").addEventListener("click", () => {
      const before = loadJSON("sabc_videos", []);
      const rows = root.querySelectorAll("[data-video-id]");
      const updated = [...rows].map(row => ({
        id: row.dataset.videoId,
        label: row.querySelector('[data-vf="label"]').value,
        url: row.querySelector('[data-vf="url"]').value
      }));
      saveJSON("sabc_videos", updated);
      cmsLogRawChange("Videos", "sabc_videos", null, before, updated);
      const toast = document.querySelector("#videos-toast");
      toast.textContent = "Videos updated.";
      toast.classList.add("show");
    });
  }
  render();
}

/* ============================= NEWSLETTER ============================= */

/* Splits a block of typed text into paragraphs. People write newsletters
   in a plain textarea with blank lines between paragraphs, so honour that
   rather than rendering one solid wall of text. esc() first — this ends up
   as real HTML. */
function newsParagraphs(text) {
  return String(text || "")
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function newsIssueHtml(issue) {
  const msg = issue.message || {};
  const hasMessage = msg.body || msg.name;
  return `
    <article class="news-issue">
      <div class="news-masthead">
        <h2>${esc(issue.title) || "Untitled Issue"}</h2>
        <p class="news-date">${esc(issue.date_label) || ""}</p>
      </div>
      ${issue.cover ? `<img loading="lazy" decoding="async" class="news-cover" src="${safeUrl(issue.cover)}" alt="">` : ""}
      ${issue.intro ? `<div style="font-size:16px;margin-bottom:22px">${newsParagraphs(issue.intro)}</div>` : ""}
      ${hasMessage ? `
        <div class="news-message">
          <div class="news-message-head">
            <p class="from">A message from</p>
            <p class="who">${esc(msg.name) || "Our Pastor"}</p>
            ${msg.role ? `<p class="role">${esc(msg.role)}</p>` : ""}
          </div>
          <div class="news-message-body">
            ${newsParagraphs(msg.body)}
            ${msg.signoff ? `<p class="news-signoff">${esc(msg.signoff)}</p>` : ""}
          </div>
        </div>` : ""}
      ${(issue.articles || []).length ? `
        <div class="news-columns">
          ${(issue.articles || []).map(a => `
            <div class="news-article">
              ${a.photo ? `<img loading="lazy" decoding="async" src="${safeUrl(a.photo)}" alt="">` : ""}
              ${a.heading ? `<h3>${esc(a.heading)}</h3>` : ""}
              ${newsParagraphs(a.body)}
            </div>`).join("")}
        </div>` : ""}
    </article>`;
}

function renderNewsletterPublic() {
  const root = document.querySelector("#newsletter-public-root");
  const issues = loadJSON("sabc_newsletters", []).filter(i => i.published);
  if (!issues.length) {
    root.innerHTML = `<p class="placeholder-lines center">No newsletters posted yet — check back soon.</p>`;
    return;
  }
  // Newest first, by the sortable date if there is one.
  const sorted = issues.slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  function show(idx) {
    const others = sorted.filter((_, i) => i !== idx);
    root.innerHTML = newsIssueHtml(sorted[idx]) +
      (others.length ? `<h2 style="margin:34px 0 14px">Past Issues</h2>` +
        sorted.map((iss, i) => i === idx ? "" : `
          <div class="news-list-item" data-open-issue="${i}">
            ${iss.cover ? `<img loading="lazy" decoding="async" src="${safeUrl(iss.cover)}" alt="">` : ""}
            <div>
              <h3>${esc(iss.title) || "Untitled Issue"}</h3>
              <p class="field-hint" style="margin:2px 0 0">${esc(iss.date_label) || ""}</p>
            </div>
          </div>`).join("") : "");
    root.querySelectorAll("[data-open-issue]").forEach(el => el.addEventListener("click", () => {
      show(Number(el.dataset.openIssue));
      window.scrollTo({ top: 0, behavior: "smooth" });
    }));
  }
  show(0);
}

function initNewsletterAdmin() {
  requireLogin();
  const root = document.querySelector("#newsletter-admin-root");

  function save(issues) {
    saveJSON("sabc_newsletters", issues);
  }

  function render() {
    const issues = loadJSON("sabc_newsletters", []);
    let html = `<div class="edit-actions" style="margin-top:0"><span></span>
        <button class="button" id="add-issue" type="button">+ New Issue</button></div>`;

    if (!issues.length) html += `<p class="field-hint">No issues yet. Click "New Issue" to start one.</p>`;

    issues.forEach((iss, idx) => {
      const msg = iss.message || {};
      html += `
      <div class="role-panel" data-issue="${iss.id}">
        <div class="role-row" style="grid-template-columns:2fr 1fr 1fr">
          <input type="text" data-nf="title" value="${esc(iss.title)}" placeholder="Issue title (e.g. September Newsletter)">
          <input type="date" data-nf="date" value="${esc(iss.date)}">
          <input type="text" data-nf="date_label" value="${esc(iss.date_label)}" placeholder="Shown as (e.g. September 2026)">
        </div>

        <label style="display:block;margin-top:12px">Short intro <span class="field-hint">(optional, appears above the pastor's message)</span></label>
        <textarea data-nf="intro" rows="3" style="width:100%">${esc(iss.intro)}</textarea>

        <label style="display:block;margin-top:12px">Cover photo</label>
        ${iss.cover ? `<img loading="lazy" decoding="async" src="${safeUrl(iss.cover)}" style="max-width:260px;border-radius:8px;display:block;margin-bottom:6px">
          <button type="button" class="text-btn" data-clear-cover="${iss.id}">Remove cover photo</button>` : ""}
        <input type="file" accept="image/*" data-cover-for="${iss.id}">

        <div class="role-panel" style="margin-top:16px">
          <h3>Message from the Pastor</h3>
          <div class="role-row" style="grid-template-columns:1fr 1fr">
            <input type="text" data-mf="name" value="${esc(msg.name)}" placeholder="Name (e.g. Rev. Jane Smith)">
            <input type="text" data-mf="role" value="${esc(msg.role)}" placeholder="Title (e.g. Pastor, St. Andrews Baptist Church)">
          </div>
          <label style="display:block;margin-top:10px">Message <span class="field-hint">(leave a blank line between paragraphs)</span></label>
          <textarea data-mf="body" rows="8" style="width:100%">${esc(msg.body)}</textarea>
          <input type="text" data-mf="signoff" value="${esc(msg.signoff)}" placeholder="Sign-off (e.g. With blessings, Rev. Jane Smith)" style="width:100%;margin-top:10px">
        </div>

        <h3 style="margin-top:18px">Articles</h3>
        <div data-articles-for="${iss.id}">
          ${(iss.articles || []).map(a => `
            <div class="role-panel" data-article="${a.id}">
              <input type="text" data-af="heading" value="${esc(a.heading)}" placeholder="Article heading" style="width:100%">
              <textarea data-af="body" rows="5" style="width:100%;margin-top:8px">${esc(a.body)}</textarea>
              ${a.photo ? `<img loading="lazy" decoding="async" src="${safeUrl(a.photo)}" style="max-width:200px;border-radius:6px;display:block;margin:8px 0 4px">
                <button type="button" class="text-btn" data-clear-article-photo="${iss.id}|${a.id}">Remove photo</button>` : ""}
              <input type="file" accept="image/*" data-article-photo="${iss.id}|${a.id}" style="margin-top:8px">
              <div class="edit-actions"><span></span>
                <button type="button" class="text-btn" data-remove-article="${iss.id}|${a.id}" style="color:#a62929">Remove article</button></div>
            </div>`).join("")}
        </div>
        <button type="button" class="button button-light" data-add-article="${iss.id}">+ Add Article</button>

        <div class="edit-actions" style="margin-top:16px">
          <label style="font-weight:700"><input type="checkbox" data-nf="published" ${iss.published ? "checked" : ""}> Published (visible to the public)</label>
          <span style="flex:1"></span>
          <button type="button" class="text-btn" data-remove-issue="${iss.id}" style="color:#a62929">Delete issue</button>
          <button class="button" type="button" data-save-issue="${iss.id}">Apply Changes</button>
        </div>
        <p class="toast" id="toast-${iss.id}"></p>
      </div>`;
    });
    root.innerHTML = html;
    cmsApplyViewOnlyLock(root);

    document.querySelector("#add-issue").addEventListener("click", () => {
      const issues = loadJSON("sabc_newsletters", []);
      const today = new Date();
      issues.unshift({
        id: uid(),
        title: today.toLocaleDateString(undefined, { month: "long", year: "numeric" }) + " Newsletter",
        date: isoDate(today),
        date_label: today.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
        intro: "", cover: null, published: false,
        message: { name: "", role: "Pastor, St. Andrews Baptist Church", body: "", signoff: "With blessings," },
        articles: []
      });
      save(issues); render();
    });

    function findIssue(list, id) { return list.find(i => i.id === id); }

    root.querySelectorAll("[data-save-issue]").forEach(btn => btn.addEventListener("click", async () => {
      const id = btn.dataset.saveIssue;
      const panel = root.querySelector(`[data-issue="${id}"]`);
      const issues = loadJSON("sabc_newsletters", []);
      const before = JSON.parse(JSON.stringify(issues));
      const iss = findIssue(issues, id);
      if (!iss) return;
      panel.querySelectorAll("[data-nf]").forEach(el => {
        iss[el.dataset.nf] = el.type === "checkbox" ? el.checked : el.value;
      });
      iss.message = iss.message || {};
      panel.querySelectorAll("[data-mf]").forEach(el => { iss.message[el.dataset.mf] = el.value; });
      panel.querySelectorAll("[data-article]").forEach(row => {
        const a = (iss.articles || []).find(x => x.id === row.dataset.article);
        if (a) {
          a.heading = row.querySelector('[data-af="heading"]').value;
          a.body = row.querySelector('[data-af="body"]').value;
        }
      });
      await save(issues);
      cmsLogRawChange("Newsletter — " + (iss.title || "Untitled"), "sabc_newsletters", null, before, issues);
      const toast = document.querySelector(`#toast-${id}`);
      if (toast) { toast.textContent = "Saved."; toast.classList.add("show"); }
    }));

    root.querySelectorAll("[data-remove-issue]").forEach(btn => btn.addEventListener("click", () => {
      if (!confirm("Delete this whole issue? This can't be undone.")) return;
      save(loadJSON("sabc_newsletters", []).filter(i => i.id !== btn.dataset.removeIssue));
      render();
    }));

    root.querySelectorAll("[data-add-article]").forEach(btn => btn.addEventListener("click", () => {
      const issues = loadJSON("sabc_newsletters", []);
      const iss = findIssue(issues, btn.dataset.addArticle);
      if (!iss) return;
      iss.articles = iss.articles || [];
      iss.articles.push({ id: uid(), heading: "", body: "", photo: null });
      save(issues); render();
    }));

    root.querySelectorAll("[data-remove-article]").forEach(btn => btn.addEventListener("click", () => {
      const [issId, artId] = btn.dataset.removeArticle.split("|");
      const issues = loadJSON("sabc_newsletters", []);
      const iss = findIssue(issues, issId);
      if (iss) iss.articles = (iss.articles || []).filter(a => a.id !== artId);
      save(issues); render();
    }));

    root.querySelectorAll("[data-cover-for]").forEach(input => input.addEventListener("change", () => {
      const file = input.files[0]; if (!file) return;
      compressImage(file, 1400, 0.75).then(dataUrl => {
        const issues = loadJSON("sabc_newsletters", []);
        const iss = findIssue(issues, input.dataset.coverFor);
        if (iss) { iss.cover = dataUrl; save(issues); render(); }
      }).catch(err => alert("Couldn't process that photo: " + err.message));
    }));

    root.querySelectorAll("[data-clear-cover]").forEach(btn => btn.addEventListener("click", () => {
      const issues = loadJSON("sabc_newsletters", []);
      const iss = findIssue(issues, btn.dataset.clearCover);
      if (iss) { iss.cover = null; save(issues); render(); }
    }));

    root.querySelectorAll("[data-article-photo]").forEach(input => input.addEventListener("change", () => {
      const file = input.files[0]; if (!file) return;
      const [issId, artId] = input.dataset.articlePhoto.split("|");
      compressImage(file, 1000, 0.75).then(dataUrl => {
        const issues = loadJSON("sabc_newsletters", []);
        const iss = findIssue(issues, issId);
        const a = iss && (iss.articles || []).find(x => x.id === artId);
        if (a) { a.photo = dataUrl; save(issues); render(); }
      }).catch(err => alert("Couldn't process that photo: " + err.message));
    }));

    root.querySelectorAll("[data-clear-article-photo]").forEach(btn => btn.addEventListener("click", () => {
      const [issId, artId] = btn.dataset.clearArticlePhoto.split("|");
      const issues = loadJSON("sabc_newsletters", []);
      const iss = findIssue(issues, issId);
      const a = iss && (iss.articles || []).find(x => x.id === artId);
      if (a) { a.photo = null; save(issues); render(); }
    }));
  }
  render();
}

/* ============================= MINISTRIES ============================= */
/* A repeatable page type rather than a free-form page builder. Admins can
   create as many ministry pages as they like — each one gets its own URL
   (ministries.html?p=young-adults) and the same reliable layout, so a new
   page can never come out broken or off-brand the way an arbitrary
   page-builder lets happen. */

function ministrySlug(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "group";
}

function renderMinistriesPublic() {
  const root = document.querySelector("#ministries-root");
  const all = loadJSON("sabc_ministries", []).filter(m => m.published);
  const wanted = new URLSearchParams(window.location.search).get("p");

  if (!all.length) {
    root.innerHTML = `<p class="placeholder-lines center">Ministry information is being updated — please check back soon.</p>`;
    return;
  }

  // ?p=slug shows one ministry's own page; no parameter shows the index.
  const one = wanted && all.find(m => ministrySlug(m.name) === wanted);
  if (one) {
    document.querySelector("#ministry-hero-title").textContent = one.name;
    document.querySelector("#ministry-hero-sub").textContent = one.meets || "";
    document.title = one.name + " | St. Andrews Baptist Church";
    root.innerHTML = `
      <p><a class="text-link" href="ministries.html">← All ministries</a></p>
      ${one.cover ? `<img loading="lazy" decoding="async" src="${safeUrl(one.cover)}" alt="" style="width:100%;max-height:360px;object-fit:cover;border-radius:12px;margin:14px 0 22px;display:block">` : ""}
      <div class="split">
        <div>
          ${newsParagraphs(one.description)}
          ${one.leader ? `<p class="field-hint"><strong>Contact:</strong> ${esc(one.leader)}${one.leader_contact ? " · " + esc(one.leader_contact) : ""}</p>` : ""}
        </div>
        <div class="card">
          <h3>When we meet</h3>
          <p>${esc(one.meets) || "Times to be announced."}</p>
          ${one.location ? `<p class="field-hint">${esc(one.location)}</p>` : ""}
        </div>
      </div>
      ${(one.photos || []).length ? `
        <h2 style="margin-top:34px">Photos</h2>
        <div class="person-grid">
          ${(one.photos || []).map((ph, i) => `
            <div class="person-card" style="padding:0;cursor:pointer" data-ministry-photo="${i}">
              <div class="person-photo" style="aspect-ratio:4/3"><img loading="lazy" decoding="async" src="${safeUrl(ph)}" alt="" style="width:100%;height:100%;object-fit:cover"></div>
            </div>`).join("")}
        </div>
        <div id="ministry-lightbox" class="modal-overlay">
          <div style="max-width:90vw;max-height:85vh;position:relative">
            <button type="button" id="ministry-lightbox-close" class="button button-light" style="position:absolute;top:-44px;right:0">Close</button>
            <img loading="lazy" decoding="async" id="ministry-lightbox-img" src="" style="max-width:90vw;max-height:85vh;border-radius:10px;display:block">
          </div>
        </div>` : ""}`;

    root.querySelectorAll("[data-ministry-photo]").forEach(el => el.addEventListener("click", () => {
      document.querySelector("#ministry-lightbox-img").src = one.photos[Number(el.dataset.ministryPhoto)];
      document.querySelector("#ministry-lightbox").classList.add("open");
    }));
    const close = document.querySelector("#ministry-lightbox-close");
    if (close) close.addEventListener("click", () => document.querySelector("#ministry-lightbox").classList.remove("open"));
    const overlay = document.querySelector("#ministry-lightbox");
    if (overlay) overlay.addEventListener("click", e => { if (e.target.id === "ministry-lightbox") overlay.classList.remove("open"); });
    return;
  }

  // Index of all ministries
  root.innerHTML = `<div class="card-grid three">
    ${all.map(m => `
      <a class="card" href="ministries.html?p=${encodeURIComponent(ministrySlug(m.name))}" style="display:block">
        ${m.cover ? `<img loading="lazy" decoding="async" src="${safeUrl(m.cover)}" alt="" style="width:100%;height:150px;object-fit:cover;border-radius:8px;margin-bottom:12px;display:block">` : ""}
        <h3>${esc(m.name)}</h3>
        <p>${esc(m.meets)}</p>
        <p class="text-link">Learn more →</p>
      </a>`).join("")}
  </div>`;
}

function initMinistriesAdmin() {
  requireLogin();
  const root = document.querySelector("#ministries-admin-root");

  function render() {
    const items = loadJSON("sabc_ministries", []);
    let html = `<div class="edit-actions" style="margin-top:0"><span></span>
      <button class="button" id="add-ministry" type="button">+ New Ministry Page</button></div>`;
    if (!items.length) html += `<p class="field-hint">No ministry pages yet. Click "New Ministry Page" to make one.</p>`;

    items.forEach(m => {
      html += `
      <div class="role-panel" data-ministry="${m.id}">
        <div class="role-row" style="grid-template-columns:1fr 1fr">
          <input type="text" data-mnf="name" value="${esc(m.name)}" placeholder="Name (e.g. Young Adults)">
          <input type="text" data-mnf="meets" value="${esc(m.meets)}" placeholder="When (e.g. Fridays at 6:00 PM)">
        </div>
        <div class="role-row" style="grid-template-columns:1fr 1fr;margin-top:10px">
          <input type="text" data-mnf="leader" value="${esc(m.leader)}" placeholder="Leader / contact name">
          <input type="text" data-mnf="leader_contact" value="${esc(m.leader_contact)}" placeholder="Their email or phone (optional)">
        </div>
        <input type="text" data-mnf="location" value="${esc(m.location)}" placeholder="Where (e.g. Church Hall)" style="width:100%;margin-top:10px">

        <label style="display:block;margin-top:12px">Description <span class="field-hint">(leave a blank line between paragraphs)</span></label>
        <textarea data-mnf="description" rows="6" style="width:100%">${esc(m.description)}</textarea>

        <label style="display:block;margin-top:12px">Cover photo</label>
        ${m.cover ? `<img loading="lazy" decoding="async" src="${safeUrl(m.cover)}" style="max-width:240px;border-radius:8px;display:block;margin-bottom:6px">
          <button type="button" class="text-btn" data-clear-mcover="${m.id}">Remove cover</button>` : ""}
        <input type="file" accept="image/*" data-mcover-for="${m.id}">

        <label style="display:block;margin-top:14px">Photo gallery</label>
        <div class="person-grid" style="margin-bottom:10px">
          ${(m.photos || []).map((ph, i) => `
            <div class="person-card" style="padding:8px;text-align:center">
              <div class="person-photo" style="aspect-ratio:4/3"><img loading="lazy" decoding="async" src="${safeUrl(ph)}" style="width:100%;height:100%;object-fit:cover"></div>
              <button type="button" class="text-btn" data-remove-mphoto="${m.id}|${i}" style="color:#a62929;margin-top:6px">Remove</button>
            </div>`).join("")}
        </div>
        <input type="file" accept="image/*" data-mphoto-for="${m.id}">

        <div class="edit-actions" style="margin-top:16px">
          <label style="font-weight:700"><input type="checkbox" data-mnf="published" ${m.published ? "checked" : ""}> Published</label>
          <span style="flex:1"></span>
          <a class="text-btn" href="../ministries.html?p=${encodeURIComponent(ministrySlug(m.name))}" target="_blank">View page →</a>
          <button type="button" class="text-btn" data-remove-ministry="${m.id}" style="color:#a62929">Delete</button>
          <button class="button" type="button" data-save-ministry="${m.id}">Apply Changes</button>
        </div>
        <p class="toast" id="mtoast-${m.id}"></p>
      </div>`;
    });
    root.innerHTML = html;
    cmsApplyViewOnlyLock(root);

    const find = (list, id) => list.find(x => x.id === id);

    document.querySelector("#add-ministry").addEventListener("click", () => {
      const items = loadJSON("sabc_ministries", []);
      items.push({ id: uid(), name: "New Ministry", meets: "", leader: "", leader_contact: "",
                   location: "", description: "", cover: null, photos: [], published: false });
      saveJSON("sabc_ministries", items); render();
    });

    root.querySelectorAll("[data-save-ministry]").forEach(btn => btn.addEventListener("click", async () => {
      const id = btn.dataset.saveMinistry;
      const panel = root.querySelector(`[data-ministry="${id}"]`);
      const items = loadJSON("sabc_ministries", []);
      const before = JSON.parse(JSON.stringify(items));
      const m = find(items, id);
      if (!m) return;
      panel.querySelectorAll("[data-mnf]").forEach(el => {
        m[el.dataset.mnf] = el.type === "checkbox" ? el.checked : el.value;
      });
      await saveJSON("sabc_ministries", items);
      cmsLogRawChange("Ministry — " + (m.name || "Untitled"), "sabc_ministries", null, before, items);
      const t = document.querySelector(`#mtoast-${id}`);
      if (t) { t.textContent = "Saved."; t.classList.add("show"); }
      render();
    }));

    root.querySelectorAll("[data-remove-ministry]").forEach(btn => btn.addEventListener("click", () => {
      if (!confirm("Delete this ministry page? This can't be undone.")) return;
      saveJSON("sabc_ministries", loadJSON("sabc_ministries", []).filter(x => x.id !== btn.dataset.removeMinistry));
      render();
    }));

    root.querySelectorAll("[data-mcover-for]").forEach(input => input.addEventListener("change", () => {
      const file = input.files[0]; if (!file) return;
      compressImage(file, 1400, 0.75).then(d => {
        const items = loadJSON("sabc_ministries", []);
        const m = find(items, input.dataset.mcoverFor);
        if (m) { m.cover = d; saveJSON("sabc_ministries", items); render(); }
      }).catch(e => alert("Couldn't process that photo: " + e.message));
    }));

    root.querySelectorAll("[data-clear-mcover]").forEach(btn => btn.addEventListener("click", () => {
      const items = loadJSON("sabc_ministries", []);
      const m = find(items, btn.dataset.clearMcover);
      if (m) { m.cover = null; saveJSON("sabc_ministries", items); render(); }
    }));

    root.querySelectorAll("[data-mphoto-for]").forEach(input => input.addEventListener("change", () => {
      const file = input.files[0]; if (!file) return;
      compressImage(file, 1200, 0.75).then(d => {
        const items = loadJSON("sabc_ministries", []);
        const m = find(items, input.dataset.mphotoFor);
        if (m) { m.photos = m.photos || []; m.photos.push(d); saveJSON("sabc_ministries", items); render(); }
      }).catch(e => alert("Couldn't process that photo: " + e.message));
    }));

    root.querySelectorAll("[data-remove-mphoto]").forEach(btn => btn.addEventListener("click", () => {
      const [id, idx] = btn.dataset.removeMphoto.split("|");
      const items = loadJSON("sabc_ministries", []);
      const m = find(items, id);
      if (m) { (m.photos || []).splice(Number(idx), 1); saveJSON("sabc_ministries", items); render(); }
    }));
  }
  render();
}


/* ============================= HELP PAGE ============================= */
/* The help content is plain HTML in admin/help.html — no JavaScript needed
   to read it, so it still works if anything here fails. This only adds
   filtering on top: type what you're trying to do, see the matching
   sections. Matching a section opens it, so the answer is right there. */
function initHelpSearch() {
  requireLogin();
  const box = document.querySelector("#help-search");
  const items = [...document.querySelectorAll(".help-item")];
  const empty = document.querySelector("#help-no-results");

  function apply() {
    const q = box.value.trim().toLowerCase();
    let shown = 0;
    items.forEach(item => {
      const match = !q || item.textContent.toLowerCase().includes(q);
      item.hidden = !match;
      if (match) {
        shown++;
        // Open matches while searching so the answer is visible straight
        // away; collapse back to titles-only when the box is cleared.
        item.open = !!q;
      }
    });
    if (empty) empty.hidden = shown > 0;
  }

  box.addEventListener("input", apply);
  box.addEventListener("search", apply);
}
