// This bridge is injected only into the local Steady app; tokens never leave it.
if (location.origin === 'http://localhost:3000' && window === window.top) {
  window.addEventListener('message', async event => {
    const msg = event.data;
    if (event.source !== window || event.origin !== location.origin || msg?.source !== 'steady-app' ||
        typeof msg.id !== 'string' || !['status', 'connect', 'enable', 'pause', 'sync_banned'].includes(msg.action)) return;
    try {
      const extra = msg.action === 'connect'
        ? { token: msg.token }
        : msg.action === 'sync_banned'
          ? { bannedDomains: msg.bannedDomains }
          : {};
      const result = await chrome.runtime.sendMessage({ action: msg.action, ...extra });
      window.postMessage({ source: 'steady-companion', id: msg.id, ...result }, location.origin);
    } catch {
      window.postMessage({ source: 'steady-companion', id: msg.id, error: 'Reload this page after reloading the extension.' }, location.origin);
    }
  });
}
