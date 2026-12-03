/** Domain matching is on label boundaries: evil-example.com never matches example.com. */
export function matchesDomain(domain, required) {
  return !!domain && required.some(d => domain === d || domain.endsWith('.' + d));
}

export function mergeRanges(ranges) {
  const merged = [];
  for (const [a, b] of ranges.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).sort((x, y) => x[0] - y[0])) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/** Only foreground active observations intersecting an unpaused work segment count. */
export function verifiedProgress(previous, observations, segments, domains, now = Date.now()) {
  const ranges = previous.map(r => [...r]);
  for (const e of observations) {
    if (e.type !== 'interval' || e.state !== 'active' || !matchesDomain(e.domain, domains)) continue;
    for (const s of segments) {
      const a = Math.max(+new Date(e.start), +new Date(s.started_at));
      const b = Math.min(+new Date(e.end), s.ended_at ? +new Date(s.ended_at) : now, now);
      if (b > a) ranges.push([a, b]);
    }
  }
  const merged = mergeRanges(ranges);
  return { ranges: merged, seconds: merged.reduce((sum, [a, b]) => sum + b - a, 0) / 1000 };
}

export async function creditObservations(c, userId, observations, now = Date.now()) {
  const active = observations.filter(e => e.type === 'interval' && e.state === 'active');
  if (!active.length) return;
  const start = new Date(Math.min(...active.map(e => +new Date(e.start))));
  const end = new Date(Math.max(...active.map(e => +new Date(e.end))));
  const { rows: sessions } = await c.query(
    `SELECT * FROM focus_sessions WHERE user_id=$1 AND cardinality(required_domains)>0
     AND started_at<$3 AND (ended_at IS NULL OR ended_at>$2) FOR UPDATE`, [userId, start, end]);
  for (const session of sessions) {
    const { rows: segments } = await c.query(
      'SELECT started_at,ended_at FROM work_segments WHERE user_id=$1 AND session_id=$2', [userId, session.id]);
    const progress = verifiedProgress(session.verified_ranges, active, segments, session.required_domains, now);
    await c.query('UPDATE focus_sessions SET verified_ranges=$2,verified_seconds=$3 WHERE id=$1',
      [session.id, JSON.stringify(progress.ranges), progress.seconds]);
  }
}
