import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import pg from "pg";

const base = process.env.TEST_URL || "http://localhost:3000/api";
const WARMUP = 3;
const RUNS = 15;

function summarize(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const n = s.length;
  const mean = s.reduce((a, b) => a + b, 0) / n;
  const q = (p) => s[Math.min(n - 1, Math.floor((p / 100) * n))];
  const round2 = (v) => Math.round(v * 100) / 100;
  return {
    runs: n,
    meanMs: round2(mean),
    p50Ms: round2(q(50)),
    p95Ms: round2(q(95)),
    minMs: round2(s[0]),
    maxMs: round2(s[n - 1]),
  };
}

async function run() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let cookie = "";
  let csrf = "";
  let user = null;
  const password = "cedar-river-maple-84";

  async function api(path, method = "GET", body, expected = 200, bearer) {
    const r = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        "X-CSRF-Token": csrf,
        ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await r.json();
    assert.equal(r.status, expected, `${path} returned ${r.status}: ${JSON.stringify(data)}`);
    if (r.headers.get("set-cookie")) cookie = r.headers.get("set-cookie").split(";")[0];
    if (data.csrf) csrf = data.csrf;
    return data;
  }

  try {
    const reg = await api(
      "/auth/register",
      "POST",
      {
        email: `bench-${randomUUID()}@example.test`,
        password,
        displayName: "Polyglot Benchmark",
        timezone: "UTC",
      },
      201,
    );
    user = reg.user;

    const proj = await api("/projects", "POST", { name: "Algorithms" }, 201);
    const task = await api(
      "/tasks",
      "POST",
      {
        title: "Solve graph traversal problems",
        project_id: proj.id,
        estimated_minutes: 25,
        required_domains: ["developer.mozilla.org"],
      },
      201,
    );
    await api(
      "/tasks",
      "POST",
      {
        title: "Read BFS notes",
        parent_task_id: task.id,
        estimated_minutes: 10,
      },
      201,
    );
    await api(`/tasks/${task.id}/checkpoints`, "POST", { note: "Stopped at adjacency list" }, 201);

    const today = new Date().toISOString().slice(0, 10);
    await api("/plans", "POST", { date: today, taskIds: [task.id] }, 201);
    await api("/preferences", "PATCH", { banned_domains: ["youtube.com", "reddit.com"] });

    // Start focus session and move its timestamp into an active multi-hour test window
    const session = await api(
      "/focus/start",
      "POST",
      { taskId: task.id, minutes: 25, requestKey: randomUUID() },
      201,
    );

    const nowMs = Date.now();
    const todayStart = Date.parse(today + "T00:00:00.000Z");
    const segStart = Math.max(todayStart + 3600000, nowMs - 3 * 3600000);
    const segEnd = segStart + 1800000;
    await pool.query("UPDATE focus_sessions SET started_at=$3 WHERE user_id=$1 AND id=$2", [
      user.id,
      session.id,
      new Date(segStart),
    ]);
    await pool.query(
      "UPDATE work_segments SET started_at=$3, ended_at=$4 WHERE user_id=$1 AND session_id=$2",
      [user.id, session.id, new Date(segStart), new Date(segEnd)],
    );
    await pool.query("UPDATE focus_sessions SET status='finished', ended_at=$3 WHERE user_id=$1 AND id=$2", [
      user.id,
      session.id,
      new Date(segEnd),
    ]);

    // Insert 4 check-ins spanning calm vs stressed hours across the last 4 days
    const checkinHours = [
      { ts: segStart + 600000, focus: 5, stress: 1, energy: 5 },
      { ts: nowMs - 86400000 - 3600000, focus: 2, stress: 5, energy: 2 },
      { ts: nowMs - 2 * 86400000 - 3600000, focus: 4, stress: 2, energy: 4 },
      { ts: nowMs - 3 * 86400000 - 3600000, focus: 3, stress: 4, energy: 2 },
    ];
    for (const c of checkinHours) {
      await pool.query(
        "INSERT INTO checkins(user_id,focus,stress,energy,recorded_at) VALUES($1,$2,$3,$4,$5)",
        [user.id, c.focus, c.stress, c.energy, new Date(c.ts)],
      );
    }

    const dev = await api("/devices", "POST", { label: "Bench Chrome" }, 201);
    const consent = await api("/extension/consent", "POST", { enabled: true }, 200, dev.token);

    // Seed 600+ MongoDB events across focus segment (MDN + banned slip) & historical baseline days
    const batch = [];
    const pushIv = (a, b, domain, state = "active", category = "study") => {
      batch.push({
        eventId: randomUUID(),
        type: "interval",
        start: new Date(a).toISOString(),
        end: new Date(b).toISOString(),
        at: new Date(b).toISOString(),
        state,
        domain: state === "active" ? domain : null,
        category: state === "active" ? category : "uncategorized",
      });
    };
    const pushSw = (at) => batch.push({ eventId: randomUUID(), type: "tab_switch", at: new Date(at).toISOString() });

    // 1. Inside today's focus segment: 25 min on developer.mozilla.org + 2 min slip on youtube.com
    for (let t = segStart; t < segStart + 1500000; t += 30000) {
      pushIv(t, t + 30000, "developer.mozilla.org", "active", "study");
    }
    for (let t = segStart + 1500000; t < segStart + 1620000; t += 30000) {
      pushIv(t, t + 30000, "youtube.com", "active", "leisure");
      pushSw(t + 5000);
    }

    // 2. Historical check-in windows (days -1..-3) with multi-window clusters
    for (let d = 1; d <= 3; d++) {
      const center = checkinHours[d].ts;
      const noisy = checkinHours[d].stress >= 4;
      for (let k = 0; k < 40; k++) {
        const ts = center - 900000 + k * 40000;
        const dom = noisy
          ? ["reddit.com", "x.com", "youtube.com"][k % 3]
          : "developer.mozilla.org";
        pushIv(ts, ts + 25000, dom, "active", noisy ? "leisure" : "study");
        if (noisy) {
          pushSw(ts + 4000);
          pushSw(ts + 10000);
        }
      }
      // Two extra 15-min windows per day to exercise K-Means clustering
      for (let k = 0; k < 20; k++) {
        const ts = center + 1800000 + k * 30000;
        pushIv(ts, ts + 25000, "github.com", "active", "necessary");
        if (k % 3 === 0) pushSw(ts + 5000);
      }
    }

    for (let i = 0; i < batch.length; i += 200) {
      await api("/extension/events", "POST", { epoch: consent.epoch, events: batch.slice(i, i + 200) }, 200, dev.token);
    }

    // Wait briefly for outbox dispatcher (runs every 5s in server.js) or verify counts cleanly
    await new Promise((r) => setTimeout(r, 1500));

    const ml = await api("/ml/analysis?date=" + today);
    assert.equal(ml.status, "ok");
    assert.ok(ml.focusPurity.focusBrowsingSeconds >= 1500, `focusBrowsingSeconds=${ml.focusPurity.focusBrowsingSeconds}`);
    assert.ok(ml.focusPurity.focusPurityPct > 80 && ml.focusPurity.focusPurityPct < 100, `purity=${ml.focusPurity.focusPurityPct}`);
    assert.ok(ml.focusPurity.bannedExposure.bannedSeconds >= 120, `bannedSeconds=${ml.focusPurity.bannedExposure.bannedSeconds}`);
    assert.equal(ml.circadianProfile.available, true);
    assert.ok(ml.circadianProfile.peakHours.length >= 1);
    assert.equal(ml.moodCorrelations.available, true);
    assert.ok(ml.moodCorrelations.stressVsSwitchRate > 0, `stress r=${ml.moodCorrelations.stressVsSwitchRate}`);
    assert.equal(ml.clusters.available, true);
    assert.equal(ml.clusters.clusters.length, 3);
    assert.ok(ml.polyglotHealth.postgres.tasks >= 2);
    assert.ok(ml.polyglotHealth.mongodb.activityEvents >= batch.length - 10);
    assert.equal(ml.polyglotHealth.postgres.consentEpochDrift, 0);
    assert.ok(ml.adaptiveRecommendation.recommendedMinutes >= 15);

    const exported = await api("/export");
    assert.ok(exported.activityEvents.length > 0);
    assert.equal(exported.user_preferences[0].banned_domains.length, 2);

    // Exercise 1-click 3-step ADHD breakdown & 14-day PG+Mongo rhythm endpoint
    const rawTask = await api(
      "/tasks",
      "POST",
      { title: "Implement red-black tree insertion", estimated_minutes: 30 },
      201,
    );
    const broken = await api(`/tasks/${rawTask.id}/breakdown`, "POST", {}, 201);
    assert.equal(broken.subtasks.length, 3);
    await api(`/tasks/${rawTask.id}/breakdown`, "POST", {}, 409);

    const rhythm = await api("/reports/rhythm?days=14");
    assert.equal(rhythm.days.length, 14);
    assert.ok(rhythm.activeDaysCount >= 1);

    // Measure live HTTP latencies over R=15 requests
    const endpoints = [
      ["GET /api/tasks (PG17)", "/tasks"],
      ["GET /api/reports/daily (PG17 + Mongo8)", `/reports/daily?date=${today}`],
      ["GET /api/reports/rhythm (14d PG17 + Mongo8)", "/reports/rhythm?days=14"],
      ["GET /api/activity (Mongo8 cursor)", `/activity?date=${today}`],
      ["GET /api/ml/analysis (PG17 x Mongo8 ML Fusion)", `/ml/analysis?date=${today}`],
    ];
    const httpBenchmarks = [];
    for (const [label, path] of endpoints) {
      for (let w = 0; w < WARMUP; w++) await api(path);
      const times = [];
      for (let r = 0; r < RUNS; r++) {
        const t0 = performance.now();
        await api(path);
        times.push(performance.now() - t0);
      }
      httpBenchmarks.push({ endpoint: label, ...summarize(times) });
    }

    // Verify POST /api/workspace/sample end-to-end on a fresh account & clean it up
    await api("/account", "DELETE", { password, confirmation: "DELETE" });
    user = null;
    const sampleReg = await api(
      "/auth/register",
      "POST",
      {
        email: `sample-${randomUUID()}@example.test`,
        password,
        displayName: "Study Sample Check",
        timezone: "UTC",
      },
      201,
    );
    user = sampleReg.user;
    const seededFirst = await api("/workspace/sample", "POST", {}, 201);
    assert.equal(seededFirst.ok, true);
    assert.equal(seededFirst.alreadyLoaded, false);
    assert.ok(seededFirst.seeded.mongoEvents >= 250);
    const seededAgain = await api("/workspace/sample", "POST", {}, 200);
    assert.equal(seededAgain.alreadyLoaded, true);
    const sampleMl = await api(`/ml/analysis?date=${today}`);
    assert.equal(sampleMl.status, "ok");
    assert.equal(sampleMl.clusters.available, true);
    assert.equal(sampleMl.circadianProfile.available, true);
    assert.equal(sampleMl.moodCorrelations.available, true);
    assert.equal(sampleMl.polyglotHealth.postgres.consentEpochDrift, 0);
    assert.equal(sampleMl.polyglotHealth.postgres.outboxSyncPct, 100);

    console.log("\n=== Live Polyglot E2E Check & HTTP Latency Benchmark ===");
    console.log("Verified cross-store signals:", {
      mongoEventsSeeded: batch.length,
      focusPurityPct: ml.focusPurity.focusPurityPct,
      bannedSeconds: ml.focusPurity.bannedExposure.bannedSeconds,
      peakHours: ml.circadianProfile.peakHours.map((h) => `${h.label} (${h.readinessScore})`),
      stressVsSwitchRate: ml.moodCorrelations.stressVsSwitchRate,
      energyVsDwell: ml.moodCorrelations.energyVsDwell,
      clustersCount: ml.clusters.windowCount,
      pgTasks: ml.polyglotHealth.postgres.tasks,
      mongoEventsStored: ml.polyglotHealth.mongodb.activityEvents,
      consentEpochDrift: ml.polyglotHealth.postgres.consentEpochDrift,
      rhythmActiveDays: rhythm.activeDaysCount,
      sampleMongoEvents: seededFirst.seeded.mongoEvents,
      sampleOutboxSyncPct: sampleMl.polyglotHealth.postgres.outboxSyncPct,
    });
    console.table(httpBenchmarks);
  } finally {
    if (user) await api("/account", "DELETE", { password, confirmation: "DELETE" });
    await pool.end();
  }
}

run();
