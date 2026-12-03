const params = new URLSearchParams(location.search);
const domain = params.get('domain') || 'this website';
const rule = params.get('rule') || domain;
const targetUrl = params.get('url') || '';

document.getElementById('blocked-domain').textContent = domain;

const statusEl = document.getElementById('caution-status');
const proceedBtn = document.getElementById('proceed-anyway');
const closeBtn = document.getElementById('close-tab');

let safeTarget = '';
try {
  const parsed = new URL(targetUrl);
  if (['http:', 'https:'].includes(parsed.protocol)) safeTarget = parsed.href;
} catch {
  safeTarget = '';
}

if (!safeTarget) {
  proceedBtn.disabled = true;
}

closeBtn.addEventListener('click', () => {
  if (chrome.tabs?.getCurrent) {
    chrome.tabs.getCurrent(tab => {
      if (tab?.id && chrome.tabs?.remove) chrome.tabs.remove(tab.id);
      else window.close();
    });
  } else {
    window.close();
  }
});

proceedBtn.addEventListener('click', async () => {
  if (!safeTarget) return;
  proceedBtn.disabled = true;
  statusEl.textContent = 'Pausing caution check for 5 minutes…';
  try {
    const r = await chrome.runtime.sendMessage({ action: 'allow_once', rule, domain });
    if (r?.error) throw new Error(r.error);
    location.replace(safeTarget);
  } catch (err) {
    proceedBtn.disabled = false;
    statusEl.textContent = err?.message || 'Could not temporarily allow this site.';
  }
});
