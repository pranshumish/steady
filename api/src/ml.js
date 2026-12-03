import { DateTime } from "luxon";
import { median, unionSeconds } from "./metrics.js";
import { matchesDomain } from "./verification.js";

const MIN_ACTIVE_SECONDS = 120;
const BOUT_MERGE_GAP_MS = 5000;
const BURST_GAP_MS = 15000;
const WINDOW_MS = 15 * 60 * 1000;
const MIN_WINDOW_ACTIVE_SECONDS = 60;

const round = (value, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};

const sigmoid = (z) => 100 / (1 + Math.exp(-z));

const bandFor = (score) =>
  score < 35 ? "Low" : score <= 65 ? "Moderate" : "Elevated";

/**
 * Merge contiguous active intervals on the same domain separated by <= 5s
 * into browsing bouts for dwell-time and fragmentation calculations.
 */
export function extractBouts(events) {
  const active = events
    .filter((e) => e.type === "interval" && e.state === "active" && e.domain)
    .map((e) => ({
      domain: e.domain,
      category: e.category || "uncategorized",
      start: +new Date(e.start),
      end: +new Date(e.end),
    }))
    .filter((e) => Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const bouts = [];
  for (const item of active) {
    const prev = bouts.at(-1);
    if (
      prev &&
      prev.domain === item.domain &&
      item.start - prev.end <= BOUT_MERGE_GAP_MS
    ) {
      prev.end = Math.max(prev.end, item.end);
      prev.seconds = (prev.end - prev.start) / 1000;
    } else {
      bouts.push({
        domain: item.domain,
        category: item.category,
        start: item.start,
        end: item.end,
        seconds: (item.end - item.start) / 1000,
      });
    }
  }
  return bouts;
}

/**
 * Compute standardized behavioral features from raw MongoDB activity events.
 */
export function computeFeatureVector(events) {
  const intervals = events
    .filter((e) => e.type === "interval")
    .map((e) => ({
      ...e,
      startMs: +new Date(e.start),
      endMs: +new Date(e.end),
    }))
    .filter(
      (e) =>
        Number.isFinite(e.startMs) &&
        Number.isFinite(e.endMs) &&
        e.endMs > e.startMs,
    )
    .sort((a, b) => a.startMs - b.startMs);

  const activeIntervals = intervals.filter((e) => e.state === "active");
  const idleIntervals = intervals.filter((e) => e.state === "idle");

  const activeSeconds = unionSeconds(
    activeIntervals.map((e) => [e.startMs, e.endMs]),
  );
  const idleSeconds = unionSeconds(
    idleIntervals.map((e) => [e.startMs, e.endMs]),
  );

  const switches = events
    .filter((e) => e.type === "tab_switch")
    .map((e) => +new Date(e.at))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const tabSwitches = switches.length;
  const switchRatePerMin = tabSwitches / Math.max(activeSeconds / 60, 1);

  let burstCount = 0;
  for (let i = 1; i < switches.length; i++) {
    if (switches[i] - switches[i - 1] < BURST_GAP_MS) burstCount++;
  }
  const burstSwitchRatio =
    switches.length >= 2 ? burstCount / (switches.length - 1) : 0;

  const bouts = extractBouts(events);
  const boutCount = bouts.length;
  const shortBoutRatio = boutCount
    ? bouts.filter((b) => b.seconds < 60).length / boutCount
    : 0;
  const medianDwellSeconds = median(bouts.map((b) => b.seconds)) ?? 0;

  const byDomain = new Map();
  const byCategory = { study: 0, necessary: 0, leisure: 0, uncategorized: 0 };
  for (const e of activeIntervals) {
    if (e.domain) {
      if (!byDomain.has(e.domain)) byDomain.set(e.domain, []);
      byDomain.get(e.domain).push([e.startMs, e.endMs]);
    }
    const cat = e.category || "uncategorized";
    if (!byCategory[cat]) byCategory[cat] = [];
  }

  const domainTotals = new Map();
  let sumDomainSeconds = 0;
  for (const [domain, pairList] of byDomain) {
    const secs = unionSeconds(pairList);
    if (secs > 0) {
      domainTotals.set(domain, secs);
      sumDomainSeconds += secs;
    }
  }
  const uniqueDomains = domainTotals.size;
  let domainEntropy = 0;
  if (uniqueDomains > 1 && sumDomainSeconds > 0) {
    let h = 0;
    for (const secs of domainTotals.values()) {
      const p = secs / sumDomainSeconds;
      if (p > 0) h -= p * Math.log2(p);
    }
    domainEntropy = Math.min(1, Math.max(0, h / Math.log2(Math.max(2, uniqueDomains))));
  }

  let activeToIdle = 0;
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i - 1].state === "active" && intervals[i].state === "idle") {
      activeToIdle++;
    }
  }
  const idleFragmentationRate =
    activeToIdle / Math.max(activeSeconds / 3600, 0.25);

  const catPairMap = new Map();
  for (const e of activeIntervals) {
    const cat = e.category || "uncategorized";
    if (!catPairMap.has(cat)) catPairMap.set(cat, []);
    catPairMap.get(cat).push([e.startMs, e.endMs]);
  }
  const studySec = unionSeconds(catPairMap.get("study") || []);
  const necessarySec = unionSeconds(catPairMap.get("necessary") || []);
  const leisureSec = unionSeconds(catPairMap.get("leisure") || []);
  const uncatSec = unionSeconds(catPairMap.get("uncategorized") || []);

  const offTaskRatio =
    studySec + necessarySec > 0 && activeSeconds > 0
      ? Math.min(1, (leisureSec + uncatSec) / activeSeconds)
      : 0.5;

  return {
    activeSeconds: round(activeSeconds, 1),
    idleSeconds: round(idleSeconds, 1),
    tabSwitches,
    boutCount,
    uniqueDomains,
    switchRatePerMin: round(switchRatePerMin, 3),
    burstSwitchRatio: round(burstSwitchRatio, 3),
    shortBoutRatio: round(shortBoutRatio, 3),
    medianDwellSeconds: round(medianDwellSeconds, 1),
    domainEntropy: round(domainEntropy, 3),
    idleFragmentationRate: round(idleFragmentationRate, 2),
    offTaskRatio: round(offTaskRatio, 3),
  };
}

/**
 * Deterministic standardized K-Means (k = 3) over 15-minute active windows.
 */
export function kMeansCluster(windows, k = 3, maxIter = 25) {
  if (!Array.isArray(windows) || windows.length < 6) {
    return {
      available: false,
      windowCount: Array.isArray(windows) ? windows.length : 0,
      minWindowsRequired: 6,
      clusters: [],
    };
  }

  const keys = [
    "switchRatePerMin",
    "shortBoutRatio",
    "domainEntropy",
    "idleFragmentationRate",
  ];
  const n = windows.length;
  const rawVecs = windows.map((w) => keys.map((key) => Number(w[key]) || 0));

  const means = keys.map(
    (_, j) => rawVecs.reduce((s, v) => s + v[j], 0) / n,
  );
  const stds = keys.map((_, j) => {
    const variance =
      rawVecs.reduce((s, v) => s + (v[j] - means[j]) ** 2, 0) / n;
    return Math.sqrt(variance) || 1;
  });

  const zVecs = rawVecs.map((v) => v.map((val, j) => (val - means[j]) / stds[j]));

  const order = zVecs
    .map((v, idx) => ({ idx, score: v.reduce((s, x) => s + x, 0) }))
    .sort((a, b) => a.score - b.score || a.idx - b.idx);

  const initIdx =
    k === 3
      ? [order[0].idx, order[Math.floor(n / 2)].idx, order[n - 1].idx]
      : Array.from({ length: k }, (_, i) =>
          order[Math.floor((i * (n - 1)) / Math.max(1, k - 1))].idx,
        );

  let centroids = initIdx.map((idx) => [...zVecs[idx]]);
  let assignments = new Array(n).fill(0);

  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let bestK = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        let d = 0;
        for (let j = 0; j < keys.length; j++) {
          const diff = zVecs[i][j] - centroids[c][j];
          d += diff * diff;
        }
        if (d < bestDist) {
          bestDist = d;
          bestK = c;
        }
      }
      if (assignments[i] !== bestK) {
        assignments[i] = bestK;
        changed = true;
      }
    }

    const sums = Array.from({ length: k }, () => new Array(keys.length).fill(0));
    const counts = new Array(k).fill(0);
    for (let i = 0; i < n; i++) {
      const c = assignments[i];
      counts[c]++;
      for (let j = 0; j < keys.length; j++) sums[c][j] += zVecs[i][j];
    }

    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        centroids[c] = sums[c].map((val) => val / counts[c]);
      }
    }
    if (!changed) break;
  }

  const names =
    k === 3
      ? ["Sustained Focus", "Mixed Rhythm", "High-Friction / Scattered"]
      : Array.from({ length: k }, (_, i) => `Cluster ${i + 1}`);

  const clusterRows = centroids
    .map((centroid, c) => {
      const memberIdx = [];
      for (let i = 0; i < n; i++) if (assignments[i] === c) memberIdx.push(i);
      const count = memberIdx.length;
      const avg = (prop) =>
        count
          ? round(
              memberIdx.reduce((s, idx) => s + (Number(windows[idx][prop]) || 0), 0) /
                count,
              2,
            )
          : 0;
      return {
        frictionScore: centroid.reduce((s, x) => s + x, 0),
        count,
        share: round(count / n, 3),
        avgSwitchRatePerMin: avg("switchRatePerMin"),
        avgMedianDwellSeconds: avg("medianDwellSeconds"),
        avgDomainEntropy: avg("domainEntropy"),
      };
    })
    .sort((a, b) => a.frictionScore - b.frictionScore)
    .map(({ frictionScore, ...rest }, idx) => ({
      label: names[idx] || `Cluster ${idx + 1}`,
      ...rest,
    }));

  return {
    available: true,
    windowCount: n,
    k,
    clusters: clusterRows,
  };
}

/**
 * Interpretable logistic scoring for behavioral Hyperactivity / Restlessness
 * and Inattentiveness / Drift (0-100).
 */
export function scoreIndices(features) {
  const f = features;
  const hypZ =
    0.95 * ((f.switchRatePerMin - 1.2) / 1.0) +
    0.7 * ((f.burstSwitchRatio - 0.25) / 0.2) +
    0.6 * ((f.shortBoutRatio - 0.45) / 0.25);

  const inattZ =
    0.85 * ((1 - Math.min(f.medianDwellSeconds, 300) / 300 - 0.5) / 0.25) +
    0.6 * ((f.domainEntropy - 0.55) / 0.25) +
    0.6 * ((f.idleFragmentationRate - 2.5) / 2.0) +
    0.35 * ((f.offTaskRatio - 0.5) / 0.3);

  const hypScore = round(sigmoid(hypZ), 1);
  const inattScore = round(sigmoid(inattZ), 1);

  return {
    hyperactivity: {
      score: hypScore,
      band: bandFor(hypScore),
      drivers: [
        {
          key: "switchRatePerMin",
          label: "Tab switch rate",
          value: f.switchRatePerMin,
          unit: "/min",
          weightPct: 42,
        },
        {
          key: "burstSwitchRatio",
          label: "Burst switching (<15s gaps)",
          value: round(f.burstSwitchRatio * 100, 1),
          unit: "%",
          weightPct: 31,
        },
        {
          key: "shortBoutRatio",
          label: "Short dwell bouts (<60s)",
          value: round(f.shortBoutRatio * 100, 1),
          unit: "%",
          weightPct: 27,
        },
      ],
    },
    inattentiveness: {
      score: inattScore,
      band: bandFor(inattScore),
      drivers: [
        {
          key: "medianDwellSeconds",
          label: "Short median focus dwell",
          value: f.medianDwellSeconds,
          unit: "s",
          weightPct: 35,
        },
        {
          key: "domainEntropy",
          label: "Domain entropy (scatter)",
          value: f.domainEntropy,
          unit: "",
          weightPct: 25,
        },
        {
          key: "idleFragmentationRate",
          label: "Active → idle fragmentation",
          value: f.idleFragmentationRate,
          unit: "/hr",
          weightPct: 25,
        },
        {
          key: "offTaskRatio",
          label: "Off-study / uncategorized share",
          value: round(f.offTaskRatio * 100, 1),
          unit: "%",
          weightPct: 15,
        },
      ],
    },
  };
}

function eventTimestamp(e) {
  return e.type === "interval" ? +new Date(e.start) : +new Date(e.at);
}

function build15MinWindows(events) {
  const buckets = new Map();
  for (const e of events) {
    const ts = eventTimestamp(e);
    if (!Number.isFinite(ts)) continue;
    const key = Math.floor(ts / WINDOW_MS);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(e);
  }
  const windows = [];
  for (const [key, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const f = computeFeatureVector(list);
    if (f.activeSeconds >= MIN_WINDOW_ACTIVE_SECONDS) {
      windows.push({ windowStart: key * WINDOW_MS, ...f });
    }
  }
  return windows;
}

function computeTopDistractingDomains(events, limit = 5) {
  const bouts = extractBouts(events);
  const byDomain = new Map();
  for (const b of bouts) {
    if (!byDomain.has(b.domain)) {
      byDomain.set(b.domain, {
        domain: b.domain,
        seconds: 0,
        bouts: 0,
        shortBouts: 0,
        category: b.category,
      });
    }
    const row = byDomain.get(b.domain);
    row.seconds += b.seconds;
    row.bouts++;
    if (b.seconds < 60) row.shortBouts++;
    if (b.category === "leisure") row.category = "leisure";
  }
  return [...byDomain.values()]
    .map((d) => ({
      domain: d.domain,
      activeSeconds: round(d.seconds, 1),
      bouts: d.bouts,
      shortBoutRatio: d.bouts ? round(d.shortBouts / d.bouts, 3) : 0,
      category: d.category,
      frictionWeight:
        d.seconds * (1 + (d.bouts ? d.shortBouts / d.bouts : 0) + (d.category === "leisure" ? 0.6 : 0)),
    }))
    .sort((a, b) => b.frictionWeight - a.frictionWeight)
    .slice(0, limit)
    .map(({ frictionWeight, ...rest }) => rest);
}

/**
 * Cross-store Focus Purity & Banned-Site Guardrail:
 * Sweeps MongoDB active intervals against PostgreSQL work_segments + required_domains
 * and PostgreSQL user_preferences.banned_domains in O(n log n + s log s) time.
 */
export function computeFocusPurity(events, segments = [], bannedDomains = []) {
  const active = events
    .filter((e) => e.type === "interval" && e.state === "active" && e.domain)
    .map((e) => ({
      domain: String(e.domain).toLowerCase(),
      category: e.category || "uncategorized",
      startMs: +new Date(e.start),
      endMs: +new Date(e.end),
    }))
    .filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs) && e.endMs > e.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const now = Date.now();
  const segs = (segments || [])
    .map((s) => ({
      startMs: +new Date(s.started_at),
      endMs: s.ended_at ? +new Date(s.ended_at) : now,
      required: Array.isArray(s.required_domains) ? s.required_domains : [],
    }))
    .filter((s) => Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs > s.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const allFocusPairs = [];
  const onTaskPairs = [];
  const offTaskByDomain = new Map();

  let segIdx = 0;
  for (const ev of active) {
    while (segIdx < segs.length && segs[segIdx].endMs <= ev.startMs) segIdx++;
    for (let j = segIdx; j < segs.length && segs[j].startMs < ev.endMs; j++) {
      const s = segs[j];
      const ovA = Math.max(ev.startMs, s.startMs);
      const ovB = Math.min(ev.endMs, s.endMs);
      if (ovB <= ovA) continue;
      allFocusPairs.push([ovA, ovB]);
      const isOnTask = s.required.length
        ? matchesDomain(ev.domain, s.required)
        : ["study", "necessary"].includes(ev.category);
      if (isOnTask) {
        onTaskPairs.push([ovA, ovB]);
      } else {
        if (!offTaskByDomain.has(ev.domain)) offTaskByDomain.set(ev.domain, []);
        offTaskByDomain.get(ev.domain).push([ovA, ovB]);
      }
    }
  }

  const focusBrowsingSeconds = round(unionSeconds(allFocusPairs), 1);
  const onTaskSeconds = round(unionSeconds(onTaskPairs), 1);
  const offTaskSeconds = round(Math.max(0, focusBrowsingSeconds - onTaskSeconds), 1);
  const focusPurityPct =
    focusBrowsingSeconds > 0
      ? round((onTaskSeconds / focusBrowsingSeconds) * 100, 1)
      : null;

  const offTaskTopDomains = [...offTaskByDomain.entries()]
    .map(([domain, pairs]) => ({ domain, seconds: round(unionSeconds(pairs), 1) }))
    .filter((d) => d.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 5);

  const bannedRules = (bannedDomains || []).map((b) => String(b).toLowerCase()).filter(Boolean);
  const bannedAllPairs = [];
  const bannedByDomain = new Map();
  let bannedHits = 0;
  if (bannedRules.length) {
    for (const ev of active) {
      if (matchesDomain(ev.domain, bannedRules)) {
        bannedHits++;
        const pair = [ev.startMs, ev.endMs];
        bannedAllPairs.push(pair);
        if (!bannedByDomain.has(ev.domain)) bannedByDomain.set(ev.domain, []);
        bannedByDomain.get(ev.domain).push(pair);
      }
    }
  }
  const bannedSeconds = round(unionSeconds(bannedAllPairs), 1);
  const bannedList = [...bannedByDomain.entries()]
    .map(([domain, pairs]) => ({ domain, seconds: round(unionSeconds(pairs), 1) }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 5);

  return {
    segmentCount: segs.length,
    focusBrowsingSeconds,
    onTaskSeconds,
    offTaskSeconds,
    focusPurityPct,
    offTaskTopDomains,
    bannedExposure: {
      ruleCount: bannedRules.length,
      bannedSeconds,
      bannedHits,
      domains: bannedList,
    },
  };
}

/**
 * Group PostgreSQL focus segments + check-ins with MongoDB activity by local hour (0-23).
 */
export function computeCircadianProfile(events, segments = [], checkins = [], timezone = "UTC") {
  const hourBucketCache = new Map();
  const localHour = (ts) => {
    const key = Math.floor(ts / 3600000);
    let hr = hourBucketCache.get(key);
    if (hr === undefined) {
      hr = DateTime.fromMillis(ts, { zone: timezone }).hour;
      hourBucketCache.set(key, hr);
    }
    return hr;
  };

  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    activePairs: [],
    switches: 0,
    domainMap: new Map(),
    focusPairs: [],
    checkinFocusVals: [],
  }));

  for (const e of events) {
    if (e.type === "interval" && e.state === "active") {
      const a = +new Date(e.start);
      const b = +new Date(e.end);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
      const h = localHour(a);
      const bucket = buckets[h];
      bucket.activePairs.push([a, b]);
      if (e.domain) {
        if (!bucket.domainMap.has(e.domain)) bucket.domainMap.set(e.domain, []);
        bucket.domainMap.get(e.domain).push([a, b]);
      }
    } else if (e.type === "tab_switch") {
      const at = +new Date(e.at);
      if (!Number.isFinite(at)) continue;
      buckets[localHour(at)].switches++;
    }
  }

  const now = Date.now();
  for (const s of segments || []) {
    const a = +new Date(s.started_at);
    const b = s.ended_at ? +new Date(s.ended_at) : now;
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
    buckets[localHour(a)].focusPairs.push([a, b]);
  }

  for (const c of checkins || []) {
    if (c.focus === null || c.focus === undefined) continue;
    const at = +new Date(c.recorded_at);
    if (!Number.isFinite(at)) continue;
    buckets[localHour(at)].checkinFocusVals.push(Number(c.focus));
  }

  const hours = [];
  for (const b of buckets) {
    const activeSeconds = round(unionSeconds(b.activePairs), 1);
    const focusSeconds = round(unionSeconds(b.focusPairs), 1);
    if (activeSeconds + focusSeconds < 60) continue;

    let entropy = 0;
    const domTotals = [];
    let domSum = 0;
    for (const pairList of b.domainMap.values()) {
      const sec = unionSeconds(pairList);
      if (sec > 0) {
        domTotals.push(sec);
        domSum += sec;
      }
    }
    if (domTotals.length > 1 && domSum > 0) {
      let h = 0;
      for (const s of domTotals) {
        const p = s / domSum;
        if (p > 0) h -= p * Math.log2(p);
      }
      entropy = Math.min(1, h / Math.log2(domTotals.length));
    }

    const switchRate = b.switches / Math.max(activeSeconds / 60, 1);
    const switchPenalty = Math.min(45, switchRate * 14);
    const entropyPenalty = entropy * 20;
    const focusBonus =
      (focusSeconds / Math.max(activeSeconds + focusSeconds, 1)) * 20;
    const avgCheckinFocus = b.checkinFocusVals.length
      ? b.checkinFocusVals.reduce((x, y) => x + y, 0) / b.checkinFocusVals.length
      : null;
    const moodAdj = avgCheckinFocus !== null ? (avgCheckinFocus - 3) * 10 : 0;

    const readinessScore = round(
      Math.min(
        100,
        Math.max(0, 75 - switchPenalty - entropyPenalty + focusBonus + moodAdj),
      ),
      1,
    );

    hours.push({
      hour: b.hour,
      label: `${String(b.hour).padStart(2, "0")}:00`,
      activeSeconds,
      focusSeconds,
      switches: b.switches,
      avgCheckinFocus: avgCheckinFocus !== null ? round(avgCheckinFocus, 1) : null,
      readinessScore,
    });
  }

  const sortedDesc = [...hours].sort(
    (a, b) => b.readinessScore - a.readinessScore || a.hour - b.hour,
  );
  const peakHours = sortedDesc.filter((h) => h.readinessScore >= 55).slice(0, 3);
  const highFrictionHours = hours
    .filter((h) => h.readinessScore < 45)
    .sort((a, b) => a.readinessScore - b.readinessScore || a.hour - b.hour)
    .slice(0, 3);

  return {
    available: hours.length > 0,
    hours,
    peakHours,
    highFrictionHours,
  };
}

/**
 * Exact Pearson r across numeric arrays (>= 3 points with non-zero variance).
 */
export function pearsonR(xs, ys) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 3) {
    return null;
  }
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 0 ? round(num / den, 3) : null;
}

/**
 * Correlate PostgreSQL check-in mood ratings with nearby (+/-60m) MongoDB browsing features.
 */
export function computeMoodCorrelations(events, checkins = []) {
  if (!Array.isArray(checkins) || !checkins.length || !events.length) {
    return {
      available: false,
      pairedCheckins: 0,
      stressVsSwitchRate: null,
      energyVsDwell: null,
      insights: [],
    };
  }

  const WINDOW = 60 * 60 * 1000;
  const stressXs = [];
  const stressYs = [];
  const energyXs = [];
  const energyYs = [];
  let pairedCheckins = 0;

  for (const c of checkins) {
    const at = +new Date(c.recorded_at);
    if (!Number.isFinite(at)) continue;
    const slice = events.filter((e) => {
      const ts = eventTimestamp(e);
      return Number.isFinite(ts) && ts >= at - WINDOW && ts <= at + WINDOW;
    });
    const f = computeFeatureVector(slice);
    if (f.activeSeconds < 60) continue;
    pairedCheckins++;
    if (c.stress !== null && c.stress !== undefined) {
      stressXs.push(Number(c.stress));
      stressYs.push(f.switchRatePerMin);
    }
    if (c.energy !== null && c.energy !== undefined) {
      energyXs.push(Number(c.energy));
      energyYs.push(f.medianDwellSeconds);
    }
  }

  const stressVsSwitchRate = pearsonR(stressXs, stressYs);
  const energyVsDwell = pearsonR(energyXs, energyYs);
  const insights = [];
  if (stressVsSwitchRate !== null && stressVsSwitchRate >= 0.4) {
    insights.push(
      `Higher reported stress aligns with faster tab switching (r = +${stressVsSwitchRate}).`,
    );
  } else if (stressVsSwitchRate !== null && stressVsSwitchRate <= -0.4) {
    insights.push(
      `Higher stress aligns with fewer tab switches (r = ${stressVsSwitchRate}).`,
    );
  }
  if (energyVsDwell !== null && energyVsDwell >= 0.4) {
    insights.push(
      `Higher energy aligns with longer focus dwell times (r = +${energyVsDwell}).`,
    );
  } else if (energyVsDwell !== null && energyVsDwell <= -0.4) {
    insights.push(
      `Higher energy coincides with shorter browsing bouts (r = ${energyVsDwell}).`,
    );
  }

  return {
    available: stressVsSwitchRate !== null || energyVsDwell !== null,
    pairedCheckins,
    stressVsSwitchRate,
    energyVsDwell,
    insights,
  };
}

/**
 * Adaptive focus duration and next-task suggestion from behavioral friction + PostgreSQL open tasks.
 */
export function buildAdaptiveRecommendation(openTasks = [], indices = null, circadianProfile = null) {
  let recommendedMinutes = 25;
  let frictionLevel = "baseline";
  let reason =
    "Not enough recent browsing data for adaptive sizing yet; starting with a standard 25-minute block.";

  if (indices) {
    const maxScore = Math.max(
      indices.hyperactivity?.score ?? 0,
      indices.inattentiveness?.score ?? 0,
    );
    if (maxScore > 65) {
      recommendedMinutes = 15;
      frictionLevel = "high";
      reason =
        "Elevated context-switching or drift detected; a gentler 15-minute start lowers initiation friction.";
    } else if (maxScore >= 35) {
      recommendedMinutes = 25;
      frictionLevel = "moderate";
      reason =
        "Moderate browsing rhythm; a balanced 25-minute block matches your current pace.";
    } else {
      recommendedMinutes = 45;
      frictionLevel = "steady";
      reason =
        "Low fragmentation and steady dwell; your patterns support a deeper 45-minute block.";
    }
  }

  const candidates = (openTasks || [])
    .filter((t) => !["completed", "abandoned"].includes(t.status))
    .map((t) => ({
      t,
      priority:
        (t.status === "in_progress" ? 1000 : 0) +
        (t.required_domains?.length ? 200 : 0) +
        (!t.parent_task_id ? 20 : 0) -
        (Number(t.estimated_minutes) || 60) * 0.1,
    }))
    .sort((a, b) => b.priority - a.priority);

  const chosen = candidates[0]?.t || null;
  const peakHint = circadianProfile?.peakHours?.[0]?.label || null;

  return {
    recommendedMinutes,
    frictionLevel,
    reason,
    peakHourHint: peakHint,
    task: chosen
      ? {
          id: chosen.id,
          title: chosen.title,
          status: chosen.status,
          estimatedMinutes: chosen.estimated_minutes || null,
          verifiedSeconds: round(chosen.verified_seconds || 0, 1),
          requiredDomains: chosen.required_domains || [],
        }
      : null,
  };
}

/**
 * Full behavioral + cross-store polyglot ML analysis payload for GET /api/ml/analysis.
 */
export function analyzeBehavior(allEvents, dayStart, dayEnd, timezone, pgContext = {}) {
  const {
    segments = [],
    checkins = [],
    bannedDomains = [],
    openTasks = [],
    polyglotHealth = null,
  } = pgContext || {};

  const dayEvents = allEvents.filter((e) => {
    if (e.type === "interval") {
      const a = +new Date(e.start);
      const b = +new Date(e.end);
      return Number.isFinite(a) && Number.isFinite(b) && a < dayEnd && b > dayStart;
    }
    const ts = +new Date(e.at);
    return Number.isFinite(ts) && ts >= dayStart && ts < dayEnd;
  });

  const targetDayIso = DateTime.fromMillis(dayStart, { zone: timezone }).toISODate();
  const byDay = new Map();
  for (const e of allEvents) {
    const ts = eventTimestamp(e);
    if (!Number.isFinite(ts)) continue;
    const iso = DateTime.fromMillis(ts, { zone: timezone }).toISODate();
    if (!iso) continue;
    if (!byDay.has(iso)) byDay.set(iso, []);
    byDay.get(iso).push(e);
  }

  const endDt = DateTime.fromMillis(dayStart, { zone: timezone });
  const trend = [];
  for (let i = 6; i >= 0; i--) {
    const dIso = endDt.minus({ days: i }).toISODate();
    const list = byDay.get(dIso) || [];
    const f = computeFeatureVector(list);
    if (f.activeSeconds >= MIN_ACTIVE_SECONDS) {
      const s = scoreIndices(f);
      trend.push({
        date: dIso,
        activeSeconds: f.activeSeconds,
        tabSwitches: f.tabSwitches,
        hyperactivityScore: s.hyperactivity.score,
        inattentivenessScore: s.inattentiveness.score,
      });
    } else {
      trend.push({
        date: dIso,
        activeSeconds: f.activeSeconds,
        tabSwitches: f.tabSwitches,
        hyperactivityScore: null,
        inattentivenessScore: null,
      });
    }
  }

  const windows = build15MinWindows(allEvents);
  const clusters = kMeansCluster(windows, 3, 25);

  const dayFeatures = computeFeatureVector(dayEvents);
  const rollingFeatures = computeFeatureVector(allEvents);

  let scope = null;
  let targetEvents = dayEvents;
  let features = dayFeatures;

  if (dayFeatures.activeSeconds >= MIN_ACTIVE_SECONDS) {
    scope = "selected_day";
  } else if (rollingFeatures.activeSeconds >= MIN_ACTIVE_SECONDS) {
    scope = "rolling_14d";
    targetEvents = allEvents;
    features = rollingFeatures;
  }

  const circadianProfile = computeCircadianProfile(allEvents, segments, checkins, timezone);
  const moodCorrelations = computeMoodCorrelations(allEvents, checkins);

  const disclaimer =
    "Non-diagnostic ML pattern analysis computed from your local MongoDB browsing logs and PostgreSQL workflow records. It measures behavioral browsing rhythms (context-switching and fragmentation), not clinical ADHD.";

  const modelInfo = {
    algorithm:
      "Standardized Logistic Scoring + Deterministic K-Means (k=3) + Personal Baseline Z-Score + Polyglot Cross-Store Fusion",
    windowDays: 14,
    totalEventsAnalyzed: allEvents.length,
  };

  if (!scope) {
    return {
      status: "insufficient_data",
      scope: "selected_day",
      activeSeconds: dayFeatures.activeSeconds,
      minRequiredSeconds: MIN_ACTIVE_SECONDS,
      features: dayFeatures,
      indices: null,
      baseline: { available: false, daysCount: 0 },
      trend,
      clusters,
      topDistractingDomains: computeTopDistractingDomains(allEvents),
      focusPurity: computeFocusPurity(allEvents, segments, bannedDomains),
      circadianProfile,
      moodCorrelations,
      adaptiveRecommendation: buildAdaptiveRecommendation(openTasks, null, circadianProfile),
      polyglotHealth,
      modelInfo,
      disclaimer,
    };
  }

  const indices = scoreIndices(features);

  const baselineDaysAll = [...byDay.entries()]
    .map(([iso, list]) => ({ iso, features: computeFeatureVector(list) }))
    .filter((d) => d.features.activeSeconds >= MIN_ACTIVE_SECONDS)
    .map((d) => ({ iso: d.iso, scores: scoreIndices(d.features) }));

  const baselineDays =
    baselineDaysAll.filter((d) => d.iso !== targetDayIso).length >= 3
      ? baselineDaysAll.filter((d) => d.iso !== targetDayIso)
      : baselineDaysAll;

  let baseline = { available: false, daysCount: baselineDays.length };
  if (baselineDays.length >= 2) {
    const hypVals = baselineDays.map((d) => d.scores.hyperactivity.score);
    const inattVals = baselineDays.map((d) => d.scores.inattentiveness.score);
    const stats = (vals, current) => {
      const meanVal = vals.reduce((s, v) => s + v, 0) / vals.length;
      const stdVal = Math.sqrt(
        vals.reduce((s, v) => s + (v - meanVal) ** 2, 0) / vals.length,
      );
      const z = (current - meanVal) / Math.max(stdVal, 2.5);
      return {
        mean: round(meanVal, 1),
        std: round(stdVal, 1),
        z: round(z, 2),
        anomaly: Math.abs(z) >= 1.5,
      };
    };
    const hStat = stats(hypVals, indices.hyperactivity.score);
    const iStat = stats(inattVals, indices.inattentiveness.score);
    baseline = {
      available: true,
      daysCount: baselineDays.length,
      hyperactivityMean: hStat.mean,
      hyperactivityStd: hStat.std,
      zHyperactivity: hStat.z,
      inattentivenessMean: iStat.mean,
      inattentivenessStd: iStat.std,
      zInattentiveness: iStat.z,
      anomaly: hStat.anomaly || iStat.anomaly,
    };
  }

  return {
    status: "ok",
    scope,
    activeSeconds: features.activeSeconds,
    minRequiredSeconds: MIN_ACTIVE_SECONDS,
    features,
    indices,
    baseline,
    trend,
    clusters,
    topDistractingDomains: computeTopDistractingDomains(targetEvents),
    focusPurity: computeFocusPurity(targetEvents, segments, bannedDomains),
    circadianProfile,
    moodCorrelations,
    adaptiveRecommendation: buildAdaptiveRecommendation(openTasks, indices, circadianProfile),
    polyglotHealth,
    modelInfo,
    disclaimer,
  };
}
