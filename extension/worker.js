const BASE = 'http://localhost:3000/api/extension';
let serial = Promise.resolve();
const run = fn => { serial = serial.then(fn, fn); return serial; };
const read = async () => ({ enabled: false, queue: [], categories: {}, excluded: [], bannedDomains: [], tempAllow: {}, ...await chrome.storage.local.get(null) });
function matchBannedRule(domain, bannedList) {
  return (bannedList || []).find(b => domain === b || domain.endsWith('.' + b)) || null;
}
async function checkBannedTab(tabId, rawUrl) {
  if (!tabId || !rawUrl || !chrome.tabs?.update || !chrome.runtime?.getURL) return false;
  let url;
  try { url = new URL(rawUrl); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  const domain = url.hostname.toLowerCase();
  if (['localhost', '127.0.0.1', '[::1]'].includes(domain)) return false;
  const s = await read();
  const now = Date.now();
  const tempAllow = { ...(s.tempAllow || {}) };
  let pruned = false;
  for (const [k, exp] of Object.entries(tempAllow)) {
    if (!Number.isFinite(exp) || exp <= now) { delete tempAllow[k]; pruned = true; }
  }
  if (pruned) await chrome.storage.local.set({ tempAllow });
  const rule = matchBannedRule(domain, s.bannedDomains);
  if (!rule) return false;
  if ((tempAllow[rule] || 0) > now) return false;
  const target = chrome.runtime.getURL('caution.html') +
    '?domain=' + encodeURIComponent(domain) +
    '&rule=' + encodeURIComponent(rule) +
    '&url=' + encodeURIComponent(rawUrl);
  await chrome.tabs.update(tabId, { url: target });
  return true;
}
async function request(s, path, body) {
  const r = await fetch(BASE + path, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + s.token, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (!r.ok) { const e = new Error('Server response ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
async function stop(message) {
  await chrome.storage.local.set({ enabled: false, queue: [], previous: null, message });
}
async function disconnect(message) {
  await stop(message);
  await chrome.storage.local.set({ token: null, userId: null, deviceId: null, lastSync: null, pendingPause: false, bannedDomains: [], tempAllow: {} });
}
async function snapshot(s) {
  const unknown = async message => { await chrome.storage.local.set({ observationMessage: message }); return null; };
  const win = await chrome.windows.getLastFocused();
  if (!win.focused) return unknown('Not counting: Chrome is not the foreground app.');
  if (win.incognito || win.type !== 'normal') return unknown('Not counting: private or nonstandard browser window.');
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  if (!tab || tab.incognito || !tab.url) return unknown('Not counting: this tab cannot be observed.');
  let url;
  try { url = new URL(tab.url); } catch { return unknown('Not counting: no web page URL.'); }
  if (!['http:', 'https:'].includes(url.protocol)) return unknown('Not counting: browser-internal page.');
  const domain = url.hostname.toLowerCase();
  if (s.excluded.some(x => domain === x || domain.endsWith('.' + x)) || ['localhost', '127.0.0.1', '[::1]'].includes(domain)) return unknown('Not counting: excluded domain or the Steady dashboard.');
  if (!chrome.idle?.queryState) throw new Error('Reload the extension to grant browser permissions.');
  const idle = await chrome.idle.queryState(60);
  await chrome.storage.local.set({ observationMessage: idle === 'active' ? 'Observing ' + domain : 'Not counting: computer is idle or locked.' });
  return { at: Date.now(), tabId: tab.id, state: idle === 'active' ? 'active' : 'idle',
    domain: idle === 'active' ? domain : null,
    category: idle === 'active' ? (s.categories[domain] || 'uncategorized') : 'uncategorized' };
}

// Collection never waits for the server: an outage must not turn browsing into a gap.
async function sample() {
  const s = await read();
  if (s.pendingPause && s.token) {
    try { await request(s, '/consent', { enabled: false }); await chrome.storage.local.set({ pendingPause: false }); }
    catch (e) { if (e.status === 401) await chrome.storage.local.set({ pendingPause: false }); }
    return;
  }
  if (s.enabled && s.token) {
    try {
      const next = await snapshot(s), prev = s.previous, now = Date.now();
      let queue = s.queue;
      if (prev && now > prev.at && now - prev.at <= 60000) {
        // Close the old page even when the next one is excluded, closed, or unfocused.
        // An idle transition conservatively removes the final unsent active interval.
        const state = next?.state === 'idle' ? 'idle' : prev.state;
        queue.push({ eventId: crypto.randomUUID(), type: 'interval', at: new Date(now).toISOString(),
          start: new Date(prev.at).toISOString(), end: new Date(now).toISOString(), state,
          domain: state === 'active' ? prev.domain : null,
          category: state === 'active' ? prev.category : 'uncategorized' });
        if (next && next.tabId !== prev.tabId && next.state === 'active' && prev.state === 'active')
          queue.push({ eventId: crypto.randomUUID(), type: 'tab_switch', at: new Date(now).toISOString() });
      }
      queue = queue.filter(e => now - Date.parse(e.at) < 7 * 86400000).slice(-5000);
      await chrome.storage.local.set({ queue, previous: next });
    } catch (e) {
      await chrome.storage.local.set({ previous: null, message: 'Observation paused: ' + e.message });
    }
  }
  scheduleUpload();
}
let uploading = false;
function scheduleUpload() {
  if (uploading) return;
  uploading = true;
  upload().catch(() => {}).finally(() => { uploading = false; });
}
async function upload() {
  const s = await read();
  if (!s.token || !s.enabled || s.pendingPause) return;
  const same = current => current.token === s.token && current.epoch === s.epoch;
  try {
    const status = await request(s, '/status');
    if (Array.isArray(status.bannedDomains)) await chrome.storage.local.set({ bannedDomains: status.bannedDomains });
    if (!status.trackingEnabled || status.epoch !== s.epoch) {
      await run(async () => { if (same(await read())) await stop('Tracking stopped. Enable it again to give fresh consent.'); });
      return;
    }
    const batch = s.queue.slice(0, 200);
    const result = batch.length ? await request(s, '/events', { epoch: s.epoch, events: batch }) : { accepted: [] };
    await run(async () => {
      const current = await read();
      if (!same(current) || !current.enabled) return;
      const accepted = new Set(result.accepted);
      await chrome.storage.local.set({ queue: current.queue.filter(e => !accepted.has(e.eventId)),
        userId: status.userId, deviceId: status.id, lastSync: Date.now(),
        message: 'Connected · tracking foreground domains' });
    });
    // Drain a backlog without waiting another alarm cycle.
    const current = await read();
    if (same(current) && current.enabled && current.queue.length > 0) await upload();
  } catch (e) {
    await run(async () => {
      const current = await read();
      if (!same(current)) return;
      if (e.status === 401) await disconnect('Connection expired or revoked. Connect again.');
      else if (e.status === 409) await stop('Consent changed. Enable tracking again.');
      else await chrome.storage.local.set({ message: 'Backend unavailable · activity queued locally for retry' });
    });
  }
}
async function enable(s) {
  if (!await chrome.permissions.contains({ permissions: ['tabs', 'idle'] })) throw new Error('Reload the extension and allow browser permissions.');
  if (s.pendingPause) await request(s, '/consent', { enabled: false });
  const r = await request(s, '/consent', { enabled: true });
  await chrome.storage.local.set({ enabled: true, epoch: r.epoch, previous: null, queue: [], pendingPause: false, message: 'Tracking enabled.' });
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.tab) {
    let urlObj = null;
    try { urlObj = sender.url ? new URL(sender.url) : null; } catch {}
    const fromApp = urlObj?.origin === 'http://localhost:3000' && sender.frameId === 0;
    const cautionPrefix = chrome.runtime?.getURL ? chrome.runtime.getURL('caution.html') : null;
    const fromCaution = !!(cautionPrefix && sender.url && sender.url.startsWith(cautionPrefix));
    if (!fromApp && !fromCaution) return;
    if (fromCaution && msg?.action !== 'allow_once') return;
    if (fromApp && !['status', 'connect', 'enable', 'pause', 'sync_banned'].includes(msg?.action)) return;
  }
  run(async () => {
    let s = await read();
    if (msg.action === 'status') {
      // Refresh consent/account identity when the app opens, without exposing credentials.
      if (s.token) {
        try {
          const remote = await request(s, '/status');
          if (Array.isArray(remote.bannedDomains)) await chrome.storage.local.set({ bannedDomains: remote.bannedDomains });
          if (s.enabled && (!remote.trackingEnabled || remote.epoch !== s.epoch)) await stop('Tracking paused remotely.');
          await chrome.storage.local.set({ userId: remote.userId, deviceId: remote.id });
        } catch (e) {
          if (e.status === 401) await disconnect('Connection expired or revoked. Connect again.');
        }
      }
      s = await read();
      return { installed: true, paired: !!s.token, enabled: s.enabled, userId: s.userId,
        deviceId: s.deviceId, queued: s.queue.length, lastSync: s.lastSync || null, message: s.message, observationMessage: s.observationMessage,
        currentDomain: s.previous?.state === 'active' ? s.previous.domain : null,
        bannedCount: (s.bannedDomains || []).length };
    }
    if (msg.action === 'pair' || msg.action === 'connect') {
      const token = String(msg.token || '').trim();
      const status = await request({ token }, '/status');
      if (s.token && s.token !== token) {
        try { await request(s, '/consent', { enabled: false }); }
        catch (e) { if (e.status !== 401) throw e; }
      }
      await request({ token }, '/consent', { enabled: false });
      await stop('Paired; tracking is off.');
      await chrome.storage.local.set({ token, userId: status.userId, deviceId: status.id, pendingPause: false, lastSync: null,
        ...(Array.isArray(status.bannedDomains) ? { bannedDomains: status.bannedDomains } : {}) });
      if (msg.action === 'connect') await enable(await read());
    } else if (msg.action === 'enable') {
      if (!s.enabled) await enable(s);
    } else if (msg.action === 'pause') {
      await stop('Paused locally.');
      await chrome.storage.local.set({ pendingPause: true });
    } else if (msg.action === 'rules') {
      if (sender.tab) throw new Error('Edit exclusions in the extension popup.');
      await chrome.storage.local.set({ excluded: msg.excluded, categories: msg.categories, previous: null, queue: [] });
    } else if (msg.action === 'sync_banned') {
      const bannedDomains = [...new Set((Array.isArray(msg.bannedDomains) ? msg.bannedDomains : [])
        .map(d => String(d || '').trim().toLowerCase()).filter(Boolean))].sort();
      await chrome.storage.local.set({ bannedDomains });
      if (chrome.tabs?.query) {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (tab?.id && tab?.url) await checkBannedTab(tab.id, tab.url);
      }
    } else if (msg.action === 'allow_once') {
      const rawRule = String(msg.rule || msg.domain || '').trim().toLowerCase();
      if (!rawRule) throw new Error('Domain is required.');
      const key = matchBannedRule(rawRule, s.bannedDomains) || rawRule;
      const tempAllow = { ...(s.tempAllow || {}), [key]: Date.now() + 5 * 60000 };
      await chrome.storage.local.set({ tempAllow });
      return { ok: true, allowedUntil: tempAllow[key] };
    } else throw new Error('Unknown action');
    // Do not await nested run calls while holding the serialization lock.
    run(sample);
    return { ok: true };
  }).then(reply, e => reply({ error: e.message }));
  return true;
});
chrome.alarms.onAlarm.addListener(() => run(sample));
chrome.tabs.onActivated.addListener(info => {
  if (info?.tabId && chrome.tabs?.get) {
    Promise.resolve(chrome.tabs.get(info.tabId)).then(t => t?.url && checkBannedTab(t.id, t.url)).catch(() => {});
  }
  run(sample);
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  const candidate = change?.url || (change?.status === 'loading' ? tab?.url : null);
  if (candidate) void checkBannedTab(id, candidate);
  if (change?.url) run(sample);
});
chrome.tabs.onRemoved.addListener(() => run(sample));
chrome.windows.onFocusChanged.addListener(() => run(sample));
let idleListening = false;
function listenIdle() {
  if (idleListening || !chrome.idle?.onStateChanged) return;
  idleListening = true;
  chrome.idle.setDetectionInterval(60);
  chrome.idle.onStateChanged.addListener(() => run(sample));
}
listenIdle();
chrome.permissions.onAdded.addListener(listenIdle);
chrome.permissions.onRemoved.addListener(() => run(() => stop('Browser permission removed.')));
chrome.runtime.onStartup.addListener(() => run(async () => { await chrome.storage.local.set({ previous: null }); await sample(); }));
chrome.runtime.onInstalled.addListener(() => run(async () => { await chrome.storage.local.set({ previous: null }); await sample(); }));
chrome.alarms.get('observe').then(a => { if (!a) chrome.alarms.create('observe', { periodInMinutes: 0.5 }); });
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
