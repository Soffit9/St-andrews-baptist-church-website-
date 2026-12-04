/* ---------------------------------------------------------------------
   The floating help button.

   One launcher in the bottom-left corner of every page, public and admin,
   that opens a small panel for asking a question about the site.

   Three things worth knowing about how this is built:

   It is injected rather than pasted into thirty HTML files. One copy means
   one place to fix, and no chance of twenty-nine pages drifting out of
   step with the thirtieth.

   It only ever ANSWERS. Making changes stays on the Dashboard, where the
   before-and-after preview has room to be read properly. A floating panel
   is the wrong place to approve an edit to the live site — too small to
   show what is changing, and too easy to click through without reading.

   And it never answers as a person. Whatever avatar the church picks, a
   question that turns spiritual or personal gets handed to the Pastor
   rather than answered in character. A church website's helper gets asked
   real questions by people having a hard night, and the honest response to
   those is a human being, not this.
   --------------------------------------------------------------------- */
(function () {
  "use strict";

  // The login page is the one place it would be noise: there is nothing to
  // help with until you are in, and a stray panel over a password field is
  // the last thing anyone needs.
  if (/\/admin\/login\.html?$/.test(location.pathname)) return;

  var OPEN_LABEL = "Need help finding something?";

  function svg(body, size) {
    return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size +
      '" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
      'focusable="false">' + body + "</svg>";
  }

  // The default face. `helper_avatar` in the site content can replace it
  // with an image, so the church can choose without anyone editing code.
  var ICON_DEFAULT = svg('<path d="M21 11.8c0 3.8-4 6.9-9 6.9-.9 0-1.8-.1-2.6-.3' +
    'L4 20.5l1.6-3.8C4 15.4 3 13.7 3 11.8 3 8 7 4.9 12 4.9s9 3.1 9 6.9z"/>' +
    '<path d="M9.6 10.1a2.5 2.5 0 0 1 4.9.6c0 1.7-2.4 1.9-2.4 3.5M12 16.4v.01"/>', 24);
  var ICON_CLOSE = svg('<path d="M6 6l12 12M18 6L6 18"/>', 20);

  var launcher, panel, input, sendBtn, out, titleEl;
  var open = false;

  function build(avatarUrl, title) {
    launcher = document.createElement("button");
    launcher.type = "button";
    launcher.className = "helper-launch";
    launcher.setAttribute("aria-label", OPEN_LABEL);
    launcher.setAttribute("aria-expanded", "false");
    launcher.innerHTML = avatarUrl
      ? '<img src="" alt="" class="helper-face">'
      : ICON_DEFAULT;
    if (avatarUrl) launcher.querySelector("img").src = avatarUrl;

    panel = document.createElement("div");
    panel.className = "helper-panel";
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Help with this website");

    var head = document.createElement("div");
    head.className = "helper-head";
    titleEl = document.createElement("strong");
    titleEl.textContent = title || "Need a hand?";
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "helper-close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.innerHTML = ICON_CLOSE;
    head.appendChild(titleEl);
    head.appendChild(closeBtn);

    var body = document.createElement("div");
    body.className = "helper-body";

    var intro = document.createElement("p");
    intro.className = "helper-intro";
    intro.textContent = "Ask about anything on this website — service times, " +
      "events, how to get in touch.";

    var form = document.createElement("form");
    form.className = "helper-form";
    input = document.createElement("input");
    input.type = "text";
    input.maxLength = 600;
    input.autocomplete = "off";
    input.placeholder = "What time is the Sunday service?";
    input.setAttribute("aria-label", "Your question");
    sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "button";
    sendBtn.textContent = "Ask";
    form.appendChild(input);
    form.appendChild(sendBtn);

    out = document.createElement("div");
    out.className = "helper-answer";
    out.hidden = true;

    var note = document.createElement("p");
    note.className = "helper-note";
    note.innerHTML = "Answers come from what is already on this website. " +
      "Please don't type a password or personal details here. To reach " +
      'someone directly, use the <a href="/contact.html">contact page</a>.';

    body.appendChild(intro);
    body.appendChild(form);
    body.appendChild(out);
    body.appendChild(note);
    panel.appendChild(head);
    panel.appendChild(body);

    document.body.appendChild(launcher);
    document.body.appendChild(panel);

    launcher.addEventListener("click", toggle);
    closeBtn.addEventListener("click", function () { setOpen(false); });
    form.addEventListener("submit", ask);
    // Escape closes it, which people expect of anything that floats.
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && open) { setOpen(false); launcher.focus(); }
    });
  }

  function setOpen(next) {
    open = next;
    panel.hidden = !next;
    launcher.classList.toggle("is-open", next);
    launcher.setAttribute("aria-expanded", String(next));
    launcher.innerHTML = next ? ICON_CLOSE : launcher.dataset.face || ICON_DEFAULT;
    if (next) setTimeout(function () { input.focus(); }, 40);
  }
  function toggle() { setOpen(!open); }

  function show(text, kind) {
    out.textContent = text;
    out.className = "helper-answer" + (kind ? " is-" + kind : "");
    out.hidden = false;
  }

  async function ask(e) {
    e.preventDefault();
    var question = input.value.trim();
    if (!question) { input.focus(); return; }
    sendBtn.disabled = true;
    var label = sendBtn.textContent;
    sendBtn.textContent = "Asking…";
    show("Thinking…", "waiting");
    try {
      var res = await fetch("/api/ai/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ question: question })
      });
      var data = await res.json();
      if (data.ok) show(data.answer);
      else if (data.off) { setOpen(false); launcher.remove(); panel.remove(); }
      else show(data.error || "Something went wrong. Please try again.", "error");
    } catch (err) {
      show("Couldn't reach the church's server just now. Please try again " +
           "in a moment.", "error");
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = label;
    }
  }

  // Nothing appears at all until the Pi says the assistant is switched on
  // and that the public half is enabled. No key, no button — same rule the
  // rest of the assistant already follows.
  fetch("/api/ai/status", { credentials: "same-origin" })
    .then(function (r) { return r.json(); })
    .then(function (s) {
      if (!s || !s.enabled || !s.public) return;
      var store = (window.__serverStore && window.__serverStore.sabc_content) || {};
      var g = store.global || {};
      build(g.helper_avatar || "", g.helper_title || "");
      if (g.helper_avatar) launcher.dataset.face = launcher.innerHTML;
    })
    .catch(function () { /* no backend, or switched off: stay invisible */ });
})();
