const paths = {
  home: "M3 10l9-7 9 7v10H3z M9 20v-7h6v7",
  tasks: "M9 5h11M9 12h11M9 19h11M3 5l1 1 2-3M3 12l1 1 2-3M3 19l1 1 2-3",
  focus: "M12 3a9 9 0 1 0 9 9M12 3v4M21 12h-4M12 12l4-5",
  chart: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  leaf: "M20 3c1 10-4 16-10 15S2 8 20 3zM6 19l8-9",
  settings:
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M10 3h4l1 3 3 1 3 3v4l-3 1-1 3-3 3h-4l-1-3-3-1-3-3v-4l3-1 1-3z",
  arrow: "M5 12h14M14 7l5 5-5 5",
  chevron: "M9 5l7 7-7 7",
  calendar: "M5 3v4M19 3v4M3 9h18M3 5h18v16H3z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6l4 2",
  plus: "M12 5v14M5 12h14",
  check: "M5 12l4 4L19 6",
  play: "M8 5l11 7-11 7z",
  pause: "M8 5v14M16 5v14",
  spark: "M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  up: "M6 15l5-5 4 4 5-7M15 7h5v5",
  heart: "M12 20S2 14 2 8a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 6-10 12-10 12z",
  lock: "M5 10h14v11H5zM8 10V6a4 4 0 0 1 8 0v4",
  bell: "M6 9a6 6 0 0 1 12 0v7l2 2H4l2-2zM10 21h4",
  search: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M15 15l6 6",
  close: "M5 5l14 14M19 5L5 19",
  download: "M12 3v12M7 10l5 5 5-5M4 16v5h16v-5",
  reset: "M4 10a8 8 0 1 1 0 5M4 3v7h7",
  menu: "M4 6h16M4 12h16M4 18h16",
  book: "M3 4h7l2 2 2-2h7v16h-7l-2 1-2-1H3zM12 6v15",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v6M12 7h.01",
};
const icon = (name) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || paths.leaf}"/></svg>`;
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
let user = null,
  csrf = "",
  preferences = {},
  tasks = [],
  projects = [],
  sessions = [],
  checkins = [],
  devices = [],
  plans = [],
  authEvents = [],
  report = null,
  mlReport = null,
  view = "overview",
  authMode = "login",
  selectedDate = "",
  search = "",
  loadedAt = Date.now(),
  pendingStart = null;
let companion = { installed: false, message: "Checking browser companion…" };
let activityLog = { items: [], next: null }, activityCursor = null, liveBusy = false;
let rhythm = null;
let taskView = "list";
let taskFilter = "all";
let zenMode = false;
let paletteOpen = false;
let paletteQuery = "";
let paletteIdx = 0;
let breatherTimer = null;
let bannerCompact =
  typeof localStorage !== "undefined" && localStorage.getItem("steady-banner-compact") === "1";
let projectFilter = "";
let completedChimeSessionId = null;

function clearBreather() {
  if (breatherTimer) {
    clearInterval(breatherTimer);
    breatherTimer = null;
  }
}

/** Local Web Audio synthesizer for distraction-masking focus ambience (zero external assets). */
const soundscape = (() => {
  let ctx = null;
  let gainNode = null;
  let stopFns = [];
  let mode = "off";
  let volume = 0.35;

  function cleanup() {
    for (const fn of stopFns) {
      try { fn(); } catch {}
    }
    stopFns = [];
  }

  function ensureContext() {
    const AC = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
    if (!AC) throw new Error("Ambient audio is unavailable in this browser.");
    if (!ctx) {
      ctx = new AC();
      gainNode = ctx.createGain();
      gainNode.gain.value = volume;
      gainNode.connect(ctx.destination);
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  }

  function startNoise(filterType, freq, q = 0.7, lfoHz = 0, lfoDepth = 0) {
    const c = ensureContext();
    const len = c.sampleRate * 2;
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.025 * white) / 1.025;
      data[i] = last * 3.2;
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = c.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;

    const subGain = c.createGain();
    subGain.gain.value = filterType === "lowpass" ? 0.9 : 0.75;

    src.connect(filter);
    filter.connect(subGain);
    subGain.connect(gainNode);

    let lfo = null;
    if (lfoHz > 0) {
      lfo = c.createOscillator();
      const lfoGain = c.createGain();
      lfo.frequency.value = lfoHz;
      lfoGain.gain.value = lfoDepth;
      lfo.connect(lfoGain);
      lfoGain.connect(subGain.gain);
      lfo.start();
    }
    src.start();
    stopFns.push(() => {
      src.stop();
      src.disconnect();
      if (lfo) {
        lfo.stop();
        lfo.disconnect();
      }
      filter.disconnect();
      subGain.disconnect();
    });
  }

  function startHum() {
    const c = ensureContext();
    for (const [freq, amp] of [[174, 0.22], [261.63, 0.12], [348, 0.06]]) {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      g.gain.value = amp;
      osc.connect(g);
      g.connect(gainNode);
      osc.start();
      stopFns.push(() => {
        osc.stop();
        osc.disconnect();
        g.disconnect();
      });
    }
  }

  function setMode(next) {
    const normalized = ["off", "brown", "rain", "hum"].includes(next) ? next : "off";
    cleanup();
    mode = normalized;
    if (normalized === "brown") startNoise("lowpass", 320, 0.8);
    else if (normalized === "rain") startNoise("bandpass", 880, 0.55, 0.18, 0.16);
    else if (normalized === "hum") startHum();
  }

  function setVolume(v) {
    const n = Math.min(1, Math.max(0, Number(v)));
    if (!Number.isFinite(n)) return;
    volume = n;
    if (gainNode && ctx) gainNode.gain.setTargetAtTime(volume, ctx.currentTime, 0.03);
  }

  return {
    getMode: () => mode,
    getVolume: () => volume,
    setMode,
    setVolume,
    stop: () => setMode("off"),
    chime: () => {
      try {
        const c = ensureContext();
        const t0 = c.currentTime;
        for (const [offset, freq] of [[0, 523.25], [0.22, 659.25]]) {
          const osc = c.createOscillator();
          const g = c.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, t0 + offset);
          g.gain.setValueAtTime(0.0001, t0 + offset);
          g.gain.exponentialRampToValueAtTime(0.09, t0 + offset + 0.04);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.95);
          osc.connect(g);
          g.connect(c.destination);
          osc.start(t0 + offset);
          osc.stop(t0 + offset + 1.0);
        }
      } catch {}
    },
  };
})();
function extension(action, extra = {}) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { window.removeEventListener("message", receive); reject(new Error("Install or reload the Steady extension, then reload this page.")); }, action === "status" ? 6500 : 20000);
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== "steady-companion" || event.data.id !== id) return;
      clearTimeout(timer); window.removeEventListener("message", receive);
      if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data);
    }
    window.addEventListener("message", receive);
    window.postMessage({ source: "steady-app", id, action, ...extra }, location.origin);
  });
}
async function checkCompanion() {
  try { companion = await extension("status"); }
  catch (e) { companion = { installed: false, message: e.message }; }
  const panel = document.getElementById("tracking-connection");
  if (panel && user) {
    panel.className = "card tracking-connection" + (isCompactBanner() ? " compact" : "");
    panel.innerHTML = connectionContent();
  }
}
function isCompactBanner() {
  return !companion.installed && bannerCompact && !["activity", "settings"].includes(view);
}
function connectionContent() {
  if (isCompactBanner()) {
    return `<div class="compact-banner-row"><span class="dot"></span><span>Browser companion optional</span><span class="muted">· Tasks, timers &amp; plans work without Chrome extension.</span></div><div class="row"><button type="button" class="btn text" data-action="toggle-banner">Show setup</button></div>`;
  }
  const ours = companion.userId === user?.id;
  const fresh = companion.lastSync && Date.now() - companion.lastSync < 90000;
  const bannedN = (preferences?.banned_domains || []).length || companion.bannedCount || 0;
  const label = !companion.installed ? "Browser companion needed" : !ours ? "Connect this browser" : !companion.enabled ? "Tracking paused" : !fresh ? "Waiting for activity sync" : "Browser tracking connected";
  const message = !companion.installed ? "Load this project’s extension folder at chrome://extensions, then reload Steady." : !ours ? "Connect once to log foreground domains to this account. It reconnects automatically on future visits." : `${companion.message || "Ready"}${companion.enabled && companion.observationMessage ? ` · ${companion.observationMessage}` : ""}${companion.queued ? ` · ${companion.queued} events waiting to upload` : ""}${bannedN ? ` · ${bannedN} banned site${bannedN === 1 ? "" : "s"} guarded` : ""}`;
  return `<div><strong><span class="dot"></span> ${label}</strong><p class="notice">${esc(message)}</p></div><div class="row">${companion.installed ? btn(!ours ? "connect-browser" : companion.enabled ? "pause-browser" : "enable-browser", !ours ? "Connect & enable tracking" : companion.enabled ? "Pause tracking" : "Enable tracking", "soft") : btn("check-browser", "Check connection", "soft")}${!companion.installed && !["activity", "settings"].includes(view) ? `<button type="button" class="btn text" data-action="toggle-banner">Hide</button>` : ""}${btn("nav-activity", "Activity log", "text")}</div>`;
}
async function syncBannedToExtension(domains = preferences?.banned_domains || []) {
  try {
    if (typeof window !== "undefined" && companion?.installed) {
      await extension("sync_banned", { bannedDomains: domains });
    }
  } catch {}
}
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
function normalizeDomainInput(raw) {
  const tokens = String(raw || "").split(/[\s,]+/).filter(Boolean);
  const out = [];
  for (const tok of tokens) {
    let host = tok.trim().toLowerCase();
    if (/^https?:\/\//.test(host)) {
      try { host = new URL(host).hostname.toLowerCase(); } catch { return { error: "Enter valid domain names or URLs." }; }
    } else if (host.includes("/")) {
      host = host.split("/")[0];
    }
    host = host.replace(/^www\./, "");
    if (["localhost", "127.0.0.1", "[::1]"].includes(host)) return { error: "Local workspace host cannot be banned." };
    if (!HOST_RE.test(host) || host.length > 253) return { error: "Enter valid domains like youtube.com or reddit.com." };
    out.push(host);
  }
  return { domains: [...new Set(out)] };
}
function connectionPanel() { return `<section id="tracking-connection" class="card tracking-connection${isCompactBanner() ? " compact" : ""}" aria-live="polite">${connectionContent()}</section>`; }
function domainFields(t = {}) {
  return `<label class="field"><span>Required domains (optional)</span><input name="required_domains" value="${esc((t.required_domains || []).join(", "))}" placeholder="leetcode.com, developer.mozilla.org" ${t.rules_locked ? "readonly" : ""}><small>Comma-separated domains; subdomains count. With domains, target minutes must be verified while a focus session runs. ${t.rules_locked ? "Rules are locked after the first session." : "Leave blank for a manual timer."}</small><p class="field-error" data-error-for="required_domains" role="alert"></p></label>`;
}
const parseDomains = value => [...new Set(String(value || "").toLowerCase().split(/[\s,]+/).filter(Boolean))].sort();
const verified = s => !!s?.required_domains?.length;
function goalProgress(t) {
  if (!verified(t)) return "";
  const target = t.estimated_minutes * 60, seconds = t.verified_seconds || 0;
  return `<div class="goal-progress"><div><strong>${time(seconds)} / ${time(target)} verified</strong><span>${seconds >= target ? "Time goal met" : time(target - seconds) + " still needed"}</span></div><progress value="${Math.min(seconds, target)}" max="${target}" aria-label="Verified task time"></progress><small>${esc(t.required_domains.join(" · "))}</small></div>`;
}
const $ = (s) => document.querySelector(s);
const time = (s) =>
  `${String(Math.floor(Math.max(0, s) / 60)).padStart(2, "0")}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, "0")}`;
const mins = (s) => `${Math.floor((s || 0) / 60)} min`;
const stamp = (s) =>
  new Date(s).toLocaleString("en-IN", {
    timeZone: user?.timezone || "UTC",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
function localDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone:
      user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
let toastId;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").classList.add("visible");
  if (typeof clearTimeout === "function") clearTimeout(toastId);
  if (typeof setTimeout === "function") {
    toastId = setTimeout(() => $("#toast").classList.remove("visible"), 5000);
  }
}
async function api(path, method = "GET", data) {
  const r = await fetch("/api" + path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(data ? { "Content-Type": "application/json" } : {}),
      ...(method !== "GET" ? { "X-CSRF-Token": csrf } : {}),
    },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const b = await r
    .json()
    .catch(() => ({ error: "Unexpected server response" }));
  if (!r.ok) {
    if (
      r.status === 401 &&
      !path.startsWith("/auth/") &&
      !(path === "/account" && b.fields?.password)
    ) {
      user = null;
      render();
    }
    const err = new Error(b.error || "Request failed");
    err.status = r.status;
    err.fields = b.fields || {};
    throw err;
  }
  return b;
}
let refreshGeneration = 0;
async function refresh({ background = false } = {}) {
  const generation = ++refreshGeneration, accountId = user?.id;
  const result = await Promise.all([
      api("/tasks"),
      api("/projects"),
      api("/focus"),
      api("/checkins"),
      api("/devices"),
      api("/plans?date=" + selectedDate),
      api("/auth/events"),
      api("/reports/daily?date=" + selectedDate),
      api("/ml/analysis?date=" + selectedDate),
      api("/activity?" + new URLSearchParams({ date: selectedDate, ...(activityCursor || {}) })),
      api("/reports/rhythm?days=14"),
    ]);
  if (generation !== refreshGeneration || user?.id !== accountId) return;
  [tasks, projects, sessions, checkins, devices, plans, authEvents, report, mlReport, activityLog, rhythm] = result;
  loadedAt = Date.now();
  void syncBannedToExtension(preferences?.banned_domains || []);
  if (background && ($("#modal").open || document.querySelector('form[data-dirty="true"]') || document.activeElement?.matches("input,textarea,select"))) return;
  render();
}
async function boot() {
  try {
    const r = await api("/me");
    user = r.user;
    csrf = r.csrf;
    preferences = r.preferences;
    selectedDate = localDate();
    await refresh();
    void checkCompanion();
  } catch (e) {
    if (!user) render();
    else
      $("#app").innerHTML =
        `<main class="error-panel card"><h1>We couldn’t load your workspace.</h1><p>${esc(e.message)}</p><button class="btn primary" data-action="retry">Try again</button></main>`;
  }
}
function isoToInputDate(iso) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone:
      user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}
function pwRules(pw, email = "", name = "") {
  const s = String(pw || "");
  const lower = s.toLowerCase();
  const local = String(email || "").trim().split("@")[0].toLowerCase();
  const nameParts = String(name || "")
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p.length >= 4);
  return [
    {
      key: "len",
      label: "At least 10 characters (up to 128)",
      ok: s.length >= 10 && s.length <= 128,
    },
    {
      key: "rep",
      label: "Not a single repeated character",
      ok: s.length > 0 && (s.length < 4 || new Set(s).size > 1),
    },
    {
      key: "email",
      label: "Does not include your email name",
      ok: s.length > 0 && (local.length < 4 || !lower.includes(local)),
    },
    {
      key: "name",
      label: "Does not include your name",
      ok: s.length > 0 && nameParts.every((p) => !lower.includes(p)),
    },
  ];
}
function pwRulesHtml(pw = "", email = "", name = "") {
  return pwRules(pw, email, name)
    .map(
      (r) =>
        `<li class="${r.ok ? "ok" : "pending"}">${r.ok ? "✓" : "○"} ${r.label}</li>`,
    )
    .join("");
}
function clearFormErrors(form) {
  for (const el of form.querySelectorAll(".field-error")) el.textContent = "";
  for (const el of form.querySelectorAll("[aria-invalid]"))
    el.removeAttribute("aria-invalid");
  for (const el of form.querySelectorAll(".form-error")) {
    el.hidden = true;
    el.textContent = "";
  }
}
function showFormErrors(form, err) {
  clearFormErrors(form);
  const fields = err?.fields || {};
  let firstInvalid = null;
  for (const [key, msg] of Object.entries(fields)) {
    const slot = form.querySelector(`[data-error-for="${key}"]`);
    if (slot) slot.textContent = msg;
    const input = form.querySelector(`[name="${key}"]`);
    if (input) {
      input.setAttribute("aria-invalid", "true");
      if (!firstInvalid && input.type !== "hidden") firstInvalid = input;
    }
  }
  const formErr = form.querySelector(".form-error");
  if (formErr) {
    formErr.hidden = false;
    formErr.textContent = err.message;
  } else if (!Object.keys(fields).length) {
    toast(err.message);
  }
  if (firstInvalid) firstInvalid.focus();
}
function validateClient(form) {
  const f = new FormData(form);
  const fields = {};
  const str = (k) => String(f.get(k) ?? "").trim();
  const checkIntRange = (k, min, max, required = false) => {
    const raw = str(k);
    if (!raw) {
      if (required) fields[k] = "This field is required";
      return;
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      fields[k] = `Enter a whole number between ${min} and ${max}`;
    }
  };
  switch (form.id) {
    case "auth-form": {
      const em = str("email");
      const pw = String(f.get("password") ?? "");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em) || em.length > 254)
        fields.email = "Enter a valid email address";
      if (authMode === "register") {
        const dn = str("displayName");
        if (!dn || dn.length > 160) fields.displayName = "Enter your name (1–160 characters)";
        if (!str("timezone")) fields.timezone = "Enter your time zone";
        const failed = pwRules(pw, em, dn).filter((r) => !r.ok);
        if (failed.length) fields.password = failed[0].label;
      } else if (!pw) {
        fields.password = "Enter your password";
      }
      break;
    }
    case "task-form":
    case "edit-task":
    case "quick-task-form":
    case "park-thought-form":
      if (!str("title") || str("title").length > 160)
        fields.title = "Enter a task name (1–160 characters)";
      if (form.id === "task-form" || form.id === "edit-task") {
        checkIntRange("estimated_minutes", 1, 480, false);
        { const ds = parseDomains(f.get("required_domains"));
          if (ds.length > 20 || ds.some(d => d.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d))) fields.required_domains = "Enter up to 20 domain names, without paths or https://";
          if (ds.length && !str("estimated_minutes")) fields.estimated_minutes = "Enter a target duration to verify";
        }
      }
      break;
    case "project-form":
      if (!str("name") || str("name").length > 160)
        fields.name = "Enter a project name (1–160 characters)";
      break;
    case "checkpoint-form":
      if (!str("note") || str("note").length > 2000)
        fields.note = "Write a short resume note (1–2000 characters)";
      break;
    case "focus-form":
      if (!str("taskId")) fields.taskId = "Choose a task";
      checkIntRange("minutes", 1, 480, true);
      break;
    case "checkin-form":
      if (!str("focus") && !str("stress") && !str("energy"))
        fields.focus = "Select at least one rating (focus, stress, or energy)";
      if (String(f.get("note") ?? "").length > 1000)
        fields.note = "Use 1,000 characters or fewer";
      break;
    case "pair-form":
      if (!str("label") || str("label").length > 160)
        fields.label = "Enter a device name (1–160 characters)";
      break;
    case "banned-form": {
      const parsed = normalizeDomainInput(f.get("domain"));
      if (parsed.error) fields.domain = parsed.error;
      else if (!parsed.domains.length) fields.domain = "Enter one or more domain names (e.g. youtube.com)";
      break;
    }
    case "erase-account-form":
      if (!String(f.get("password") ?? ""))
        fields.password = "Enter your current password";
      if (str("confirmation") !== "DELETE")
        fields.confirmation = "Type DELETE in capitals to confirm";
      break;
  }
  return fields;
}
function brand() {
  return '<div class="brand"><span class="brand-mark"><i></i><i></i><i></i></span>steady<span style="color:#9bad83">.</span></div>';
}
function renderAuth() {
  return `<main id="main" class="auth-shell"><section class="auth-story"><div class="eyebrow">YOUR PACE. YOUR PROGRESS.</div><h1>A little structure.<br>A little breathing room.</h1><p>Make a manageable plan, find your place after an interruption, and reflect on your day without a productivity score.</p><ol class="intro-steps"><li>Start with one small task.</li><li>Keep your next step close.</li><li>Notice a rhythm that works for you.</li></ol><p class="notice">A student workspace with ADHD-informed design. No diagnosis is required. Browser tracking is optional and off by default.</p></section><section class="auth-form">${brand()}<h2>${authMode === "login" ? "Welcome back." : "Make room for your next step."}</h2><p class="subtitle">${authMode === "login" ? "Your workspace is right where you left it." : "Create your local account to get started."}</p><form id="auth-form" novalidate>${authMode === "register" ? '<label class="field"><span>Your name</span><input name="displayName" autocomplete="name" required maxlength="160"><p class="field-error" data-error-for="displayName" role="alert"></p></label>' : ""}<label class="field"><span>Email</span><input type="email" name="email" autocomplete="email" required maxlength="254"><p class="field-error" data-error-for="email" role="alert"></p></label><label class="field"><span>Password · ${authMode === "register" ? "10–128 characters" : "enter your password"}</span><input type="password" name="password" autocomplete="${authMode === "login" ? "current-password" : "new-password"}" required minlength="${authMode === "register" ? "10" : "1"}" maxlength="128"><p class="field-error" data-error-for="password" role="alert"></p></label>${authMode === "register" ? `<ul class="pw-rules" id="pw-rules" aria-live="polite">${pwRulesHtml()}</ul><label class="field"><span>Time zone</span><input name="timezone" value="${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}" required><p class="field-error" data-error-for="timezone" role="alert"></p></label>` : ""}<p class="form-error" id="form-error" hidden role="alert"></p><button class="btn primary full" type="submit">${authMode === "login" ? "Log in" : "Create account"} ${icon("arrow")}</button></form><button class="btn text spaced" data-action="auth-toggle">${authMode === "login" ? "New here? Create an account" : "Already have an account? Log in"}</button><p class="notice">Runs locally on your computer. Email is used as your login name; local accounts do not send verification or password-reset emails.</p></section></main>`;
}
const names = {
  overview: "Overview",
  tasks: "My tasks",
  plan: "Daily plan",
  focus: "Focus space",
  insights: "My insights",
  activity: "Activity log",
  ml: "ML analysis",
  settings: "Preferences",
};
function render() {
  if (!user) {
    zenMode = false;
    if (typeof document !== "undefined" && document.body?.classList?.toggle) {
      document.body.classList.toggle("zen-mode", false);
      document.body.classList.toggle("authed", false);
    }
    $("#app").innerHTML = renderAuth();
    return;
  }
  if (view !== "focus" && zenMode) zenMode = false;
  document.body.classList.toggle("authed", true);
  document.body.classList.toggle("reduce-motion", preferences.reduced_motion);
  document.body.classList.toggle("quiet", preferences.quiet_mode);
  document.body.classList.toggle("zen-mode", zenMode && view === "focus");
  const initials = user.display_name
    .split(" ")
    .map((x) => x[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const curTheme = document.documentElement.dataset.theme === "dark" ? "☀ Light" : "☾ Dark";
  $("#app").innerHTML =
    `<aside class="sidebar" id="sidebar">${brand()}<div class="tagline">Your pace. Your progress.</div><div class="nav-label">YOUR WORKSPACE</div><nav class="nav">${Object.entries(
      names,
    )
      .map(
        ([key, label]) =>
          `<button class="${view === key ? "active" : ""}" data-action="nav" data-view="${key}" ${view === key ? 'aria-current="page"' : ""}>${icon({ overview: "home", tasks: "tasks", plan: "calendar", focus: "focus", insights: "chart", activity: "clock", ml: "up", settings: "settings" }[key])}${label}</button>`,
      )
      .join(
        "",
      )}</nav><div class="side-bottom"><div class="side-note">${icon("leaf")}<strong>Small steps still count.</strong><p>Start where you are.<br>Your next step is enough.</p></div><div class="profile"><div class="avatar">${esc(initials)}</div><div><strong>${esc(user.display_name)}</strong><small>${esc(user.timezone)}</small></div></div></div></aside><div class="shell"><header class="topbar"><div class="crumb"><button class="icon-button mobile-menu" data-action="menu" aria-label="Open navigation">${icon("menu")}</button><span>My workspace</span><span>/</span><strong>${names[view]}</strong></div><div class="top-actions"><span class="demo-pill"><span class="dot"></span>Local workspace</span><button type="button" class="btn soft cmd-trigger" data-action="open-palette" title="Command palette (⌘K / Ctrl+K)">${icon("search")} Command <kbd>⌘K</kbd></button><button type="button" id="top-theme-toggle" class="btn soft top-theme-btn" data-action="toggle-theme" aria-label="Toggle color theme">${curTheme}</button><button class="btn text" data-action="refresh">${icon("reset")} Refresh</button><button class="btn text" data-action="logout">Log out</button></div></header><main class="main" id="main" tabindex="-1">${connectionPanel()}${{ overview: overview, tasks: taskPage, plan: planPage, focus: focusPage, insights: insightsPage, activity: activityPage, ml: mlPage, settings: settingsPage }[view]()}<footer class="footer"><span>${icon("lock")} Your records are stored in your local backend.</span><span>ADHD-informed support · No diagnostic scores</span></footer></main></div>`;
  tick();
}
function heading(title, sub, buttons = "") {
  return `<div class="page-head"><div><h1>${title}</h1><p class="subtitle">${sub}</p></div><div class="page-tools">${buttons}</div></div>`;
}
function btn(action, text, style = "", id = "") {
  return `<button type="button" class="btn ${style}" data-action="${action}" ${id ? `data-id="${id}"` : ""}>${text}</button>`;
}
function empty(msg) {
  return `<div class="empty large">${msg}</div>`;
}
/** Render a due-date pill: overdue (red), due today (orange), upcoming. */
function duePill(t) {
  if (!t.due_at || ["completed", "abandoned"].includes(t.status)) return "";
  const due = new Date(t.due_at);
  const today = new Date();
  const sameDay = due.toDateString() === today.toDateString();
  const cls = sameDay ? "today" : due < today ? "overdue" : "";
  const label = sameDay
    ? "Due today"
    : (due < today ? "Was due " : "Due ") +
      due.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `<span class="due ${cls}">${label}</span>`;
}
function rhythmMosaicHtml() {
  const r = rhythm;
  if (!r || !Array.isArray(r.days) || !r.days.length) return "";
  return `<section class="card card-pad">
    <div class="card-header">
      <div>
        <h2 class="card-title">14-day rhythm &amp; consistency</h2>
        <p class="card-subtitle">${esc(r.timezone)} · PostgreSQL focus + tasks × MongoDB active time</p>
      </div>
      <span class="pill green">${r.activeDaysCount} of ${r.daysCount} active days</span>
    </div>
    <div class="rhythm-grid" role="list" aria-label="14-day consistency grid">
      ${r.days
        .map((d) => {
          const tip = `${d.shortLabel} (${d.date}) · ${mins(d.focusSeconds)} focus · ${d.completedTasks} done · ${mins(d.activeSeconds)} browser · ${d.checkins} check-in${d.checkins === 1 ? "" : "s"}`;
          return `<div class="rhythm-cell level-${d.level}" role="listitem" title="${esc(tip)}"><span class="rhythm-box" aria-hidden="true"></span><small>${esc(d.date.slice(8))}</small></div>`;
        })
        .join("")}
    </div>
    <div class="rhythm-legend">
      <span>Total focus: <strong>${mins(r.totalFocusSeconds)}</strong> · Completed: <strong>${r.totalCompletedTasks}</strong> · Browser: <strong>${mins(r.totalActiveSeconds)}</strong></span>
      <span class="rhythm-scale">Less <i class="level-0"></i><i class="level-1"></i><i class="level-2"></i><i class="level-3"></i><i class="level-4"></i> More</span>
    </div>
  </section>`;
}
function taskMatchesFilter(t) {
  if (projectFilter && t.project_id !== projectFilter) return false;
  if (taskFilter === "open") return !["completed", "abandoned"].includes(t.status);
  if (taskFilter === "verified") return verified(t);
  if (taskFilter === "completed") return t.status === "completed";
  if (taskFilter === "postponed") return t.status === "postponed";
  return true;
}
function subtaskDoneBadge(t) {
  if (t.parent_task_id || ["completed", "abandoned"].includes(t.status)) return "";
  const subs = tasks.filter((c) => c.parent_task_id === t.id);
  if (!subs.length || !subs.every((c) => ["completed", "abandoned"].includes(c.status))) return "";
  if (verified(t) && (t.verified_seconds || 0) < (t.estimated_minutes || 0) * 60) return "";
  return '<span class="pill green all-done-pill">All steps done!</span>';
}
function taskRow(t, child = false) {
  const canBreakdown = !child && !t.subtask_count && !["completed", "abandoned"].includes(t.status);
  return `<div class="task ${child ? "child" : ""} ${t.status === "completed" ? "completed" : ""}"><button class="check ${t.status === "completed" ? "done" : ""}" data-action="toggle-task" data-id="${t.id}" aria-label="${t.status === "completed" ? "Reopen" : "Complete"} ${esc(t.title)}">${t.status === "completed" ? icon("check") : ""}</button><div class="task-main"><button class="task-title-button" data-action="task-detail" data-id="${t.id}">${esc(t.title)}</button><div class="task-meta" style="margin-top:8px"><span class="pill green">${esc(t.project_name || "Personal")}</span><span class="label-status">${t.status.replace("_", " ")}</span>${subtaskDoneBadge(t)}${t.estimated_minutes ? `<span>${t.estimated_minutes} min planned</span>` : ""}${t.actual_seconds > 0 ? `<span>${mins(t.actual_seconds)} session elapsed</span>` : ""}${duePill(t)}</div>${goalProgress(t)}</div><div class="task-actions">${canBreakdown ? `<button type="button" class="btn soft task-step-btn" data-action="breakdown-task" data-id="${t.id}" title="Break into 3 starter steps">3 steps</button>` : ""}${!["completed", "abandoned"].includes(t.status) ? btn("focus-task", icon("play"), "soft", t.id) : ""}${btn("task-detail", icon("more"), "", t.id)}</div></div>`;
}
function overview() {
  const next =
    tasks.find((t) => t.status === "in_progress") ||
    tasks.find((t) => t.status === "planned");
  const latestCheckin = report.checkins?.length ? report.checkins[report.checkins.length - 1] : null;
  const latestSummary = latestCheckin
    ? [
        latestCheckin.focus ? `Focus ${latestCheckin.focus}/5` : "",
        latestCheckin.stress ? `Stress ${latestCheckin.stress}/5` : "",
        latestCheckin.energy ? `Energy ${latestCheckin.energy}/5` : "",
      ].filter(Boolean).join(" · ")
    : "";
  return `${heading(`A little progress, ${esc(user.display_name.split(" ")[0])}.`, "A clear next step. A calmer way to move through your day.", btn("add-task", icon("plus") + " Add task", "primary"))}<div class="grid"><div class="left-col"><section class="hero"><div class="hero-content"><div class="eyebrow">${icon("spark")} ONE STEP AT A TIME</div><h2>${next ? "Pick up where you left off." : "Begin with one small thing."}</h2><p>${next ? esc(next.resume_note || next.title) : "An empty plan is a place to start. Add a task you can make smaller."}</p>${next ? btn("focus-task", "Take the next step " + icon("arrow"), "primary", next.id) : btn("add-task", "Create my first task " + icon("plus"), "primary")}</div><div class="hero-art" aria-hidden="true"><svg viewBox="0 0 200 240"><circle cx="110" cy="110" r="78" fill="#dde7cb"/><path d="M95 215Q88 130 112 40" stroke="#82996a" stroke-width="3" fill="none"/><path d="M99 150Q40 142 42 94Q103 94 99 150M105 108Q105 52 162 56Q155 108 105 108M97 190Q110 132 164 145Q143 189 97 190" fill="#a9be8a"/><path d="M75 205h50l-7 30H82z" fill="#c5b99d"/></svg></div></section><div class="metrics"><div class="metric"><div class="metric-top">Verified task time</div><strong>${mins(report.verifiedFocusSeconds)}</strong><span class="metric-foot">${esc(selectedDate)}</span></div><div class="metric"><div class="metric-top">Tasks completed</div><strong>${report.completedTasks}</strong><span class="metric-foot">Completion events on this day</span></div><div class="metric"><div class="metric-top">Check-ins</div><strong>${report.checkins.length}</strong><span class="metric-foot">Your own observations</span></div></div><section class="card card-pad"><div class="card-header"><h2 class="card-title">Your next steps</h2>${btn("nav-tasks", "View all", "text")}</div>${
    tasks
      .filter(
        (t) =>
          !t.parent_task_id && !["completed", "abandoned"].includes(t.status),
      )
      .slice(0, 5)
      .map((t) => taskRow(t))
      .join("") || empty("Nothing waiting here. Add a task when you’re ready.")
  }</section>${rhythmMosaicHtml()}</div><div class="right-col">${focusCard()}<section class="card card-pad"><div class="card-header"><h2 class="card-title">How are things right now?</h2>${icon("heart")}</div><p class="subtitle">A moment for focus, stress, and energy.<br>No right answer. Always optional.</p>${latestSummary ? `<p class="notice checkin-latest">Latest today: <strong>${esc(latestSummary)}</strong></p>` : ""}${btn("checkin", "Take a moment", "soft full spaced")}</section><section class="insight-card"><div class="eyebrow">${icon("leaf")} YOUR CHOICE</div><h3>Focus without being tracked.</h3><p>Tasks, plans, and timers work without the extension. Browser activity only starts after you explicitly enable it.</p></section></div></div>`;
}
function boardCardHtml(t) {
  const subs = tasks.filter((c) => c.parent_task_id === t.id);
  const canBreakdown = !t.subtask_count && !["completed", "abandoned"].includes(t.status);
  const nextStatus = t.status === "completed" ? "planned" : t.status === "in_progress" ? (verified(t) ? null : "completed") : "in_progress";
  const nextLabel = t.status === "completed" ? "Reopen" : t.status === "in_progress" ? "Done" : "Start";
  const stepsHtml = subs.length
    ? `<div class="steps">${subs
        .slice(0, 5)
        .map(
          (c) =>
            `<button type="button" class="step-btn ${c.status === "completed" ? "done" : ""}" data-action="toggle-task" data-id="${c.id}"><span class="step-box">${c.status === "completed" ? icon("check") : ""}</span><span>${esc(c.title)}</span></button>`,
        )
        .join("")}${subs.length > 5 ? `<small class="muted">+${subs.length - 5} more steps</small>` : ""}</div>`
    : "";
  return `<article class="board-item">
    <div class="task-meta"><span class="pill green">${esc(t.project_name || "Personal")}</span>${subtaskDoneBadge(t)}${duePill(t)}</div>
    <h3><button type="button" class="task-title-button" data-action="task-detail" data-id="${t.id}">${esc(t.title)}</button></h3>
    <p>${t.estimated_minutes ? `${t.estimated_minutes} min planned` : "Flexible pace"}${subs.length ? ` · ${subs.filter(s => s.status === "completed").length}/${subs.length} subtasks` : ""}</p>
    ${stepsHtml}
    ${goalProgress(t)}
    <div class="row board-actions">
      ${!["completed", "abandoned"].includes(t.status) ? btn("focus-task", icon("play") + " Focus", "soft", t.id) : ""}
      ${nextStatus ? `<button type="button" class="btn soft" data-action="quick-status" data-id="${t.id}" data-status="${nextStatus}">${nextLabel}</button>` : ""}
      ${canBreakdown ? `<button type="button" class="btn soft" data-action="breakdown-task" data-id="${t.id}">3 steps</button>` : ""}
    </div>
  </article>`;
}
function taskPage() {
  const activeProj = projectFilter ? projects.find((p) => p.id === projectFilter) : null;
  if (projectFilter && !activeProj) projectFilter = "";
  const roots = tasks.filter(
    (t) =>
      !t.parent_task_id &&
      taskMatchesFilter(t) &&
      (t.title + " " + (t.project_name || ""))
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const filterBar = `<div class="toolbar tasks-toolbar">
    <div class="search">${icon("search")}<input id="search" aria-label="Search tasks" placeholder="Find a task or project…" value="${esc(search)}"></div>
    <div class="mini-tabs view-switch" role="group" aria-label="Task view mode">
      <button type="button" class="${taskView === "list" ? "selected" : ""}" data-action="tasks-view" data-mode="list">List</button>
      <button type="button" class="${taskView === "board" ? "selected" : ""}" data-action="tasks-view" data-mode="board">Board</button>
    </div>
  </div>
  <div class="filter-chips" role="group" aria-label="Filter tasks">
    ${[
      ["all", "All"],
      ["open", "Open"],
      ["verified", "Domain-verified"],
      ["completed", "Completed"],
      ["postponed", "Postponed"],
    ].map(([k, lbl]) => `<button type="button" class="chip ${taskFilter === k ? "selected" : ""}" data-action="filter-tasks" data-filter="${k}">${lbl}</button>`).join("")}
    ${activeProj ? `<button type="button" class="chip selected" data-action="filter-project" data-id="${activeProj.id}">Project: ${esc(activeProj.name)} ×</button>` : ""}
  </div>`;
  const boardHtml = () => {
    const cols = [
      ["Planned", roots.filter((t) => t.status === "planned" || t.status === "postponed")],
      ["In progress", roots.filter((t) => t.status === "in_progress")],
      ["Completed", roots.filter((t) => t.status === "completed")],
    ];
    return `<div class="task-board">${cols
      .map(
        ([label, list]) => `<section class="board-column"><div class="board-head"><span>${label}</span><span class="pill">${list.length}</span></div>${list.map(boardCardHtml).join("") || `<p class="notice">No tasks in ${label.toLowerCase()}.</p>`}</section>`,
      )
      .join("")}</div>`;
  };
  return `${heading("Make space for your next step.", "Break an assignment down. Save your place. Change the plan when you need to.", btn("add-project", "New project") + btn("add-task", icon("plus") + " New task", "primary"))}<form id="quick-task-form" class="card quick-capture" novalidate><input name="title" placeholder="Quick capture a task or next step… press Enter" required maxlength="160" aria-label="Quick capture task"><button type="submit" class="btn primary">Quick add</button><p class="field-error" data-error-for="title" role="alert"></p></form>${filterBar}${
    taskView === "board"
      ? boardHtml()
      : `<section class="card card-pad">${
          roots
            .map(
              (t) =>
                taskRow(t) +
                tasks
                  .filter((c) => c.parent_task_id === t.id)
                  .map((c) => taskRow(c, true))
                  .join(""),
            )
            .join("") || empty("No matching tasks. Start by adding an assignment.")
        }</section>`
  }<h2 class="section-heading">Your projects <small class="muted" style="font-weight:400;font-size:12px">(click a project to filter)</small></h2><div class="project-grid">${
    projects
      .map((p) => {
        const pTasks = tasks.filter(
          (t) => t.project_id === p.id && !t.parent_task_id,
        );
        const done = pTasks.filter((t) => t.status === "completed").length;
        const pct = pTasks.length ? Math.round((done / pTasks.length) * 100) : 0;
        const selected = projectFilter === p.id;
        return `<article class="project-card clickable ${selected ? "selected" : ""}" role="button" tabindex="0" data-action="filter-project" data-id="${p.id}" aria-pressed="${selected}"><span class="pill green">${selected ? "FILTERED" : "PROJECT"}</span><h3>${esc(p.name)}</h3><p class="subtitle">${done} of ${pTasks.length} tasks completed (${pct}%)</p><div class="progress-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div></article>`;
      })
      .join("") ||
    '<p class="subtitle">Projects help group related assignments. They’re optional.</p>'
  }</div>`;
}
function planCapacityHtml(selectedIds) {
  const chosen = tasks.filter((t) => selectedIds.includes(t.id));
  const totalMin = chosen.reduce((s, t) => s + (Number(t.estimated_minutes) || 0), 0);
  const count = chosen.length;
  const note =
    totalMin > 240
      ? "Over 4 hours planned — trimming to 2–3 core priorities often feels lighter."
      : count > 0
        ? "Pick what feels realistic today; you can always adjust later."
        : "Select 1–3 tasks to set today’s intention.";
  return `<strong>${count} ${count === 1 ? "task" : "tasks"} selected · ${totalMin} min planned</strong> <span class="muted">— ${note}</span>`;
}
function planPage() {
  const latest = plans[0];
  const openRoots = tasks.filter(
    (t) => !t.parent_task_id && !["completed", "abandoned"].includes(t.status),
  );
  const preselected = openRoots
    .filter((t) => latest?.tasks.some((p) => p.task_id === t.id))
    .map((t) => t.id);
  const saveLabel = plans.length ? `Save revision ${plans.length + 1}` : "Save today’s plan";
  return `${heading("A plan with room to breathe.", "Save a snapshot of what you intend to work on. Each change creates a new revision.", `<input type="date" id="report-date" aria-label="Plan date" value="${selectedDate}">` + btn("save-plan", saveLabel, "primary"))}<div class="grid"><section class="card card-pad"><h2 class="card-title">Choose tasks for ${esc(selectedDate)}</h2><p class="notice">The first saved plan is the baseline for the day’s report. Later revisions preserve the earlier plan.</p><div id="plan-capacity" class="api-note">${planCapacityHtml(preselected)}</div><div class="spaced">${
    openRoots
      .map(
        (t) =>
          `<label class="plan-option"><input type="checkbox" name="plan-task" value="${t.id}" ${preselected.includes(t.id) ? "checked" : ""}><span>${esc(t.title)} <small class="muted">${t.estimated_minutes ? `· ${t.estimated_minutes} min` : ""}</small></span></label>`,
      )
      .join("") || empty("Add a task before building a daily plan.")
  }</div></section><div class="left-col"><section class="card card-pad"><h2 class="card-title">Saved revisions</h2>${plans.map((p) => `<div class="history-row"><strong>Revision ${p.revision} · ${p.tasks.length} tasks</strong><small>Frozen ${stamp(p.frozen_at)} · ${esc(p.timezone)}</small>${p.tasks.map((pt) => `<p>${esc(tasks.find((t) => t.id === pt.task_id)?.title || "Task")} · ${pt.planned_minutes || "No"} planned minutes</p>`).join("")}</div>`).join("") || empty("No plan saved for this date.")}</section></div></div>`;
}
function currentSession() {
  return sessions.find((s) => s.status !== "finished");
}
function focusCard() {
  const s = currentSession();
  const previewTask =
    !s && view === "focus"
      ? tasks.find((t) => t.id === pendingStart?.taskId) ||
        tasks.find((t) => !["completed", "abandoned"].includes(t.status))
      : null;
  const previewMin = (view === "focus" && pendingStart?.minutes) || previewTask?.estimated_minutes || 25;
  const remaining = s ? s.planned_seconds - (verified(s) ? s.verified_seconds : s.elapsed_seconds) : previewMin * 60;
  const statusBadge = s
    ? remaining <= 0
      ? "Block complete"
      : s.status
    : previewTask
      ? "Ready to start"
      : "Ready when you are";
  const labelText = s
    ? verified(s)
      ? "VERIFIED TIME REMAINING"
      : "MANUAL TIMER"
    : previewTask
      ? verified(previewTask)
        ? "VERIFIED TARGET READY"
        : "PLANNED BLOCK READY"
      : "MANUAL TIMER";
  return `<section class="card card-pad focus-card"><div class="card-header"><h2 class="card-title">A little focus time</h2><span class="pill green" id="focus-status-pill">${statusBadge}</span></div><div class="timer"><svg viewBox="0 0 184 184"><circle cx="92" cy="92" r="86"/><circle class="progress" cx="92" cy="92" r="86"/></svg><div><div class="timer-digits" id="timer-digits">${time(remaining)}</div><div class="timer-label" id="timer-label">${labelText}</div></div></div><p class="focus-task" id="focus-preview-title">${s ? "Focusing on" : previewTask ? "Up next" : "Choose a task in Focus space"}<strong>${esc(s?.title || previewTask?.title || "A small step is enough.")}</strong></p>${s ? `<div class="row">${btn(s.status === "active" ? "pause-focus" : "resume-focus", s.status === "active" ? "Pause" : "Resume", "primary", s.id)}${btn("finish-focus", "End & save session", "", s.id)}</div>` : view === "focus" ? '<p class="notice" style="margin:6px 0">Press <strong>Start focus session</strong> on the right to begin.</p>' : btn("nav-focus", "Choose a task " + icon("arrow"), "primary full")}<p class="focus-tip">${s ? verified(s) ? `${time(s.verified_seconds)} verified on ${esc(s.required_domains.join(", "))}. ${s.verified_seconds >= s.planned_seconds ? "Session time goal met." : "Only active time on these domains counts. Idle, other sites, and paused time do not count."} Updates after upload, usually within 30 seconds. Ending early saves partial progress; it does not complete the task.` : "Manual elapsed timer. Add required domains to a new task for browser-verified time." : "Choose a task with required domains to verify your time."}</p></section>`;
}
function focusRequirements(t) {
  return verified(t) ? `<p class="notice">This task requires ${t.estimated_minutes} verified minutes on ${esc(t.required_domains.join(", "))}. Connect and enable browser tracking, start the session, then work on those sites. The countdown advances only after activity is uploaded.</p>${goalProgress(t)}` : '<p class="notice">This task uses a manual elapsed timer. Add required domains in task details before its first session to verify browser time.</p>';
}
function ambientSoundHtml() {
  const mode = soundscape.getMode();
  const volPct = Math.round(soundscape.getVolume() * 100);
  return `<section class="card card-pad sound-card">
    <div class="card-header">
      <div>
        <h2 class="card-title">Ambient focus sound</h2>
        <p class="card-subtitle" id="sound-status">${mode === "off" ? "Local Web Audio synthesizer · off" : `Playing ${mode} (${volPct}%)`}</p>
      </div>
      <span class="pill green">${mode === "off" ? "Ready" : "Active"}</span>
    </div>
    <div class="sound-controls">
      <div class="sound-pills" role="group" aria-label="Ambient sound preset">
        ${[
          ["off", "Off"],
          ["brown", "Brown noise"],
          ["rain", "Soft rain"],
          ["hum", "Calm drone"],
        ].map(([k, label]) => `<button type="button" class="btn ${mode === k ? "primary" : "soft"}" data-action="sound-mode" data-mode="${k}">${label}</button>`).join("")}
      </div>
      <label class="sound-vol">
        <span>Volume</span>
        <input type="range" id="sound-volume" min="0" max="100" value="${volPct}" aria-label="Ambient sound volume">
      </label>
    </div>
  </section>`;
}
function parkingLotHtml() {
  return `<section class="card card-pad">
    <h2 class="card-title">Thought parking lot</h2>
    <p class="notice">Capture an unrelated thought directly to My tasks without leaving Focus space.</p>
    <form id="park-thought-form" class="quick-capture inline" novalidate>
      <input name="title" placeholder="Park an intrusive thought or reminder…" required maxlength="160" aria-label="Park an intrusive thought">
      <button type="submit" class="btn soft">Park</button>
      <p class="field-error" data-error-for="title" role="alert"></p>
    </form>
  </section>`;
}
function focusPage() {
  const s = currentSession();
  const t = tasks.find((t) => t.id === s?.task_id);
  const isPaused = s?.status === "paused";
  const cueChips = isPaused
    ? `<div class="filter-chips" style="margin-bottom:10px" role="group" aria-label="Quick resume cues">${[
        "Continue from the next section",
        "Finish the last test case",
        "Review & wrap up remaining step",
      ].map((cue) => `<button type="button" class="chip" data-action="fill-note" data-note="${esc(cue)}">+ ${esc(cue)}</button>`).join("")}</div>`
    : "";
  return `${heading("One thing. A little time.", "A quieter space to begin again. Save your next step before you leave.", btn("breather", "30s breather", "soft") + btn("toggle-zen", zenMode ? "Exit zen" : "Zen mode", zenMode ? "primary" : "soft"))}<div class="big-focus"><div class="left-col">${focusCard()}${ambientSoundHtml()}</div><div class="left-col"><section class="card card-pad ${isPaused ? "checkpoint-highlight" : ""}"><h2 class="card-title">${s ? "Leave a note for your future self" : "What would you like to work on?"}</h2>${
    s
      ? `<p class="notice">${isPaused ? "Paused — jot one quick cue so restarting feels effortless." : esc(t?.title || s.title)}</p>${cueChips}<form id="checkpoint-form" data-id="${s.task_id}" novalidate><label class="field"><span>When I come back, I’ll…</span><textarea name="note" maxlength="2000" required>${esc(t?.resume_note || "")}</textarea><small class="char-count" data-count-for="note">${(t?.resume_note || "").length} / 2000</small><p class="field-error" data-error-for="note" role="alert"></p></label><p class="form-error" hidden role="alert"></p><button class="btn soft" type="submit">Save my place</button></form>`
      : `<form id="focus-form" novalidate><label class="field"><span>Task</span><select name="taskId" required>${tasks
          .filter((t) => !["completed", "abandoned"].includes(t.status))
          .map(
            (t) =>
              `<option value="${t.id}" ${t.id === pendingStart?.taskId ? "selected" : ""}>${esc(t.title)}</option>`,
          )
          .join(
            "",
          )}</select><p class="field-error" data-error-for="taskId" role="alert"></p></label><div id="focus-requirements">${focusRequirements(tasks.find(t => t.id === pendingStart?.taskId) || tasks.find(t => !["completed", "abandoned"].includes(t.status)))}</div><label class="field"><span>Planned minutes</span><input type="number" id="focus-minutes" name="minutes" min="1" max="480" value="${pendingStart?.minutes || tasks.find(t => t.id === pendingStart?.taskId)?.estimated_minutes || 25}" required><p class="field-error" data-error-for="minutes" role="alert"></p></label><div class="preset-row" aria-label="Duration presets">${[
            [15, "15m gentle start"],
            [25, "25m Pomodoro"],
            [50, "50m deep block"],
          ]
            .map(
              ([m, label]) =>
                `<button type="button" class="btn soft preset-btn" data-action="focus-preset" data-minutes="${m}">${label}</button>`,
            )
            .join("")}</div><p class="form-error" hidden role="alert"></p><button class="btn primary full" ${tasks.some((t) => !["completed", "abandoned"].includes(t.status)) ? "" : "disabled"}>Start focus session</button></form>`
  }</section>${parkingLotHtml()}<section class="card card-pad session-journal-card"><div class="card-header"><h2 class="card-title">Session journal</h2>${btn("checkin", "Log check-in", "text")}</div>${
    sessions
      .filter((s) => s.status === "finished")
      .slice(0, 8)
      .map(
        (s) =>
          `<div class="session-row"><strong>${esc(s.title)}</strong><p>${verified(s) ? `${time(s.verified_seconds)} verified · ${s.verified_seconds >= s.planned_seconds ? "Goal met" : "Partial progress"}` : `${mins(s.elapsed_seconds)} manual elapsed`} · ${Math.round(s.planned_seconds / 60)} min planned</p><small class="muted">${stamp(s.started_at)}</small></div>`,
      )
      .join("") || empty("Finished sessions will appear here.")
  }</section></div></div>`;
}
function chart() {
  let max = 3600;
  return `<div class="chart-legend"><span><i class="legend-swatch browser"></i>Active browser</span><span><i class="legend-swatch focus"></i>Session elapsed</span><span><i class="legend-swatch checkin"></i>Check-in recorded</span></div><div class="chart-scroll"><div class="chart-wrap"><div class="axis"><span>60m</span><span>30m</span><span>0</span></div><div class="chart live" role="img" aria-label="Recorded active browser seconds and focus session seconds per hour for the selected date">${report.activity.hours
    .map(
      (h) =>
        `<div class="bar-group" title="${esc(h.label)} · ${Math.round(h.activeSeconds)}s browser · ${Math.round(h.focusSeconds || 0)}s focus${h.checkinCount ? ` · ${h.checkinCount} check-in(s)` : ""}"><div class="bar-pair"><div class="bar" style="height:${Math.min(100, (h.activeSeconds / max) * 100)}%"></div><div class="bar focus-bar" style="height:${Math.min(100, ((h.focusSeconds || 0) / max) * 100)}%"></div></div>${h.checkinCount ? '<i class="checkin-dot" aria-label="Check-in recorded"></i>' : ""}<span>${esc(h.label.slice(0, 2))}</span></div>`,
    )
    .join("")}</div></div></div>`;
}
function workflowSection() {
  const w = report.workflow;
  if (!w) return "";
  const init = w.initiation || {},
    cal = w.calibration || {},
    res = w.resumption || {};
  const ratioText =
    cal.ratio === null || cal.ratio === undefined
      ? "No timed estimates yet"
      : `${cal.ratio}× of estimate`;
  const ratioHint =
    !cal.ratio
      ? "Add estimated minutes to a task and run a focus session to compare."
      : cal.ratio > 1.15
        ? `Tasks took ${Math.round((cal.ratio - 1) * 100)}% longer than estimated (${mins(cal.actualSeconds)} actual vs. ${mins(cal.plannedSeconds)} planned). Consider adding a gentle buffer.`
        : cal.ratio < 0.85
          ? `Finished in ${mins(cal.actualSeconds)} vs. ${mins(cal.plannedSeconds)} planned.`
          : `Closely aligned (${mins(cal.actualSeconds)} actual vs. ${mins(cal.plannedSeconds)} planned).`;
  const startedCount = init.startedCount || 0;
  const withNoteCount = res.withNoteCount || 0;
  const withoutNoteCount = res.withoutNoteCount || 0;
  return `<section class="card card-pad"><div class="card-header"><div><h2 class="card-title">Pacing & initiation telemetry</h2><p class="card-subtitle">Executive-function metrics from your task timestamps and segments</p></div><span class="pill green">Research metrics</span></div><div class="metrics"><div class="metric"><div class="metric-top">Median initiation delay</div><strong>${init.medianSeconds !== null && init.medianSeconds !== undefined ? mins(init.medianSeconds) : "—"}</strong><div class="metric-foot">${startedCount} started ${startedCount === 1 ? "task" : "tasks"} (creation → first focus)</div></div><div class="metric"><div class="metric-top">Subtask breakdown effect</div><strong>${init.decomposedMedianSeconds !== null && init.decomposedMedianSeconds !== undefined ? mins(init.decomposedMedianSeconds) : "—"} vs ${init.monolithicMedianSeconds !== null && init.monolithicMedianSeconds !== undefined ? mins(init.monolithicMedianSeconds) : "—"}</strong><div class="metric-foot">Decomposed (${init.decomposedCount || 0}) vs single-step (${init.monolithicCount || 0})</div></div><div class="metric"><div class="metric-top">Time-estimation calibration</div><strong>${ratioText}</strong><div class="metric-foot">${esc(ratioHint)}</div></div></div>${withNoteCount || withoutNoteCount ? `<p class="notice">Resumption after a pause: median <strong>${res.withNoteMedianSeconds !== null ? mins(res.withNoteMedianSeconds) : "—"}</strong> with a “Save my place” note (${withNoteCount} ${withNoteCount === 1 ? "pause" : "pauses"}) vs. <strong>${res.withoutNoteMedianSeconds !== null ? mins(res.withoutNoteMedianSeconds) : "—"}</strong> without a note (${withoutNoteCount} ${withoutNoteCount === 1 ? "pause" : "pauses"}).</p>` : '<p class="notice">Leave a “Save my place” note when pausing a task to compare resumption speed with and without context checkpoints.</p>'}</section>`;
}
function insightsPage() {
  const a = report.activity;
  const cats = a.categories || [];
  return `${heading("Notice your rhythm.", "Reports use stored records. Missing browser observations stay unknown.", `<input type="date" id="report-date" aria-label="Report date" value="${selectedDate}">` + btn("export", "Export my data"))}<div class="metrics"><div class="metric"><div class="metric-top">Active browser time</div><strong>${mins(a.activeSeconds)}</strong><div class="metric-foot">Observed foreground intervals</div></div><div class="metric"><div class="metric-top">Tab transitions</div><strong>${a.tabSwitches}</strong><div class="metric-foot">A transition is not a distraction</div></div><div class="metric"><div class="metric-top">Verified task time</div><strong>${mins(report.verifiedFocusSeconds)}</strong><div class="metric-foot">Active time on required domains</div></div></div><div class="section-grid"><section class="card card-pad"><div class="card-header"><div><h2 class="card-title">Activity & focus across your day</h2><p class="card-subtitle">${esc(report.timezone)} · ${esc(selectedDate)}</p></div><span class="pill green">Live records</span></div>${chart()}${a.observedSeconds === 0 ? '<p class="api-note">No browser activity has been recorded for this date. Pair the Chrome extension in Preferences, then opt in to tracking.</p>' : ""}<p class="notice">${esc(a.coverageReason)} The chart overlays browser activity, focus sessions, and check-ins.</p><details><summary class="label-value">Show hourly values</summary><div class="scroll-table"><table><thead><tr><th>Hour & offset</th><th>Active (s)</th><th>Observed (s)</th><th>Focus (s)</th><th>Switches</th><th>Check-ins</th></tr></thead><tbody>${a.hours.map((h) => `<tr><td>${esc(h.label)}</td><td>${Math.round(h.activeSeconds)}</td><td>${Math.round(h.observedSeconds)}</td><td>${Math.round(h.focusSeconds || 0)}</td><td>${h.switches}</td><td>${h.checkinCount || 0}</td></tr>`).join("")}</tbody></table></div></details></section><section class="card card-pad"><h2 class="card-title">Observed domains & categories</h2>${cats.length ? `<div class="category-chips">${cats.map((c) => `<span class="pill green">${esc(c.category)}: ${mins(c.seconds)}</span>`).join(" ")}</div>` : ""}<ul class="report-list">${a.domains
    .slice(0, 12)
    .map(
      (d) =>
        `<li><span>${esc(d.domain)}</span><strong>${mins(d.seconds)}</strong></li>`,
    )
    .join(
      "",
    )}</ul>${a.domains.length ? "" : empty("No domains recorded.")}<p class="notice">Domains and user-chosen categories can have different purposes. These totals do not classify your work quality.</p></section></div><div class="spaced">${rhythmMosaicHtml()}</div><div class="spaced">${workflowSection()}</div><div class="section-grid"><section class="card card-pad"><div class="card-header"><h2 class="card-title">Your check-ins</h2>${btn("checkin", "Add check-in", "text")}</div>${report.checkins.length ? `<div class="scroll-table"><table><thead><tr><th>Recorded at</th><th>Focus</th><th>Stress</th><th>Energy</th><th></th></tr></thead><tbody>${report.checkins.map((c) => `<tr><td>${stamp(c.recorded_at)}</td><td>${c.focus ?? "—"}</td><td>${c.stress ?? "—"}</td><td>${c.energy ?? "—"}</td><td>${btn("delete-checkin", "Delete", "text", c.id)}</td></tr>`).join("")}</tbody></table></div>` : empty("No check-ins for this date.")}${report.checkins.length >= 2 ? `<p class="notice">Highest recorded stress: ${report.highestReportedStress[0] ? report.highestReportedStress[0].stress + "/5 at " + stamp(report.highestReportedStress[0].recorded_at) : "not reported"}. Lowest reported focus: ${report.lowestReportedFocus[0] ? report.lowestReportedFocus[0].focus + "/5 at " + stamp(report.lowestReportedFocus[0].recorded_at) : "not reported"}. These are observed check-ins, not the day’s true peaks; ties may occur.</p>` : ""}</section><section class="insight-card"><div class="eyebrow">${icon("calendar")} YOUR ORIGINAL PLAN</div><h3>${report.plan ? `${report.plan.completed} of ${report.plan.total} planned tasks completed` : "No original plan for this day"}</h3><p>${report.plan ? "Uses the first frozen plan and completion events after it was saved. Later plan revisions are available under Daily plan." : "Save a daily plan to compare intentions with recorded completion."}</p></section></div>`;
}
function activityPage() {
  return `${heading("Your browser activity", "Foreground domains, idle intervals, and tab switches. No page contents or full URLs are collected.", `<label class="field"><span>Day</span><input type="date" id="report-date" value="${selectedDate}"></label>`)}
    <div class="metrics"><div class="metric"><span>Active browsing</span><strong>${time(report.activity.activeSeconds)}</strong></div><div class="metric"><span>Observed idle</span><strong>${time(report.activity.idleSeconds)}</strong></div><div class="metric"><span>Domains visited</span><strong>${report.activity.domains.length}</strong></div></div>
    <section class="card card-pad"><h2 class="card-title">Task time goals</h2>${tasks.filter(t => verified(t) && t.status !== "abandoned").map(t => `<div class="session-row"><strong>${esc(t.title)}</strong>${goalProgress(t)}</div>`).join("") || empty("Add required domains and target minutes to a task, then start its focus session.")}</section>
    <section class="card card-pad spaced"><div class="card-header"><h2 class="card-title">Activity timeline</h2>${btn("newest-activity", "Refresh newest", "text")}</div><p class="notice">Times shown in ${esc(user.timezone)}. Updates every 15 seconds after extension uploads (normally every 30 seconds). Only the foreground tab is timed. After 60 seconds without input Chrome reports idle; gaps, closed browsers, and excluded domains earn no verified time.</p>
    ${activityLog.items.length ? `<div class="scroll-table"><table><thead><tr><th>From</th><th>Until</th><th>Domain / event</th><th>State</th><th>Duration</th><th>Browser</th></tr></thead><tbody>${activityLog.items.map(e => `<tr><td>${stamp(e.start || e.at)}</td><td>${e.end ? stamp(e.end) : "—"}</td><td>${esc(e.domain || (e.type === "tab_switch" ? "Tab switched" : "Idle / locked"))}</td><td>${esc(e.state || "transition")}</td><td>${e.start ? time((new Date(e.end) - new Date(e.start)) / 1000) : "—"}</td><td>${esc(devices.find(d => d.id === e.deviceId)?.label || "Browser")}</td></tr>`).join("")}</tbody></table></div>` : empty("No activity recorded for this day. Connect the extension and browse an HTTP or HTTPS site.")}
    <div class="row spaced">${activityLog.next ? btn("older-activity", "Older records", "soft") : ""}${activityCursor ? btn("newest-activity", "Back to newest", "soft") : ""}</div></section>`;
}
function mlCard(title, obj, baselineZ, baselineMean, baselineStd) {
  const bandClass = (obj.band || "Low").toLowerCase();
  const zNote = baselineZ !== undefined && baselineZ !== null
    ? `<p class="notice">Personal baseline: <strong>${baselineMean}</strong> ± ${baselineStd} (z = ${baselineZ > 0 ? "+" : ""}${baselineZ}${Math.abs(baselineZ) >= 1.5 ? " · Notable shift" : ""}).</p>`
    : "";
  return `<section class="card card-pad">
    <div class="card-header"><h2 class="card-title">${esc(title)}</h2><span class="ml-band ${bandClass}">${esc(obj.band)}</span></div>
    <div class="ml-score-row"><strong>${obj.score}</strong><span>/ 100</span></div>
    <div class="ml-gauge"><i class="${bandClass}" style="width:${Math.min(100, Math.max(0, obj.score))}%"></i></div>
    ${zNote}
    <div class="ml-drivers">${(obj.drivers || []).map(d => `<div class="ml-driver"><span>${esc(d.label)} <small class="muted">(${d.weightPct}%)</small></span><strong>${d.value}${esc(d.unit)}</strong></div>`).join("")}</div>
  </section>`;
}
function polyglotFusionHtml(m) {
  const purity = m?.focusPurity || null;
  const circ = m?.circadianProfile || null;
  const mood = m?.moodCorrelations || null;
  const rec = m?.adaptiveRecommendation || null;
  const health = m?.polyglotHealth || null;

  const recCard = rec
    ? `<section class="card card-pad polyglot-rec">
        <div>
          <div class="eyebrow">POSTGRES × MONGO ADAPTIVE RECOMMENDATION</div>
          <h2 class="card-title">${rec.recommendedMinutes}-minute block${rec.task ? ` · ${esc(rec.task.title)}` : ""}</h2>
          <p class="notice">${esc(rec.reason)}${rec.peakHourHint ? ` Peak focus window observed around ${esc(rec.peakHourHint)}.` : ""}</p>
        </div>
        <div class="row">${rec.task ? `<button type="button" class="btn primary" data-action="focus-recommended" data-id="${esc(rec.task.id)}" data-minutes="${rec.recommendedMinutes}">Start ${rec.recommendedMinutes}m focus</button>` : btn("add-task", "Create next task", "soft")}</div>
      </section>`
    : "";

  const purityCard = `<section class="card card-pad">
    <div class="card-header"><h2 class="card-title">Focus-session purity &amp; guardrails</h2><span class="pill">PG segments × Mongo</span></div>
    ${purity && purity.focusBrowsingSeconds > 0
      ? `<div class="ml-score-row"><strong>${purity.focusPurityPct}%</strong><span>on-task during active focus segments</span></div>
         <div class="ml-gauge"><i class="${purity.focusPurityPct >= 70 ? "low" : purity.focusPurityPct >= 40 ? "moderate" : "elevated"}" style="width:${purity.focusPurityPct}%"></i></div>
         <p class="notice"><strong>${mins(purity.onTaskSeconds)}</strong> on-task vs. <strong>${mins(purity.offTaskSeconds)}</strong> off-task across ${purity.segmentCount} PostgreSQL focus segments.</p>`
      : `<p class="notice">${purity?.segmentCount ? "No active MongoDB browsing overlapped your PostgreSQL focus segments yet." : "Start a focus session while browser tracking is active to measure focus-session domain purity."}</p>`}
    <p class="notice">Banned-site exposure (${purity?.bannedExposure?.ruleCount || 0} rules): <strong>${time(purity?.bannedExposure?.bannedSeconds || 0)}</strong> across ${purity?.bannedExposure?.bannedHits || 0} intervals${purity?.bannedExposure?.domains?.length ? ` (${purity.bannedExposure.domains.map(d => esc(d.domain)).join(", ")})` : ""}.</p>
  </section>`;

  const byHour = new Map((circ?.hours || []).map((h) => [h.hour, h]));
  const stripHtml = circ?.available
    ? `<div class="circadian-strip" role="img" aria-label="24-hour circadian focus readiness heatmap">
        ${Array.from({ length: 24 }, (_, hr) => {
          const h = byHour.get(hr);
          const lbl = `${String(hr).padStart(2, "0")}:00`;
          const score = h?.readinessScore ?? null;
          const cls =
            score === null
              ? "empty"
              : score >= 65
                ? "peak"
                : score >= 45
                  ? "steady"
                  : "friction";
          const tip = h
            ? `${lbl} · Readiness ${score}/100 · ${mins(h.focusSeconds)} focus · ${mins(h.activeSeconds)} browser · ${h.switches} switches`
            : `${lbl} · No activity recorded`;
          return `<div class="circ-bar ${cls}" title="${esc(tip)}"><div class="circ-bar-track"><i style="height:${score !== null ? Math.max(12, score) : 10}%"></i></div><span>${hr % 3 === 0 ? String(hr).padStart(2, "0") : ""}</span></div>`;
        }).join("")}
      </div>`
    : "";

  const circCard = `<section class="card card-pad">
    <div class="card-header"><h2 class="card-title">Peak focus hours (Circadian profile)</h2><span class="pill">PG + Mongo by hour</span></div>
    ${circ?.available
      ? `${stripHtml}
         ${circ.peakHours?.length ? `<div class="ml-drivers">${circ.peakHours.map(h => `<div class="ml-driver"><span>Peak · ${esc(h.label)} (${mins(h.focusSeconds)} focus, ${h.switches} switches)</span><strong>${h.readinessScore}/100</strong></div>`).join("")}</div>` : '<p class="notice">No clear peak hour (&ge;55/100) yet.</p>'}
         ${circ.highFrictionHours?.length ? `<p class="notice spaced">High-friction hours (&lt;45): ${circ.highFrictionHours.map(h => `${esc(h.label)} (${h.readinessScore})`).join(", ")}.</p>` : ""}`
      : empty("Need at least 60 seconds of hourly active browsing or focus segments to build your local-hour readiness profile.")}
  </section>`;

  const moodCard = `<section class="card card-pad">
    <div class="card-header"><h2 class="card-title">Mood × browsing correlations</h2><span class="pill">PG check-ins × Mongo</span></div>
    ${mood?.available
      ? `<div class="ml-drivers">
           <div class="ml-driver"><span>Stress ↔ Tab switch rate (${mood.pairedCheckins} paired check-ins)</span><strong>${mood.stressVsSwitchRate !== null ? `r = ${mood.stressVsSwitchRate > 0 ? "+" : ""}${mood.stressVsSwitchRate}` : "—"}</strong></div>
           <div class="ml-driver"><span>Energy ↔ Focus bout dwell</span><strong>${mood.energyVsDwell !== null ? `r = ${mood.energyVsDwell > 0 ? "+" : ""}${mood.energyVsDwell}` : "—"}</strong></div>
         </div>
         ${(mood.insights || []).map(line => `<p class="notice spaced">${esc(line)}</p>`).join("")}`
      : empty(`Need at least 3 check-ins paired within ±60m of active browsing (${mood?.pairedCheckins || 0} paired so far).`)}
  </section>`;

  const pgH = health?.postgres || {};
  const mgH = health?.mongodb || {};
  const healthCard = `<section class="card card-pad">
    <div class="card-header"><h2 class="card-title">Polyglot store health</h2><span class="pill green">${pgH.consentEpochDrift === 0 || !health ? "Synced" : "Drift detected"}</span></div>
    <div class="scroll-table"><table><thead><tr><th>Engine &amp; Store</th><th>Live Records / Status</th></tr></thead><tbody>
      <tr><td>PostgreSQL 17 · Tasks / Sessions / Segments</td><td>${pgH.tasks ?? "—"} tasks · ${pgH.sessions ?? "—"} sessions · ${pgH.segments ?? "—"} segments</td></tr>
      <tr><td>PostgreSQL 17 · Check-ins &amp; Consent Drift</td><td>${pgH.checkins ?? "—"} check-ins · drift rows: ${pgH.consentEpochDrift ?? 0}</td></tr>
      <tr><td>MongoDB 8 · Active Telemetry &amp; Mirror</td><td>${mgH.activityEvents ?? "—"} activity_events · ${mgH.taskEventMirror ?? "—"} task_event_mirror</td></tr>
      <tr><td>Transactional Outbox Sync</td><td>${pgH.outboxProcessed ?? 0} / ${pgH.outboxTotal ?? 0} dispatched (${pgH.outboxSyncPct ?? 100}%)</td></tr>
    </tbody></table></div>
  </section>`;

  return `${recCard}<div class="ml-grid">${purityCard}${circCard}</div><div class="ml-grid">${moodCard}${healthCard}</div>`;
}
function mlPage() {
  const m = mlReport;
  const bannedSet = new Set(preferences?.banned_domains || []);
  const header = heading(
    "Behavioral ML analysis.",
    "Non-diagnostic pattern scoring from your local MongoDB browsing intervals & tab transitions.",
    `<input type="date" id="report-date" aria-label="Analysis date" value="${selectedDate}">` + btn("nav-settings", "Manage banned sites", "soft"),
  );
  const disclaimer = `<section class="card ml-disclaimer"><strong>Non-diagnostic behavioral signal</strong><p class="notice">${esc(m?.disclaimer || "Non-diagnostic ML pattern analysis computed from your local MongoDB browsing logs and PostgreSQL workflow records. It measures behavioral browsing rhythms (context-switching and fragmentation), not clinical ADHD.")}</p></section>`;
  if (!m || m.status === "insufficient_data") {
    return `${header}${disclaimer}
      <section class="card card-pad">
        <h2 class="card-title">Not enough active browsing data yet</h2>
        <p class="notice">Observed active browsing on ${esc(selectedDate)}: <strong>${time(m?.activeSeconds || 0)}</strong> (minimum required: <strong>${time(m?.minRequiredSeconds || 120)}</strong> across the selected day or rolling 14-day window).</p>
        <div class="row spaced">${btn("load-sample", "Load sample study week", "primary")}${btn("nav-activity", "Open Activity log", "soft")}${btn("nav-settings", "Banned websites", "")}</div>
      </section>${m ? `<div class="spaced">${polyglotFusionHtml(m)}</div>` : ""}`;
  }
  const f = m.features || {};
  const trendBars = (m.trend || []).map(d => {
    const h = d.hyperactivityScore ?? 0;
    const i = d.inattentivenessScore ?? 0;
    const label = d.date ? d.date.slice(5) : "";
    return `<div class="bar-group" title="${esc(d.date)} · Hyp: ${d.hyperactivityScore ?? "n/a"}, Inatt: ${d.inattentivenessScore ?? "n/a"}"><div class="bar-pair"><div class="bar" style="height:${d.hyperactivityScore === null ? 2 : Math.max(4, h)}%;opacity:${d.hyperactivityScore === null ? 0.2 : 1}"></div><div class="bar focus-bar" style="height:${d.inattentivenessScore === null ? 2 : Math.max(4, i)}%;opacity:${d.inattentivenessScore === null ? 0.2 : 1}"></div></div><span>${esc(label)}</span></div>`;
  }).join("");
  const clustersHtml = m.clusters?.available
    ? m.clusters.clusters.map(c => `<div class="ml-cluster-row"><div class="ml-cluster-head"><strong>${esc(c.label)}</strong><span>${c.count} blocks (${Math.round((c.share || 0) * 100)}%)</span></div><div class="ml-cluster-bar"><i style="width:${Math.round((c.share || 0) * 100)}%"></i></div><small class="muted">${c.avgSwitchRatePerMin}/min switches · ${c.avgMedianDwellSeconds}s median dwell · ${c.avgDomainEntropy} entropy</small></div>`).join("")
    : empty(`K-Means (k=3) needs at least ${m.clusters?.minWindowsRequired || 6} active 15-minute windows (${m.clusters?.windowCount || 0} recorded over 14 days).`);
  const topDomainsHtml = (m.topDistractingDomains || []).length
    ? `<ul class="report-list">${m.topDistractingDomains.map(d => `<li><div><strong>${esc(d.domain)}</strong> <small class="muted">· ${mins(d.activeSeconds)} (${d.bouts} ${d.bouts === 1 ? "bout" : "bouts"}, ${Math.round(d.shortBoutRatio * 100)}% &lt;60s)</small></div>${bannedSet.has(d.domain) ? '<span class="pill">Banned</span>' : `<button type="button" class="btn soft" data-action="quick-ban" data-domain="${esc(d.domain)}">Ban site</button>`}</li>`).join("")}</ul>`
    : empty("No active domains observed in this analysis window yet.");
  const scopeLabel = m.scope === "rolling_14d" ? "Rolling 14-day fallback" : `Day · ${selectedDate}`;
  return `${header}${disclaimer}
    <div class="ml-meta-bar"><span class="pill green">${esc(scopeLabel)}</span><span class="notice">${esc(m.modelInfo?.algorithm || "")} · ${m.modelInfo?.totalEventsAnalyzed || 0} MongoDB events analyzed</span></div>
    ${polyglotFusionHtml(m)}
    <div class="ml-grid">
      ${mlCard("Hyperactivity / Restlessness Index", m.indices.hyperactivity, m.baseline?.available ? m.baseline.zHyperactivity : null, m.baseline?.hyperactivityMean, m.baseline?.hyperactivityStd)}
      ${mlCard("Inattentiveness / Drift Index", m.indices.inattentiveness, m.baseline?.available ? m.baseline.zInattentiveness : null, m.baseline?.inattentivenessMean, m.baseline?.inattentivenessStd)}
    </div>
    <div class="ml-grid">
      <section class="card card-pad">
        <div class="card-header"><h2 class="card-title">15-minute window clusters (K-Means)</h2><span class="pill">${m.clusters?.windowCount || 0} windows</span></div>
        ${clustersHtml}
      </section>
      <section class="card card-pad">
        <div class="card-header"><h2 class="card-title">7-day behavioral rhythm</h2><span class="pill">0–100 scale</span></div>
        <div class="chart-legend"><span><i class="legend-swatch browser"></i>Hyperactivity</span><span><i class="legend-swatch focus"></i>Inattentiveness</span></div>
        <div class="chart-wrap"><div class="axis"><span>100</span><span>50</span><span>0</span></div><div class="chart seven-day">${trendBars}</div></div>
      </section>
    </div>
    <div class="ml-grid">
      <section class="card card-pad">
        <h2 class="card-title">MongoDB feature breakdown</h2>
        <div class="scroll-table"><table><thead><tr><th>Feature</th><th>Value</th></tr></thead><tbody>
          <tr><td>Active browsing analyzed</td><td>${time(f.activeSeconds)} (${f.uniqueDomains} domains, ${f.boutCount} bouts)</td></tr>
          <tr><td>Tab switch rate</td><td>${f.switchRatePerMin} / min (${f.tabSwitches} switches)</td></tr>
          <tr><td>Rapid burst switching (&lt;15s gaps)</td><td>${Math.round((f.burstSwitchRatio || 0) * 100)}%</td></tr>
          <tr><td>Short dwell bouts (&lt;60s)</td><td>${Math.round((f.shortBoutRatio || 0) * 100)}%</td></tr>
          <tr><td>Median focus bout duration</td><td>${f.medianDwellSeconds} s</td></tr>
          <tr><td>Normalized domain entropy</td><td>${f.domainEntropy} (0 focused – 1 scattered)</td></tr>
          <tr><td>Active → idle fragmentation</td><td>${f.idleFragmentationRate} / hr</td></tr>
          <tr><td>Off-study / uncategorized ratio</td><td>${Math.round((f.offTaskRatio || 0) * 100)}%</td></tr>
        </tbody></table></div>
      </section>
      <section class="card card-pad">
        <div class="card-header"><h2 class="card-title">Focus guardrails (high-friction sites)</h2>${btn("nav-settings", "Edit ban list", "text")}</div>
        ${topDomainsHtml}
      </section>
    </div>`;
}
function settingsPage() {
  const banned = preferences?.banned_domains || [];
  const bannedPresets = ["youtube.com", "reddit.com", "instagram.com", "x.com", "tiktok.com"].filter(
    (d) => !banned.includes(d),
  );
  return `${heading("Make this space yours.", "Control the support you receive and the data you choose to record.")}<div class="settings-grid"><section class="card card-pad"><h2 class="card-title">A gentler workspace</h2>${[
    ["quiet_mode", "Quiet overview", "Hide overview statistics."],
    [
      "reduced_motion",
      "Reduce motion",
      "Keep transitions still and predictable.",
    ],
  ]
    .map(
      ([key, label, sub]) =>
        `<div class="setting"><div><strong>${label}</strong><p>${sub}</p></div><button class="switch ${preferences[key] ? "on" : ""}" role="switch" aria-checked="${!!preferences[key]}" aria-label="${label}" data-action="preference" data-key="${key}"></button></div>`,
    )
    .join(
      "",
    )}<p class="notice">Reports use your account time zone: ${esc(user.timezone)}.</p></section><section class="card card-pad"><h2 class="card-title">Banned websites (Chrome caution)</h2><p class="notice">Add distraction domains or paste URLs. When opened in Chrome, the companion extension shows a full-tab caution warning before loading the site.</p><form id="banned-form" class="banned-form" novalidate><label class="field"><span>Domain or URL</span><input name="domain" placeholder="youtube.com, reddit.com, or paste a URL" required maxlength="500"><p class="field-error" data-error-for="domain" role="alert"></p></label><p class="form-error" hidden role="alert"></p><button class="btn primary" type="submit">Add banned website</button></form>${bannedPresets.length ? `<div class="filter-chips" style="margin:10px 0 6px" role="group" aria-label="Quick add common distraction sites">${bannedPresets.map((d) => `<button type="button" class="chip" data-action="quick-ban" data-domain="${d}">+ ${d}</button>`).join("")}</div>` : ""}${banned.length ? `<ul class="banned-list">${banned.map(d => `<li><span class="banned-domain">${esc(d)}</span><button type="button" class="btn text button-danger" data-action="unban-domain" data-domain="${esc(d)}">Remove</button></li>`).join("")}</ul>` : empty("No banned websites configured yet.")}</section><section class="card card-pad"><div class="card-header"><h2 class="card-title">Connect Chrome</h2>${btn("pair", "Pair extension", "soft")}</div><p class="notice">Load this project’s extension folder at chrome://extensions, reload Steady, and use Connect & enable tracking above. After the first connection, activity collection continues while the browser is open until you pause it. Manual token pairing is also available.</p>${devices.map((d) => `<div class="device-row"><strong>${esc(d.label)}</strong> <span class="pill ${d.tracking_enabled ? "green" : ""}">${d.revoked_at ? "Revoked" : d.tracking_enabled ? "Tracking enabled" : "Tracking off"}</span><p class="notice">Last upload: ${d.last_seen_at ? stamp(d.last_seen_at) : "none"} · Token expires ${stamp(d.expires_at)}</p>${!d.revoked_at ? btn("revoke", "Revoke access", "", d.id) : ""}</div>`).join("") || empty("No extension paired.")}</section><section class="card card-pad"><h2 class="card-title">Your data</h2><p class="notice">Download your task and activity records. Browser events are retained for up to 30 days. Verified session totals persist until you delete browser records or your account. Deleting browser history also resets verified time, disables tracking, and invalidates queued events. Deleting your account removes every table and collection permanently.</p><div class="row">${btn("export", icon("download") + " Export")}${btn("load-sample", "Load sample study week", "soft")}${btn("purge", "Delete browser records", "button-danger")}${btn("erase-account", "Delete account", "button-danger")}</div><p class="notice">Sample study week populates 7 tasks across 2 projects, focus segments, check-ins, and 4 days of local browsing logs so every chart can be explored right away.</p><p class="notice">Check-ins can be deleted individually in My insights. Tasks remain in history; use Abandoned for work you no longer intend to do.</p></section><section class="card card-pad"><h2 class="card-title">What Steady observes</h2><ul class="intro-steps"><li>Domain names and chosen categories after opt-in.</li><li>Foreground intervals and browser tab transitions.</li><li>Optional self-reports that you enter yourself.</li></ul><p class="notice">No page contents, keystrokes, full URLs, or incognito tracking. No attention inference, diagnosis, or automatic symptom scoring.</p></section><section class="card card-pad"><h2 class="card-title">Recent sign-in activity</h2><p class="notice">Security events recorded in PostgreSQL for your account.</p>${authEvents.length ? `<ul class="audit-list">${authEvents.map((e) => `<li><span>${esc(e.event_type.replaceAll("_", " "))}</span><small class="muted">${stamp(e.occurred_at)}</small></li>`).join("")}</ul>` : empty("No authentication events recorded.")}</section></div>`;
}
function showDialog(title, body) {
  clearBreather();
  $("#modal").innerHTML =
    `<div class="modal-head"><h2>${title}</h2><button class="icon-button" data-action="close" aria-label="Close dialog">${icon("close")}</button></div>${body}`;
  $("#modal").showModal();
}
function openBreatherDialog() {
  showDialog(
    "A 30-second reset.",
    `<p>Follow one slow cycle at a time. Close whenever you feel ready.</p>
     <div class="breather-stage">
       <div class="breath-ring" id="breath-ring" data-phase="inhale">
         <strong id="breath-phase">Inhale</strong>
         <small id="breath-count">4s</small>
       </div>
       <p class="notice" id="breath-cycle">Cycle 1 of 3 · Breathe in gently through your nose</p>
     </div>
     ${btn("close", "Back to focus", "primary full")}`,
  );
  let elapsed = 0;
  const maxSec = 36;
  const phases = [
    ["inhale", "Inhale", "Breathe in gently through your nose"],
    ["hold", "Hold", "Let your shoulders drop"],
    ["exhale", "Exhale", "Slow, unhurried breath out"],
  ];
  const update = () => {
    const cycle = Math.min(3, Math.floor(elapsed / 12) + 1);
    const inCycle = elapsed % 12;
    const pIdx = Math.floor(inCycle / 4);
    const rem = 4 - (inCycle % 4);
    const [key, label, hint] = phases[pIdx];
    const ring = $("#breath-ring");
    if (ring) ring.dataset.phase = key;
    if ($("#breath-phase")) $("#breath-phase").textContent = label;
    if ($("#breath-count")) $("#breath-count").textContent = `${rem}s`;
    if ($("#breath-cycle")) $("#breath-cycle").textContent = `Cycle ${cycle} of 3 · ${hint}`;
  };
  update();
  breatherTimer = setInterval(() => {
    elapsed++;
    if (!$("#modal")?.open || elapsed >= maxSec) {
      clearBreather();
      if ($("#breath-phase") && $("#modal")?.open) {
        $("#breath-phase").textContent = "Ready";
        if ($("#breath-count")) $("#breath-count").textContent = "✓";
        if ($("#breath-cycle")) $("#breath-cycle").textContent = "Take your next small step.";
      }
      return;
    }
    update();
  }, 1000);
}
function getPaletteCommands() {
  if (!user) return [];
  const list = [
    ...Object.entries(names).map(([k, lbl]) => ({
      title: `Go to ${lbl}`,
      meta: "Navigation",
      run: async () => {
        view = k;
        selectedDate = localDate();
        activityCursor = null;
        await refresh();
      },
    })),
    {
      title: "New task",
      meta: "Action",
      run: () => taskDialog(),
    },
    {
      title: "Log check-in (focus / stress / energy)",
      meta: "Action",
      run: () => checkinDialog(),
    },
    {
      title: "Start 30s guided breather",
      meta: "Reset",
      run: () => openBreatherDialog(),
    },
    {
      title: `Switch task layout (${taskView === "list" ? "Board" : "List"})`,
      meta: "View",
      run: () => {
        taskView = taskView === "list" ? "board" : "list";
        view = "tasks";
        render();
      },
    },
    {
      title: `Toggle theme (${typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "Light" : "Dark"})`,
      meta: "Appearance",
      run: () => {
        applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
      },
    },
    {
      title: "Load sample study week",
      meta: "Workspace",
      run: async () => {
        const res = await api("/workspace/sample", "POST", {});
        await refresh();
        toast(res.alreadyLoaded ? "Sample study week is already loaded." : "Sample study week loaded.");
      },
    },
    ...tasks
      .filter((t) => !t.parent_task_id && !["completed", "abandoned"].includes(t.status))
      .slice(0, 8)
      .map((t) => ({
        title: `Focus: ${t.title}`,
        meta: t.project_name || "Personal",
        run: () => {
          pendingStart = { taskId: t.id };
          view = "focus";
          render();
        },
      })),
  ];
  const q = paletteQuery.trim().toLowerCase();
  if (!q) return list.slice(0, 12);
  return list
    .filter((c) => (c.title + " " + c.meta).toLowerCase().includes(q))
    .slice(0, 12);
}
function ensurePaletteEl() {
  if (typeof document === "undefined") return null;
  let el = document.getElementById("cmd-palette");
  if (!el && document.body?.appendChild) {
    el = document.createElement("div");
    el.id = "cmd-palette";
    el.className = "cmd-backdrop";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Command palette");
    el.innerHTML = `<div class="cmd-dialog"><input id="cmd-input" type="search" placeholder="Jump to a view, task, or action…" autocomplete="off" aria-label="Command search"><div id="cmd-list" class="cmd-list"></div><div class="cmd-foot"><span>↑↓ navigate</span><span>↵ open</span><span>Esc close</span></div></div>`;
    el.addEventListener("click", (ev) => {
      if (ev.target === el) closePalette();
    });
    document.body.appendChild(el);
  }
  return el;
}
function renderPaletteList() {
  const listEl = $("#cmd-list");
  if (!listEl) return;
  const cmds = getPaletteCommands();
  if (paletteIdx >= cmds.length) paletteIdx = Math.max(0, cmds.length - 1);
  listEl.innerHTML = cmds.length
    ? cmds
        .map(
          (c, idx) =>
            `<button type="button" class="cmd-item ${idx === paletteIdx ? "active" : ""}" data-action="run-cmd" data-idx="${idx}"><span>${esc(c.title)}</span><small>${esc(c.meta)}</small></button>`,
        )
        .join("")
    : '<p class="notice" style="padding:12px">No matching commands.</p>';
}
function openPalette() {
  if (!user) return;
  const el = ensurePaletteEl();
  if (!el) return;
  paletteOpen = true;
  paletteQuery = "";
  paletteIdx = 0;
  el.hidden = false;
  const inp = $("#cmd-input");
  if (inp) {
    inp.value = "";
    renderPaletteList();
    inp.focus();
  }
}
function closePalette() {
  paletteOpen = false;
  const el = $("#cmd-palette");
  if (el) el.hidden = true;
}
function taskDialog(parentId = null) {
  showDialog(
    parentId ? "One smaller step." : "What would you like to work on?",
    `<form id="task-form" data-parent="${parentId || ""}" novalidate><label class="field"><span>Task name</span><input name="title" required maxlength="160" placeholder="e.g. Draw the enrollment relationship"><p class="field-error" data-error-for="title" role="alert"></p></label><label class="field"><span>Project</span><select name="project_id"><option value="">Personal / no project</option>${projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label><label class="field"><span>Target minutes (required with domains)</span><input name="estimated_minutes" type="number" min="1" max="480"><p class="field-error" data-error-for="estimated_minutes" role="alert"></p></label>${domainFields()}<label class="field"><span>Due date (optional)</span><input name="due_date" type="date"><p class="field-error" data-error-for="due_date" role="alert"></p></label><p class="form-error" hidden role="alert"></p><button class="btn primary full" type="submit">Add to my tasks</button></form>`,
  );
}
async function detail(id) {
  const t = tasks.find((t) => t.id === id),
    history = await api(`/tasks/${id}/history`);
  showDialog(
    "A task, one step at a time.",
    `<form id="edit-task" data-id="${id}" data-version="${t.version}" novalidate><label class="field"><span>Name</span><input name="title" value="${esc(t.title)}" required maxlength="160"><p class="field-error" data-error-for="title" role="alert"></p></label><div class="form-grid"><label class="field"><span>Status</span><select name="status">${["planned", "in_progress", "postponed", "completed", "abandoned"].map((s) => `<option value="${s}" ${t.status === s ? "selected" : ""}>${s.replace("_", " ")}</option>`).join("")}</select></label><label class="field"><span>Estimated minutes</span><input name="estimated_minutes" type="number" min="1" max="480" value="${t.estimated_minutes || ""}" ${t.rules_locked && verified(t) ? "readonly" : ""}><p class="field-error" data-error-for="estimated_minutes" role="alert"></p></label></div>${domainFields(t)}${goalProgress(t)}<label class="field"><span>Due date (optional)</span><input name="due_date" type="date" value="${t.due_at ? esc(isoToInputDate(t.due_at)) : ""}"><p class="field-error" data-error-for="due_date" role="alert"></p></label>${t.actual_seconds > 0 ? `<p class="notice">Session elapsed time on this task: <strong>${mins(t.actual_seconds)}</strong>${t.estimated_minutes ? ` (${Math.round((t.actual_seconds / (t.estimated_minutes * 60)) * 100)}% of ${t.estimated_minutes}m estimate)` : ""}.</p>` : ""}<p class="form-error" hidden role="alert"></p><div class="row"><button class="btn primary" type="submit">Save task</button>${!t.parent_task_id ? btn("add-subtask", "Add a subtask", "", id) : ""}${!t.parent_task_id && !t.subtask_count && !["completed", "abandoned"].includes(t.status) ? btn("breakdown-task", "Break into 3 steps", "soft", id) : ""}</div></form><form id="checkpoint-form" data-id="${id}" novalidate><label class="field"><span>Resume note</span><textarea name="note" required maxlength="2000">${esc(t.resume_note || "")}</textarea><small class="char-count" data-count-for="note">${(t.resume_note || "").length} / 2000</small><p class="field-error" data-error-for="note" role="alert"></p></label><p class="form-error" hidden role="alert"></p><button class="btn soft" type="submit">Save my place</button></form><details class="spaced"><summary>Task & checkpoint history (${history.length})</summary>${history.map((h) => `<div class="history-row"><strong>${esc(h.event_type.replaceAll("_", " "))}${h.new_status ? " → " + esc(h.new_status) : ""}</strong>${h.note ? `<p class="checkpoint-note">“${esc(h.note)}”</p>` : ""}<small>${stamp(h.occurred_at)}</small></div>`).join("")}</details>`,
  );
}
function checkinDialog() {
  const hints = {
    focus: ["1 · Scattered", "2", "3 · Steady", "4", "5 · Absorbed"],
    stress: ["1 · Calm", "2", "3 · Manageable", "4", "5 · Overwhelmed"],
    energy: ["1 · Drained", "2", "3 · Okay", "4", "5 · Energized"],
  };
  showDialog(
    "A moment to check in.",
    `<p>1 is low; 5 is high. Tap a rating to select (or tap again to leave blank).</p><form id="checkin-form" novalidate>${["focus", "stress", "energy"]
      .map(
        (n) =>
          `<div class="field"><span>${n[0].toUpperCase() + n.slice(1)}</span><input type="hidden" name="${n}" value=""><div class="rating-row" role="group" aria-label="${n} rating">${[
            1, 2, 3, 4, 5,
          ]
            .map(
              (i) =>
                `<button type="button" class="rating-btn" data-action="rate-checkin" data-field="${n}" data-val="${i}" aria-pressed="false">${hints[n][i - 1]}</button>`,
            )
            .join("")}</div><p class="field-error" data-error-for="${n}" role="alert"></p></div>`,
      )
      .join(
        "",
      )}<label class="field"><span>Optional note</span><textarea name="note" maxlength="1000"></textarea><small class="char-count" data-count-for="note">0 / 1000</small><p class="field-error" data-error-for="note" role="alert"></p></label><p class="form-error" hidden role="alert"></p><button class="btn primary full" type="submit">Save check-in</button></form>`,
  );
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-action]");
  if (!b) return;
  const a = b.dataset.action,
    id = b.dataset.id;
  b.disabled = true;
  try {
    switch (a) {
      case "check-browser":
        await checkCompanion(); break;
      case "connect-browser": {
        const d = await api("/devices", "POST", { label: "This browser" });
        try { await extension("connect", { token: d.token }); }
        catch (e) { await api(`/devices/${d.id}/revoke`, "POST", {}); throw e; }
        await checkCompanion(); await refresh(); break;
      }
      case "enable-browser":
      case "pause-browser":
        await extension(a === "enable-browser" ? "enable" : "pause");
        await checkCompanion(); await refresh(); break;
      case "nav-activity":
        view = "activity"; activityCursor = null; selectedDate = localDate(); await refresh(); break;
      case "older-activity":
        activityCursor = activityLog.next; await refresh(); break;
      case "newest-activity":
        activityCursor = null; await refresh(); break;
      case "auth-toggle":
        authMode = authMode === "login" ? "register" : "login";
        render();
        break;
      case "retry":
        await boot();
        break;
      case "menu":
        $("#sidebar").classList.toggle("open");
        break;
      case "close":
        clearBreather();
        $("#modal").close();
        break;
      case "open-palette":
        openPalette();
        break;
      case "run-cmd": {
        const cmds = getPaletteCommands();
        const cmd = cmds[Number(b.dataset.idx)];
        closePalette();
        if (cmd) await cmd.run();
        break;
      }
      case "breather":
        openBreatherDialog();
        break;
      case "toggle-zen":
        zenMode = !zenMode;
        view = "focus";
        render();
        break;
      case "toggle-theme":
        applyTheme(
          document.documentElement.dataset.theme === "dark" ? "light" : "dark",
        );
        break;
      case "sound-mode": {
        const nextMode = String(b.dataset.mode || "off");
        soundscape.setMode(nextMode);
        const st = $("#sound-status");
        if (st) {
          const volPct = Math.round(soundscape.getVolume() * 100);
          st.textContent = nextMode === "off" ? "Local Web Audio synthesizer · off" : `Playing ${nextMode} (${volPct}%)`;
        }
        for (const el of document.querySelectorAll('[data-action="sound-mode"]')) {
          const active = el.dataset.mode === soundscape.getMode();
          el.classList.toggle("primary", active);
          el.classList.toggle("soft", !active);
        }
        break;
      }
      case "tasks-view":
        taskView = b.dataset.mode === "board" ? "board" : "list";
        render();
        break;
      case "filter-tasks":
        taskFilter = b.dataset.filter || "all";
        render();
        break;
      case "breakdown-task": {
        const res = await api(`/tasks/${id}/breakdown`, "POST", {});
        if ($("#modal").open) $("#modal").close();
        await refresh();
        toast(`Added ${res.subtasks?.length || 3} starter steps.`);
        break;
      }
      case "quick-status": {
        const t = tasks.find((t) => t.id === id);
        if (!t) break;
        await api("/tasks/" + id, "PATCH", {
          status: b.dataset.status,
          version: t.version,
        });
        await refresh();
        break;
      }
      case "toggle-banner":
        bannerCompact = !bannerCompact;
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("steady-banner-compact", bannerCompact ? "1" : "0");
        }
        render();
        break;
      case "filter-project":
        projectFilter = projectFilter === id ? "" : id || "";
        view = "tasks";
        render();
        break;
      case "fill-note": {
        const area = document.querySelector('#checkpoint-form textarea[name="note"]');
        if (area) {
          area.value = String(b.dataset.note || "");
          const frm = area.closest("form");
          if (frm) frm.dataset.dirty = "true";
          const cEl = frm?.querySelector('[data-count-for="note"]');
          if (cEl) cEl.textContent = `${area.value.length} / 2000`;
          area.focus();
        }
        break;
      }
      case "load-sample": {
        const res = await api("/workspace/sample", "POST", {});
        if (Array.isArray(res.bannedDomains)) {
          preferences = { ...preferences, banned_domains: res.bannedDomains };
        }
        await refresh();
        toast(res.alreadyLoaded ? "Sample study week is already loaded." : "Sample study week loaded across PostgreSQL and MongoDB.");
        break;
      }
      case "nav":
        view = b.dataset.view;
        selectedDate = localDate();
        activityCursor = null;
        await refresh();
        break;
      case "nav-tasks":
        view = "tasks";
        render();
        break;
      case "nav-focus":
        view = "focus";
        render();
        break;
      case "nav-settings":
        view = "settings";
        render();
        break;
      case "quick-ban": {
        const dom = String(b.dataset.domain || "").toLowerCase().replace(/^www\./, "");
        if (!dom) break;
        const nextList = [...new Set([...(preferences.banned_domains || []), dom])].sort();
        const saved = await api("/preferences", "PATCH", { banned_domains: nextList });
        preferences = { ...preferences, ...saved };
        await syncBannedToExtension(preferences.banned_domains);
        render();
        toast(`Caution enabled for ${dom}.`);
        break;
      }
      case "unban-domain": {
        const dom = String(b.dataset.domain || "");
        const nextList = (preferences.banned_domains || []).filter(d => d !== dom);
        const saved = await api("/preferences", "PATCH", { banned_domains: nextList });
        preferences = { ...preferences, ...saved };
        await syncBannedToExtension(preferences.banned_domains);
        render();
        toast(`Removed ${dom} from banned websites.`);
        break;
      }
      case "refresh":
        await refresh();
        toast("Workspace refreshed.");
        break;
      case "logout":
        await api("/auth/logout", "POST", {});
        soundscape.stop();
        zenMode = false;
        projectFilter = "";
        completedChimeSessionId = null;
        rhythm = null;
        clearBreather();
        closePalette();
        if (typeof document !== "undefined") document.title = "Steady — Your pace. Your progress.";
        user = null;
        csrf = "";
        authEvents = [];
        companion = { installed: companion.installed };
        $("#modal").close();
        render();
        break;
      case "add-task":
        taskDialog();
        break;
      case "add-subtask":
        $("#modal").close();
        taskDialog(id);
        break;
      case "task-detail":
        await detail(id);
        break;
      case "toggle-task": {
        const t = tasks.find((t) => t.id === id);
        if (!t) break;
        const nextStatus = t.status === "completed" ? "planned" : "completed";
        await api("/tasks/" + id, "PATCH", {
          status: nextStatus,
          version: t.version,
        });
        await refresh();
        if (nextStatus === "completed" && t.parent_task_id) {
          const parent = tasks.find((p) => p.id === t.parent_task_id);
          const siblings = tasks.filter((c) => c.parent_task_id === t.parent_task_id);
          if (
            parent &&
            !["completed", "abandoned"].includes(parent.status) &&
            siblings.length > 0 &&
            siblings.every((c) => ["completed", "abandoned"].includes(c.status))
          ) {
            toast(`All steps done for “${parent.title}” — ready to check it off!`);
          }
        }
        break;
      }
      case "focus-task": {
        const active = currentSession();
        if (active && id && active.task_id !== id) {
          toast(`You’re currently focusing on “${active.title}”. End that session first to switch tasks.`);
        } else {
          pendingStart = { taskId: id };
        }
        view = "focus";
        render();
        break;
      }
      case "focus-recommended": {
        const active = currentSession();
        const minsGoal = Number(b.dataset.minutes) || 25;
        if (active && id && active.task_id !== id) {
          toast(`You’re currently focusing on “${active.title}”. End that session first to switch tasks.`);
        } else {
          pendingStart = {
            ...(id ? { taskId: id } : {}),
            minutes: minsGoal,
          };
        }
        view = "focus";
        render();
        break;
      }
      case "focus-preset": {
        const input = $("#focus-minutes");
        if (input) {
          input.value = b.dataset.minutes;
          input.removeAttribute("aria-invalid");
          const slot = document.querySelector(
            '#focus-form [data-error-for="minutes"]',
          );
          if (slot) slot.textContent = "";
          if (!currentSession() && $("#timer-digits")) {
            $("#timer-digits").textContent = time(Number(b.dataset.minutes) * 60);
          }
        }
        break;
      }
      case "rate-checkin": {
        const field = b.dataset.field,
          val = b.dataset.val,
          input = document.querySelector(
            `#checkin-form input[name="${field}"]`,
          );
        if (!input) break;
        const next = input.value === val ? "" : val;
        input.value = next;
        for (const el of document.querySelectorAll(
          `#checkin-form [data-field="${field}"]`,
        )) {
          const active = el.dataset.val === next;
          el.classList.toggle("active", active);
          el.setAttribute("aria-pressed", active ? "true" : "false");
        }
        const errSlot = document.querySelector(
          '#checkin-form [data-error-for="focus"]',
        );
        if (errSlot) errSlot.textContent = "";
        break;
      }
      case "pause-focus":
      case "resume-focus":
      case "finish-focus": {
        const activeSess = currentSession();
        await api(`/focus/${id}/${a.split("-")[0]}`, "POST", {});
        await refresh();
        if (
          a === "finish-focus" &&
          activeSess &&
          activeSess.elapsed_seconds >= 1200
        ) {
          toast("Session saved. Consider taking a 5-minute breather.");
        } else if (a === "finish-focus") {
          toast("Session saved. Take a gentle check-in whenever you like.");
        }
        break;
      }
      case "checkin":
        checkinDialog();
        break;
      case "add-project":
        showDialog(
          "Give your project a home.",
          `<form id="project-form" novalidate><label class="field"><span>Project name</span><input name="name" required maxlength="160"><p class="field-error" data-error-for="name" role="alert"></p></label><p class="form-error" hidden role="alert"></p><button class="btn primary full">Create project</button></form>`,
        );
        break;
      case "save-plan": {
        const taskIds = [
          ...document.querySelectorAll("[name=plan-task]:checked"),
        ].map((e) => e.value);
        if (!taskIds.length) {
          toast("Select at least one task before saving a plan.");
          break;
        }
        await api("/plans", "POST", { date: selectedDate, taskIds });
        await refresh();
        toast("A new plan revision is saved.");
        break;
      }
      case "preference":
        preferences[b.dataset.key] = !preferences[b.dataset.key];
        await api("/preferences", "PATCH", {
          quiet_mode: preferences.quiet_mode,
          reduced_motion: preferences.reduced_motion,
        });
        render();
        break;
      case "pair":
        showDialog(
          "Connect your Chrome extension.",
          `<form id="pair-form" novalidate><label class="field"><span>Device name</span><input name="label" required maxlength="160" placeholder="My Chrome profile"><p class="field-error" data-error-for="label" role="alert"></p></label><p class="notice">Pairing allows this extension to upload to your account. Tracking stays off until you enable it in the extension.</p><p class="form-error" hidden role="alert"></p><button class="btn primary full">Generate pairing token</button></form>`,
        );
        break;
      case "erase-account":
        showDialog(
          "Permanently delete your account?",
          `<p>This permanently deletes your tasks, plans, sessions, check-ins, devices, and browser records across PostgreSQL and MongoDB. It cannot be undone.</p><form id="erase-account-form" novalidate><label class="field"><span>Current password</span><input type="password" name="password" autocomplete="current-password" required><p class="field-error" data-error-for="password" role="alert"></p></label><label class="field"><span>Type DELETE to confirm</span><input name="confirmation" autocomplete="off" required placeholder="DELETE"><p class="field-error" data-error-for="confirmation" role="alert"></p></label><p class="form-error" hidden role="alert"></p><button class="btn primary button-danger full" type="submit">Permanently delete account</button></form>`,
        );
        break;
      case "revoke":
        await api("/devices/" + id + "/revoke", "POST", {});
        await refresh();
        toast("Extension access revoked.");
        break;
      case "export": {
        const data = await api("/export");
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(data, null, 2)], {
            type: "application/json",
          }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = "steady-export.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast("Export downloaded.");
        break;
      }
      case "purge":
        showDialog(
          "Delete recorded browser activity?",
          `<p>This permanently removes browser events and verified session time from your local backend and disables tracking. Verified time is reset. Tasks and check-ins are kept.</p>${btn("confirm-purge", "Delete browser events", "primary full")}`,
        );
        break;
      case "confirm-purge":
        await api("/activity", "DELETE");
        $("#modal").close();
        await refresh();
        toast("Browser records deleted and tracking disabled.");
        break;
      case "delete-checkin":
        showDialog(
          "Delete this check-in?",
          `<p>This removes the selected self-report permanently.</p>${btn("confirm-delete-checkin", "Delete check-in", "primary full", id)}`,
        );
        break;
      case "confirm-delete-checkin":
        await api("/checkins/" + id, "DELETE");
        $("#modal").close();
        await refresh();
        break;
    }
  } catch (err) {
    toast(err.message);
  } finally {
    b.disabled = false;
  }
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  clearFormErrors(form);
  const clientFields = validateClient(form);
  if (Object.keys(clientFields).length) {
    showFormErrors(form, {
      message: Object.values(clientFields)[0],
      fields: clientFields,
    });
    return;
  }
  const f = new FormData(form),
    button = form.querySelector("button[type=submit],button:not([type])");
  if (button) button.disabled = true;
  try {
    switch (form.id) {
      case "auth-form": {
        const b = { email: f.get("email"), password: f.get("password") };
        if (authMode === "register") {
          b.displayName = f.get("displayName");
          b.timezone = f.get("timezone");
        }
        const r = await api("/auth/" + authMode, "POST", b);
        user = r.user;
        csrf = r.csrf;
        preferences = (await api("/me")).preferences;
        activityCursor = null;
        selectedDate = localDate();
        await refresh();
        void checkCompanion();
        return;
      }
      case "task-form":
        await api("/tasks", "POST", {
          title: f.get("title"),
          required_domains: parseDomains(f.get("required_domains")),
          project_id: f.get("project_id") || null,
          parent_task_id: form.dataset.parent || null,
          estimated_minutes: f.get("estimated_minutes")
            ? +f.get("estimated_minutes")
            : null,
          due_at: f.get("due_date")
            ? new Date(f.get("due_date") + "T23:59:00").toISOString()
            : null,
        });
        break;
      case "quick-task-form":
        await api("/tasks", "POST", { title: f.get("title") });
        form.reset();
        await refresh();
        toast("Added to My tasks.");
        return;
      case "park-thought-form":
        await api("/tasks", "POST", { title: f.get("title") });
        form.reset();
        await refresh();
        toast("Parked to My tasks — back to focus.");
        return;
      case "edit-task": {
        await api("/tasks/" + form.dataset.id, "PATCH", {
          title: f.get("title"),
          required_domains: parseDomains(f.get("required_domains")),
          status: f.get("status"),
          estimated_minutes: f.get("estimated_minutes")
            ? +f.get("estimated_minutes")
            : null,
          due_at: f.get("due_date")
            ? new Date(f.get("due_date") + "T23:59:00").toISOString()
            : null,
          version: +form.dataset.version,
        });
        const dirtyNote = document
          .querySelector('#checkpoint-form[data-dirty="true"] textarea[name="note"]')
          ?.value?.trim();
        if (dirtyNote) {
          await api(`/tasks/${form.dataset.id}/checkpoints`, "POST", {
            note: dirtyNote,
          });
        }
        break;
      }
      case "project-form":
        await api("/projects", "POST", { name: f.get("name") });
        break;
      case "checkpoint-form":
        await api(`/tasks/${form.dataset.id}/checkpoints`, "POST", {
          note: f.get("note"),
        });
        break;
      case "focus-form": {
        const taskId = f.get("taskId"),
          minutes = +f.get("minutes");
        if (
          !pendingStart?.requestKey ||
          pendingStart.taskId !== taskId ||
          pendingStart.minutes !== minutes
        )
          pendingStart = { taskId, minutes, requestKey: crypto.randomUUID() };
        await api("/focus/start", "POST", pendingStart);
        pendingStart = null;
        break;
      }
      case "checkin-form":
        await api("/checkins", "POST", {
          focus: f.get("focus") ? +f.get("focus") : null,
          stress: f.get("stress") ? +f.get("stress") : null,
          energy: f.get("energy") ? +f.get("energy") : null,
          note: f.get("note"),
        });
        break;
      case "pair-form": {
        const r = await api("/devices", "POST", { label: f.get("label") });
        await refresh();
        showDialog(
          "Your pairing token",
          `<p>Copy this into the Chrome extension popup. It is shown only once. Keep it private.</p><div class="token-box">${esc(r.token)}</div><p class="notice">Expires ${stamp(r.expires_at)}. You can revoke it in Preferences at any time.</p>${btn("close", "Done", "primary full")}`,
        );
        return;
      }
      case "banned-form": {
        const parsed = normalizeDomainInput(f.get("domain"));
        const nextList = [...new Set([...(preferences.banned_domains || []), ...parsed.domains])].sort();
        const saved = await api("/preferences", "PATCH", { banned_domains: nextList });
        preferences = { ...preferences, ...saved };
        await syncBannedToExtension(preferences.banned_domains);
        form.reset();
        render();
        toast("Banned websites updated.");
        return;
      }
      case "erase-account-form":
        await api("/account", "DELETE", {
          password: f.get("password"),
          confirmation: f.get("confirmation"),
        });
        soundscape.stop();
        zenMode = false;
        projectFilter = "";
        completedChimeSessionId = null;
        clearBreather();
        closePalette();
        if (typeof document !== "undefined") document.title = "Steady — Your pace. Your progress.";
        user = null;
        csrf = "";
        tasks = [];
        projects = [];
        sessions = [];
        checkins = [];
        devices = [];
        plans = [];
        authEvents = [];
        report = null;
        mlReport = null;
        rhythm = null;
        $("#modal").close();
        render();
        toast("Account permanently deleted.");
        return;
    }
    if ($("#modal").open) $("#modal").close();
    await refresh();
    toast("Saved to your workspace.");
  } catch (err) {
    showFormErrors(form, err);
  } finally {
    if (button) button.disabled = false;
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "cmd-input") {
    paletteQuery = e.target.value;
    paletteIdx = 0;
    renderPaletteList();
    return;
  }
  if (e.target.id === "sound-volume") {
    const pct = Number(e.target.value);
    soundscape.setVolume(pct / 100);
    const st = $("#sound-status");
    if (st) {
      const m = soundscape.getMode();
      st.textContent = m === "off" ? "Local Web Audio synthesizer · off" : `Playing ${m} (${pct}%)`;
    }
    return;
  }
  if (e.target.id === "search") {
    const p = e.target.selectionStart;
    search = e.target.value;
    render();
    $("#search").focus();
    $("#search").setSelectionRange(p, p);
    return;
  }
  const form = e.target.closest("form");
  if (!form) return;
  form.dataset.dirty = "true";
  if (e.target.name) {
    e.target.removeAttribute("aria-invalid");
    const slot = form.querySelector(`[data-error-for="${e.target.name}"]`);
    if (slot) slot.textContent = "";
  }
  if (e.target.matches("textarea[maxlength]")) {
    const c = form.querySelector(`[data-count-for="${e.target.name}"]`);
    if (c)
      c.textContent = `${e.target.value.length} / ${e.target.getAttribute("maxlength")}`;
  }
  if (form.id === "auth-form" && authMode === "register") {
    const rules = $("#pw-rules");
    if (rules) {
      rules.innerHTML = pwRulesHtml(
        form.querySelector('[name="password"]')?.value,
        form.querySelector('[name="email"]')?.value,
        form.querySelector('[name="displayName"]')?.value,
      );
    }
  }
});
document.addEventListener("change", async (e) => {
  const form = e.target.closest("form");
  if (form) form.dataset.dirty = "true";
  if (form?.id === "focus-form" && e.target.name === "taskId") {
    const task = tasks.find(t => t.id === e.target.value);
    const minVal = task?.estimated_minutes || 25;
    $("#focus-minutes").value = minVal;
    $("#focus-requirements").innerHTML = focusRequirements(task);
    if (!currentSession()) {
      if ($("#timer-digits")) $("#timer-digits").textContent = time(minVal * 60);
      if ($("#timer-label")) $("#timer-label").textContent = verified(task) ? "VERIFIED TARGET READY" : "PLANNED BLOCK READY";
      if ($("#focus-preview-title") && task) {
        $("#focus-preview-title").innerHTML = `Up next<strong>${esc(task.title)}</strong>`;
      }
    }
  }
  if (form?.id === "focus-form" && e.target.name === "minutes" && !currentSession() && $("#timer-digits")) {
    const m = Math.max(1, Math.min(480, Number(e.target.value) || 25));
    $("#timer-digits").textContent = time(m * 60);
  }
  if (e.target.name === "plan-task" && $("#plan-capacity")) {
    const selectedIds = [...document.querySelectorAll("[name=plan-task]:checked")].map((el) => el.value);
    $("#plan-capacity").innerHTML = planCapacityHtml(selectedIds);
  }
  if (e.target.id === "report-date" && e.target.value) {
    selectedDate = e.target.value;
    activityCursor = null;
    try {
      await refresh();
    } catch (err) {
      toast(err.message);
    }
  }
});
function tick() {
  const s = currentSession();
  if (!s || !$("#timer-digits")) {
    if (typeof document !== "undefined" && !s) {
      document.title = "Steady — Your pace. Your progress.";
    }
    return;
  }
  const elapsed = verified(s) ? s.verified_seconds :
    s.elapsed_seconds +
    (s.status === "active" ? (Date.now() - loadedAt) / 1000 : 0);
  const rem = s.planned_seconds - elapsed;
  $("#timer-digits").textContent = time(rem);
  const p = $(".progress");
  if (p)
    p.style.strokeDashoffset = 540 * Math.min(1, elapsed / s.planned_seconds);
  if (typeof document !== "undefined") {
    const label = s.title || "Focus block";
    document.title =
      (s.status === "paused" ? "Paused · " : rem <= 0 ? "Done · " : `${time(rem)} · `) +
      `${label} — Steady`;
  }
  if (rem <= 0 && $("#focus-status-pill")) {
    $("#focus-status-pill").textContent = "Block complete";
  }
  if (s.status === "active" && rem <= 0 && s.id && completedChimeSessionId !== s.id) {
    completedChimeSessionId = s.id;
    soundscape.chime();
    toast("Focus block complete! Wrap up and save your session when ready.");
  }
}
setInterval(tick, 1000);
// Keep server-verified counters current without replacing an in-progress form.
setInterval(async () => {
  if (!user || document.hidden || liveBusy) return;
  liveBusy = true;
  try {
    await checkCompanion();
    if ($("#modal").open || paletteOpen || document.querySelector('form[data-dirty="true"]') || document.activeElement?.matches("input,textarea,select") ||
        (view === "focus" && !currentSession()) || view === "plan" || activityCursor) return;
    await refresh({ background: true });
  } catch (e) { toast("Live update unavailable: " + e.message); }
  finally { liveBusy = false; }
}, 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && user) void checkCompanion(); });
if (typeof window !== "undefined") {
  $("#modal")?.addEventListener?.("close", clearBreather);
  window.addEventListener("keydown", (e) => {
    if (!user) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (paletteOpen) closePalette();
      else openPalette();
      return;
    }
    if (paletteOpen) {
      const cmds = getPaletteCommands();
      if (e.key === "Escape") {
        e.preventDefault();
        closePalette();
      } else if (e.key === "ArrowDown" && cmds.length) {
        e.preventDefault();
        paletteIdx = (paletteIdx + 1) % cmds.length;
        renderPaletteList();
      } else if (e.key === "ArrowUp" && cmds.length) {
        e.preventDefault();
        paletteIdx = (paletteIdx - 1 + cmds.length) % cmds.length;
        renderPaletteList();
      } else if (e.key === "Enter" && cmds[paletteIdx]) {
        e.preventDefault();
        const chosen = cmds[paletteIdx];
        closePalette();
        Promise.resolve(chosen.run()).catch((err) => toast(err.message));
      }
      return;
    }
    if (e.key === "Escape" && zenMode) {
      zenMode = false;
      render();
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && document.activeElement?.matches?.('[role="button"][data-action]')) {
      e.preventDefault();
      document.activeElement.click();
    }
  });
}

// Dark mode toggle (preference stored locally in the browser only).
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("steady-theme", theme);
  const label = theme === "dark" ? "☀ Light" : "☾ Dark";
  for (const b of [
    document.getElementById("theme-toggle"),
    document.getElementById("top-theme-toggle"),
  ]) {
    if (b) b.textContent = label;
  }
}
const themeBtn = document.createElement("button");
themeBtn.id = "theme-toggle";
themeBtn.type = "button";
themeBtn.className = "theme-toggle";
themeBtn.addEventListener("click", () =>
  applyTheme(
    document.documentElement.dataset.theme === "dark" ? "light" : "dark",
  ),
);
document.body.appendChild(themeBtn);
applyTheme(
  localStorage.getItem("steady-theme") ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
);

boot();
