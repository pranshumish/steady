import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
const base = process.env.TEST_URL || 'http://localhost:3000/api';

test('verified task lifecycle with real PostgreSQL, MongoDB, delayed uploads and completion enforcement', async () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let cookie = '', csrf = '', user;
  const password = 'maple-river-cedar-42';
  async function api(path, method = 'GET', body, expected = 200, bearer) {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie,
      'X-CSRF-Token': csrf, ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await r.json();
    assert.equal(r.status, expected, JSON.stringify(result));
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    if (result.csrf) csrf = result.csrf;
    return result;
  }
  try {
    const registered = await api('/auth/register', 'POST', { email: randomUUID() + '@example.test', password, displayName: 'Tracking test', timezone: 'UTC' }, 201);
    user = registered.user;
    await api('/tasks', 'POST', { title: 'Missing target', required_domains: ['example.org'] }, 400);
    await api('/tasks', 'POST', { title: 'Bad domain', estimated_minutes: 25, required_domains: ['https://example.org/path'] }, 400);
    const task = await api('/tasks', 'POST', { title: 'Verify 25 minutes', estimated_minutes: 25, required_domains: ['EXAMPLE.org', 'example.org'] }, 201);
    assert.deepEqual(task.required_domains, ['example.org']);
    await api(`/tasks/${task.id}`, 'PATCH', { version: task.version, status: 'completed' }, 409);
    const session = await api('/focus/start', 'POST', { taskId: task.id, minutes: 25, requestKey: randomUUID() }, 201);
    assert.deepEqual(session.required_domains, ['example.org']);
    let current = (await api('/tasks'))[0];
    await api(`/tasks/${task.id}`, 'PATCH', { version: current.version, required_domains: [] }, 409);
    // Move only this test account's segment back in time to simulate a full block.
    const start = Date.now() - 1801000;
    await pool.query('UPDATE focus_sessions SET started_at=$3 WHERE user_id=$1 AND id=$2', [user.id, session.id, new Date(start)]);
    await pool.query('UPDATE work_segments SET started_at=$3 WHERE user_id=$1 AND session_id=$2', [user.id, session.id, new Date(start)]);
    const d = await api('/devices', 'POST', { label: 'Verification fixture' }, 201);
    const updatedPrefs = await api('/preferences', 'PATCH', { banned_domains: ['YouTube.com', 'reddit.com', 'youtube.com'] });
    assert.deepEqual(updatedPrefs.banned_domains, ['reddit.com', 'youtube.com']);
    const extStatus = await api('/extension/status', 'GET', undefined, 200, d.token);
    assert.equal(extStatus.userId, user.id);
    assert.deepEqual(extStatus.bannedDomains, ['reddit.com', 'youtube.com']);
    const consent = await api('/extension/consent', 'POST', { enabled: true }, 200, d.token);
    const interval = (from, until, domain = 'learn.example.org', state = 'active') => ({ eventId: randomUUID(), type: 'interval',
      start: new Date(start + from * 1000).toISOString(), end: new Date(start + until * 1000).toISOString(),
      at: new Date(start + until * 1000).toISOString(), state, domain, category: 'study' });
    const records = [];
    for (let t = 0; t < 1490; t += 60) records.push(interval(t, Math.min(t + 60, 1490)));
    for (let t = 1490; t < 1800; t += 60) records.push(interval(t, Math.min(t + 60, 1800), 'other.org'));
    records.push(interval(1490, 1500, null, 'idle'));
    const upload = (items, device = d, epoch = consent.epoch) => api('/extension/events', 'POST', { epoch, events: items }, 200, device.token);
    await upload(records); await upload(records);
    assert.equal((await api('/focus'))[0].verified_seconds, 1490);
    await api(`/focus/${session.id}/finish`, 'POST', {});
    current = (await api('/tasks'))[0];
    await api(`/tasks/${task.id}`, 'PATCH', { status: 'completed', version: current.version }, 409);
    // Observations from before finishing can arrive later and close the last 10 s.
    const final = interval(1490, 1500);
    await upload([final]);
    const second = await api('/devices', 'POST', { label: 'Overlapping browser' }, 201);
    const secondConsent = await api('/extension/consent', 'POST', { enabled: true }, 200, second.token);
    await upload([...records, final], second, secondConsent.epoch);
    assert.equal((await api('/focus'))[0].verified_seconds, 1500);
    current = (await api('/tasks'))[0];
    assert.equal(current.verified_seconds, 1500);
    await api(`/tasks/${task.id}`, 'PATCH', { status: 'completed', version: current.version });
    const days = [...new Set([new Date(start).toISOString().slice(0, 10), final.at.slice(0, 10)])];
    let verifiedTotal = 0;
    for (const date of days) verifiedTotal += (await api('/reports/daily?date=' + date)).verifiedFocusSeconds;
    assert.equal(verifiedTotal, 1500);
    const day = final.at.slice(0, 10), seen = new Set(); let cursor = null;
    const ml = await api('/ml/analysis?date=' + day);
    assert.equal(ml.status, 'ok');
    assert.match(ml.disclaimer, /Non-diagnostic/i);
    assert.ok(ml.indices && typeof ml.indices.hyperactivity.score === 'number');
    assert.ok(typeof ml.indices.inattentiveness.score === 'number');
    do {
      const page = await api('/activity?' + new URLSearchParams({ date: day, limit: '7', ...(cursor || {}) }));
      for (const row of page.items) {
        const key = row.deviceId + row.eventId;
        assert.ok(!seen.has(key), 'cursor must not repeat records'); seen.add(key);
        assert.equal(row.userId, undefined); assert.equal(row.digest, undefined);
      }
      cursor = page.next;
    } while (cursor);
    assert.ok(seen.has(d.id + final.eventId)); assert.ok(seen.has(second.id + final.eventId));
    await api('/activity', 'DELETE');
    assert.equal((await api('/focus'))[0].verified_seconds, 0);
    assert.equal((await api('/activity?date=' + day)).items.length, 0);
    await api('/extension/events', 'POST', { epoch: consent.epoch, events: [final] }, 409, d.token);
  } finally {
    if (user) await api('/account', 'DELETE', { password, confirmation: 'DELETE' });
    await pool.end();
  }
});
