import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const source = await readFile(new URL('../../extension/worker.js', import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };
function harness() {
  let now = 100000, offline = true, errorStatus = null, focused = true, idle = 'active', url = 'https://example.org/page';
  const state = { enabled: true, token: 'test', epoch: 1, queue: [], excluded: [], categories: {}, bannedDomains: [], tempAllow: {} };
  const ev = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); } });
  const tabUpdates = [];
  const chrome = {
    storage: { local: { get: async () => structuredClone(state), set: async data => Object.assign(state, structuredClone(data)), setAccessLevel() {} } },
    windows: { getLastFocused: async () => ({ id: 1, focused, type: 'normal' }), onFocusChanged: ev() },
    tabs: {
      query: async () => [{ id: 1, url }],
      get: async id => ({ id, url }),
      update: async (id, props) => { tabUpdates.push({ id, ...props }); url = props.url; return { id, url: props.url }; },
      onActivated: ev(),
      onUpdated: ev(),
      onRemoved: ev()
    },
    idle: { queryState: async () => idle, onStateChanged: ev(), setDetectionInterval() {} },
    runtime: {
      getURL: path => 'chrome-extension://test-ext-id/' + path,
      onMessage: ev(),
      onStartup: ev(),
      onInstalled: ev()
    },
    permissions: { contains: async () => true, onAdded: ev(), onRemoved: ev() },
    alarms: { get: async () => true, create() {}, onAlarm: ev() }
  };
  const context = vm.createContext({ chrome, URL, AbortSignal, crypto: { randomUUID },
    Date: class extends Date { static now() { return now; } },
    fetch: async (url, opts) => {
      if (offline) throw new TypeError('Failed to fetch');
      if (errorStatus) return { ok: false, status: errorStatus };
      const body = opts.body && JSON.parse(opts.body);
      return { ok: true, json: async () => url.endsWith('/events') ? { accepted: body.events.map(e => e.eventId) } : { trackingEnabled: true, epoch: 1, userId: 'u', id: 'd' } };
    }
  });
  vm.runInContext(source, context);
  return { state, chrome, tabUpdates,
    tick: async (ms = 30000) => { now += ms; await vm.runInContext('run(sample)', context); await settle(); },
    navigate: async nextUrl => {
      url = nextUrl;
      for (const fn of chrome.tabs.onUpdated.listeners) fn(1, { url: nextUrl }, { id: 1, url: nextUrl });
      await settle();
    },
    set: opts => { if ('errorStatus' in opts) errorStatus = opts.errorStatus; if ('offline' in opts) offline = opts.offline; if ('focused' in opts) focused = opts.focused; if ('idle' in opts) idle = opts.idle; if ('url' in opts) url = opts.url; },
    message: async (msg, sender = {}) => { const result = await new Promise(resolve => chrome.runtime.onMessage.listeners[0](msg, sender, resolve)); await settle(); return result; }
  };
}
test('offline collection survives failures and uploads all queued intervals on reconnect', async () => {
  const h = harness(); await h.tick(); await h.tick(); await h.tick();
  assert.equal(h.state.queue.length, 2);
  assert.equal(h.state.previous.domain, 'example.org');
  h.set({ offline: false }); await h.tick();
  assert.equal(h.state.queue.length, 0); assert.ok(h.state.lastSync);
});
test('leaving for an excluded page or another app closes the previous domain', async () => {
  const h = harness(); await h.tick(); h.set({ url: 'http://localhost:3000' }); await h.tick(5000);
  assert.equal(h.state.queue[0].domain, 'example.org');
  assert.equal(Date.parse(h.state.queue[0].end) - Date.parse(h.state.queue[0].start), 5000);
  assert.equal(h.state.previous, null);
  await h.tick(); assert.equal(h.state.queue.length, 1);
  h.set({ url: 'https://example.org' }); await h.tick(); h.set({ focused: false }); await h.tick(5000);
  assert.equal(h.state.queue.length, 2); assert.equal(h.state.previous, null);
});
test('sleep gaps and idle transitions never earn active foreground credit', async () => {
  const h = harness(); await h.tick(); await h.tick(120000);
  assert.equal(h.state.queue.length, 0);
  h.set({ idle: 'idle' }); await h.tick();
  assert.equal(h.state.queue[0].state, 'idle'); assert.equal(h.state.queue[0].domain, null);
});
test('pause immediately clears queued activity and remains paused through offline retries', async () => {
  const h = harness(); await h.tick(); await h.tick();
  const result = await h.message({ action: 'pause' });
  assert.equal(result.ok, true); assert.equal(h.state.enabled, false); assert.equal(h.state.queue.length, 0);
  await h.tick(); assert.equal(h.state.queue.length, 0); assert.equal(h.state.pendingPause, true);
  h.set({ offline: false }); await h.tick(); assert.equal(h.state.pendingPause, false);
});
test('page status never returns the stored pairing token or browsing queue', async () => {
  const h = harness(); const result = await h.message({ action: 'status' });
  assert.equal(result.installed, true); assert.equal(result.token, undefined); assert.equal(result.queue, undefined);
});

test('one-click connect saves account identity and expired credentials offer a fresh connection', async () => {
  const h = harness(); h.set({ offline: false });
  const connected = await h.message({ action: 'connect', token: 'replacement-token' });
  assert.equal(connected.ok, true); assert.equal(h.state.enabled, true);
  assert.equal(h.state.userId, 'u'); assert.equal(h.state.deviceId, 'd');
  h.set({ errorStatus: 401 });
  const status = await h.message({ action: 'status' });
  assert.equal(status.paired, false); assert.equal(status.enabled, false);
  assert.equal(h.state.token, null); assert.equal(h.state.userId, null);
});

test('banned websites redirect matching domains and subdomains to caution page with 5-minute pause', async () => {
  const h = harness();
  await h.message({ action: 'sync_banned', bannedDomains: ['youtube.com'] }, { tab: { id: 1 }, url: 'http://localhost:3000/', frameId: 0 });
  assert.deepEqual(h.state.bannedDomains, ['youtube.com']);

  await h.navigate('https://notyoutube.com/watch');
  assert.equal(h.tabUpdates.length, 0);

  await h.navigate('https://www.youtube.com/watch?v=123');
  assert.equal(h.tabUpdates.length, 1);
  assert.ok(h.tabUpdates[0].url.startsWith('chrome-extension://test-ext-id/caution.html?'));
  assert.match(h.tabUpdates[0].url, /domain=www\.youtube\.com/);

  const allowRes = await h.message(
    { action: 'allow_once', rule: 'youtube.com', domain: 'www.youtube.com' },
    { tab: { id: 1 }, url: 'chrome-extension://test-ext-id/caution.html?domain=www.youtube.com', frameId: 0 },
  );
  assert.equal(allowRes.ok, true);

  await h.navigate('https://www.youtube.com/watch?v=123');
  assert.equal(h.tabUpdates.length, 1);

  await h.tick(6 * 60000);
  await h.navigate('https://youtube.com/');
  assert.equal(h.tabUpdates.length, 2);
});
