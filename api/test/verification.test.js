import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesDomain, verifiedProgress } from '../src/verification.js';
const event = (start, end, domain = 'learn.example.org', state = 'active') => ({ type: 'interval', start, end, domain, state });
const segment = (started_at, ended_at) => ({ started_at, ended_at });

test('required domains match exact hosts and subdomains, never lookalike suffixes', () => {
  assert.equal(matchesDomain('learn.example.org', ['example.org']), true);
  assert.equal(matchesDomain('example.org', ['example.org']), true);
  assert.equal(matchesDomain('notexample.org', ['example.org']), false);
  assert.equal(matchesDomain('example.org.evil.com', ['example.org']), false);
  assert.equal(matchesDomain(null, ['example.org']), false);
});
test('25 minutes requires 1500 seconds of matching activity, not wall-clock session time', () => {
  const work = [segment(0, 1800000)];
  const observations = [event(0, 600000), event(600000, 900000, 'other.org'), event(900000, 1800000)];
  const p = verifiedProgress([], observations, work, ['example.org'], 1800000);
  assert.equal(p.seconds, 1500);
});
test('idle, wrong sites, paused time, pre-session and post-session time never count', () => {
  const observations = [event(0, 200000), event(200000, 250000, null, 'idle'), event(250000, 300000, 'wrong.org')];
  const p = verifiedProgress([], observations, [segment(50000, 100000), segment(150000, 175000)], ['example.org'], 300000);
  assert.equal(p.seconds, 75);
});
test('retries, overlapping devices and out-of-order uploads cannot inflate verified time', () => {
  const work = [segment(0, null)];
  const p = verifiedProgress([], [event(20000, 40000), event(0, 30000)], work, ['example.org'], 50000);
  const again = verifiedProgress(p.ranges, [event(0, 30000), event(20000, 40000)], work, ['example.org'], 50000);
  assert.equal(again.seconds, 40);
  assert.deepEqual(again.ranges, [[0, 40000]]);
  assert.deepEqual(p.ranges, [[0, 40000]]);
});
test('future observations are clipped to server time and manual sessions earn no verification', () => {
  assert.equal(verifiedProgress([], [event(0, 90000)], [segment(0, null)], ['example.org'], 30000).seconds, 30);
  assert.equal(verifiedProgress([], [event(0, 90000)], [segment(0, null)], [], 90000).seconds, 0);
});
