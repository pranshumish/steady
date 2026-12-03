import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  analyzeBehavior,
  buildAdaptiveRecommendation,
  computeCircadianProfile,
  computeFeatureVector,
  computeFocusPurity,
  computeMoodCorrelations,
  extractBouts,
  kMeansCluster,
  pearsonR,
  scoreIndices,
} from "../src/ml.js";

const DAY_START = Date.parse("2026-12-03T00:00:00.000Z");
const DAY_END = Date.parse("2026-12-04T00:00:00.000Z");

const iv = (startMs, endMs, domain = "docs.python.org", state = "active", category = "study") => ({
  eventId: randomUUID(),
  type: "interval",
  start: new Date(startMs).toISOString(),
  end: new Date(endMs).toISOString(),
  at: new Date(endMs).toISOString(),
  state,
  domain: state === "active" ? domain : null,
  category: state === "active" ? category : "uncategorized",
});

const sw = (atMs) => ({
  eventId: randomUUID(),
  type: "tab_switch",
  at: new Date(atMs).toISOString(),
});

test("analyzeBehavior returns insufficient_data when active browsing is below 120 seconds", () => {
  const events = [iv(DAY_START + 1000, DAY_START + 61000, "example.org")];
  const res = analyzeBehavior(events, DAY_START, DAY_END, "UTC");
  assert.equal(res.status, "insufficient_data");
  assert.equal(res.activeSeconds, 60);
  assert.equal(res.minRequiredSeconds, 120);
  assert.match(res.disclaimer, /Non-diagnostic/i);
});

test("sustained single-domain study session produces low hyperactivity and low inattentiveness", () => {
  const events = [];
  for (let t = 0; t < 1800; t += 30) {
    events.push(iv(DAY_START + t * 1000, DAY_START + (t + 30) * 1000, "developer.mozilla.org", "active", "study"));
  }
  events.push(sw(DAY_START + 5000));
  const bouts = extractBouts(events);
  assert.equal(bouts.length, 1);
  assert.equal(bouts[0].seconds, 1800);

  const res = analyzeBehavior(events, DAY_START, DAY_END, "UTC");
  assert.equal(res.status, "ok");
  assert.equal(res.scope, "selected_day");
  assert.ok(res.indices.hyperactivity.score < 35, `Expected low hyp, got ${res.indices.hyperactivity.score}`);
  assert.ok(res.indices.inattentiveness.score < 35, `Expected low inatt, got ${res.indices.inattentiveness.score}`);
  assert.equal(res.indices.hyperactivity.band, "Low");
  assert.equal(res.indices.inattentiveness.band, "Low");
});

test("rapid burst switching, short bouts, multi-domain scatter and idle breaks produce elevated indices", () => {
  const domains = ["youtube.com", "reddit.com", "x.com", "news.ycombinator.com", "twitch.tv", "tiktok.com"];
  const events = [];
  let t = 0;
  for (let i = 0; i < 30; i++) {
    const dom = domains[i % domains.length];
    events.push(iv(DAY_START + t * 1000, DAY_START + (t + 25) * 1000, dom, "active", "leisure"));
    events.push(sw(DAY_START + (t + 5) * 1000));
    events.push(sw(DAY_START + (t + 10) * 1000));
    t += 25;
    if (i % 4 === 3) {
      events.push(iv(DAY_START + t * 1000, DAY_START + (t + 10) * 1000, null, "idle"));
      t += 10;
    }
  }
  const f = computeFeatureVector(events);
  const scores = scoreIndices(f);
  assert.ok(scores.hyperactivity.score > 65, `Expected elevated hyp, got ${scores.hyperactivity.score}`);
  assert.ok(scores.inattentiveness.score > 65, `Expected elevated inatt, got ${scores.inattentiveness.score}`);
  assert.equal(scores.hyperactivity.band, "Elevated");
  assert.equal(scores.inattentiveness.band, "Elevated");
});

test("kMeansCluster deterministically groups >=6 active 15-minute windows into 3 labeled clusters", () => {
  const events = [];
  // 2 sustained study windows, 2 mixed windows, 2 scattered windows
  for (let w = 0; w < 6; w++) {
    const base = DAY_START + w * 15 * 60 * 1000;
    if (w < 2) {
      for (let t = 0; t < 600; t += 30) {
        events.push(iv(base + t * 1000, base + (t + 30) * 1000, "docs.python.org", "active", "study"));
      }
    } else if (w < 4) {
      for (let i = 0; i < 6; i++) {
        const d = i % 2 ? "github.com" : "google.com";
        events.push(iv(base + i * 90000, base + i * 90000 + 80000, d, "active", "necessary"));
        events.push(sw(base + i * 90000 + 1000));
      }
    } else {
      const doms = ["youtube.com", "reddit.com", "x.com", "twitch.tv"];
      for (let i = 0; i < 16; i++) {
        events.push(iv(base + i * 25000, base + i * 25000 + 20000, doms[i % 4], "active", "leisure"));
        events.push(sw(base + i * 25000 + 2000));
        events.push(sw(base + i * 25000 + 8000));
        if (i % 3 === 2) {
          events.push(iv(base + i * 25000 + 20000, base + i * 25000 + 24000, null, "idle"));
        }
      }
    }
  }
  const res1 = analyzeBehavior(events, DAY_START, DAY_END, "UTC");
  const res2 = analyzeBehavior(events, DAY_START, DAY_END, "UTC");
  assert.equal(res1.clusters.available, true);
  assert.equal(res1.clusters.windowCount, 6);
  assert.equal(res1.clusters.clusters.length, 3);
  assert.equal(res1.clusters.clusters.reduce((s, c) => s + c.count, 0), 6);
  assert.deepEqual(res1.clusters, res2.clusters);
  assert.ok(kMeansCluster([]).available === false);
});

test("multi-day history computes personal baseline z-scores and 7-day trend", () => {
  const events = [];
  // 3 calm baseline days prior to target day
  for (let d = 1; d <= 3; d++) {
    const start = DAY_START - d * 86400000;
    for (let t = 0; t < 600; t += 30) {
      events.push(iv(start + t * 1000, start + (t + 30) * 1000, "developer.mozilla.org", "active", "study"));
    }
  }
  // Target day: scattered
  const doms = ["youtube.com", "reddit.com", "x.com", "instagram.com"];
  for (let i = 0; i < 20; i++) {
    events.push(iv(DAY_START + i * 25000, DAY_START + i * 25000 + 20000, doms[i % 4], "active", "leisure"));
    events.push(sw(DAY_START + i * 25000 + 2000));
    events.push(sw(DAY_START + i * 25000 + 8000));
  }
  const res = analyzeBehavior(events, DAY_START, DAY_END, "UTC");
  assert.equal(res.trend.length, 7);
  assert.equal(res.baseline.available, true);
  assert.equal(res.baseline.daysCount, 3);
  assert.ok(res.baseline.zHyperactivity > 1.5);
  assert.equal(res.baseline.anomaly, true);
});

test("computeFocusPurity measures PostgreSQL segment x MongoDB domain alignment and banned exposure", () => {
  const segStart = DAY_START + 9 * 3600000;
  const segments = [
    {
      started_at: new Date(segStart).toISOString(),
      ended_at: new Date(segStart + 600000).toISOString(),
      required_domains: ["developer.mozilla.org"],
    },
  ];
  const events = [
    iv(segStart, segStart + 450000, "developer.mozilla.org", "active", "study"),
    iv(segStart + 450000, segStart + 600000, "youtube.com", "active", "leisure"),
  ];
  const purity = computeFocusPurity(events, segments, ["youtube.com"]);
  assert.equal(purity.focusBrowsingSeconds, 600);
  assert.equal(purity.onTaskSeconds, 450);
  assert.equal(purity.offTaskSeconds, 150);
  assert.equal(purity.focusPurityPct, 75);
  assert.equal(purity.bannedExposure.bannedSeconds, 150);
  assert.equal(purity.bannedExposure.bannedHits, 1);
  assert.equal(purity.bannedExposure.domains[0].domain, "youtube.com");
});

test("computeCircadianProfile identifies calm peak hours and scattered high-friction hours", () => {
  const events = [];
  const segs = [
    {
      started_at: new Date(DAY_START + 9 * 3600000).toISOString(),
      ended_at: new Date(DAY_START + 9 * 3600000 + 600000).toISOString(),
      required_domains: ["docs.python.org"],
    },
  ];
  for (let t = 0; t < 600; t += 30) {
    events.push(iv(DAY_START + 9 * 3600000 + t * 1000, DAY_START + 9 * 3600000 + (t + 30) * 1000, "docs.python.org", "active", "study"));
  }
  const h22 = DAY_START + 22 * 3600000;
  for (let i = 0; i < 10; i++) {
    events.push(iv(h22 + i * 25000, h22 + i * 25000 + 20000, ["youtube.com", "reddit.com", "x.com"][i % 3], "active", "leisure"));
    events.push(sw(h22 + i * 25000 + 5000));
    events.push(sw(h22 + i * 25000 + 10000));
  }
  const checkins = [
    { focus: 5, recorded_at: new Date(DAY_START + 9 * 3600000 + 300000).toISOString() },
    { focus: 1, recorded_at: new Date(h22 + 100000).toISOString() },
  ];
  const prof = computeCircadianProfile(events, segs, checkins, "UTC");
  assert.equal(prof.available, true);
  assert.equal(prof.peakHours[0].label, "09:00");
  assert.equal(prof.highFrictionHours[0].label, "22:00");
});

test("computeMoodCorrelations computes positive stress vs switching correlation and adaptive recommendation", () => {
  assert.equal(pearsonR([1, 2], [2, 4]), null);
  assert.equal(pearsonR([1, 2, 3], [2, 4, 6]), 1);

  const checkins = [];
  const events = [];
  for (let i = 0; i < 4; i++) {
    const t = DAY_START + (i + 1) * 4 * 3600000;
    checkins.push({ stress: i + 1, energy: 5 - i, recorded_at: new Date(t).toISOString() });
    for (let k = 0; k < 4; k++) {
      events.push(iv(t - 60000 + k * 30000, t - 35000 + k * 30000, "example.org", "active", "study"));
    }
    for (let s = 0; s < (i + 1) * 3; s++) {
      events.push(sw(t - 50000 + s * 4000));
    }
  }
  const corr = computeMoodCorrelations(events, checkins);
  assert.equal(corr.available, true);
  assert.equal(corr.pairedCheckins, 4);
  assert.ok(corr.stressVsSwitchRate > 0.7, `expected strong positive r, got ${corr.stressVsSwitchRate}`);

  const recHigh = buildAdaptiveRecommendation(
    [{ id: "t1", title: "Task A", status: "in_progress", estimated_minutes: 25, required_domains: ["example.org"] }],
    { hyperactivity: { score: 80 }, inattentiveness: { score: 50 } },
    { peakHours: [{ label: "09:00" }] },
  );
  assert.equal(recHigh.recommendedMinutes, 15);
  assert.equal(recHigh.task.id, "t1");
  assert.equal(recHigh.peakHourHint, "09:00");
});
