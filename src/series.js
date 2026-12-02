// Time series as data, and the edits a timeline makes to them. Pure: no DOM, no clock, nothing of
// any host's (written plainly so it can be ported; the view is timeline.js).
//
// A series here is points in absolute time on its take's clock: [{ t, v }, ...], sorted by t.
// Hosts store what suits them; hyg and hyv's play library use flat gap, value pairs
// ([gap, value, gap, value, ...], the first gap a lead-in), so fromPairs / toPairs sit at the edges.
//
// How the value runs between two points is the host's playback, named by `glide`:
//   'step'   the value holds until the next point (how hyv plays a series as captured)
//   'linear' a straight line between points (series.smooth())
// Every edit takes it, so what an edit keeps at a cut edge is what playback would have shown there.
//
// Edits return new arrays and never change what they were given: an undo stack can keep the old ones.

const byTime = (a, b) => a.t - b.t

/** Flat gap, value pairs -> points. A value '+0.1' / '-0.1' is a step from the one before. A bad pair is left out. */
export function fromPairs (flat) {
  const pts = []
  let t = 0; let v = 0
  const n = flat ? flat.length - (flat.length % 2) : 0
  for (let i = 0; i < n; i += 2) {
    const gap = Number(flat[i]); const raw = flat[i + 1]
    const num = Number(raw)
    if (!(gap >= 0) || Number.isNaN(num) || raw === null || raw === '') continue
    const delta = typeof raw === 'string' && /^\s*[+-]/.test(raw)
    t += gap
    v = delta && pts.length ? v + num : num
    pts.push({ t, v })
  }
  return pts
}

/** Points -> flat gap, value pairs. A first point before time 0 starts at 0 (use rebase first to keep the shape). */
export function toPairs (pts) {
  const flat = []
  let at = 0
  for (const p of pts) { const t = Math.max(at, p.t); flat.push(t - at, p.v); at = t }
  return flat
}

/** { t0, t1, min, max, count }: where the points run and what they span. Empty: all zero. */
export function extent (pts) {
  if (!pts.length) return { t0: 0, t1: 0, min: 0, max: 0, count: 0 }
  let min = Infinity; let max = -Infinity
  for (const p of pts) { if (p.v < min) min = p.v; if (p.v > max) max = p.v }
  return { t0: pts[0].t, t1: pts[pts.length - 1].t, min, max, count: pts.length }
}

// index of the last point at or before t, or -1
function indexAt (pts, t) {
  let a = 0; let b = pts.length - 1; let found = -1
  while (a <= b) { const m = (a + b) >> 1; if (pts[m].t <= t) { found = m; a = m + 1 } else b = m - 1 }
  return found
}

/** The value playback shows at time t. Before the first point: the first value; after the last: the last. */
export function valueAt (pts, t, glide = 'step') {
  if (!pts.length) return undefined
  const i = indexAt(pts, t)
  if (i < 0) return pts[0].v
  if (i === pts.length - 1 || glide !== 'linear') return pts[i].v
  const a = pts[i]; const b = pts[i + 1]
  return b.t === a.t ? b.v : a.v + (b.v - a.v) * (t - a.t) / (b.t - a.t)
}

/** Every point moved by dt (a strip dragged sideways). */
export function shift (pts, dt) {
  return pts.map(p => ({ t: p.t + dt, v: p.v }))
}

/**
 * Keep t0..t1 and drop the rest; times stay where they were. An edge that falls inside the data
 * gets a point at the value playback had there, so the kept part starts and ends as it sounded.
 * An edge outside the data adds nothing: a track that starts late keeps its lead-in.
 */
export function trim (pts, t0, t1, glide = 'step') {
  if (!pts.length || !(t1 >= t0)) return []
  const first = pts[0].t; const last = pts[pts.length - 1].t
  const out = []
  if (t0 > first && t0 <= last) out.push({ t: t0, v: valueAt(pts, t0, glide) })
  for (const p of pts) if (p.t >= t0 && p.t <= t1 && !(out.length && p.t === t0)) out.push({ t: p.t, v: p.v })
  if (t1 > t0 && t1 < last && t1 >= first && !(out.length && out[out.length - 1].t === t1)) out.push({ t: t1, v: valueAt(pts, t1, glide) })
  return out
}

/**
 * Take t0..t1 out. Left open (the default), what came before holds or glides across the hole and
 * what comes after is where it was. With `ripple` the rest moves up to close the hole, and the
 * join is a jump from the value before to the value after.
 */
export function cut (pts, t0, t1, { ripple = false, glide = 'step' } = {}) {
  if (!pts.length || !(t1 > t0)) return pts.slice()
  const last = pts[pts.length - 1].t
  const out = pts.filter(p => p.t < t0).map(p => ({ t: p.t, v: p.v }))
  const after = pts.filter(p => p.t > t1)
  const dt = ripple ? t0 - t1 : 0
  // left open with the start of the data inside the hole: the value it started on still holds across it
  if (!ripple && !out.length && pts[0].t <= t1) out.push({ t: Math.min(t0, pts[0].t), v: pts[0].v })
  // the far edge keeps the value it had, when anything was playing there
  if (t1 <= last && pts[0].t <= t1) out.push({ t: t1 + dt, v: valueAt(pts, t1, glide) })
  for (const p of after) out.push({ t: p.t + dt, v: p.v })
  return out
}

/**
 * Replace t0..t1 with a run from the value at t0 to the value at t1: what is in between goes.
 * For step playback the run is points every `every` seconds (a curve made of steps); for linear
 * playback the two ends are enough unless an `ease` (0..1 -> 0..1) bends it.
 */
export function fill (pts, t0, t1, { glide = 'step', every = 1 / 30, ease = null } = {}) {
  if (!pts.length || !(t1 > t0)) return pts.slice()
  const a = valueAt(pts, t0, glide); const b = valueAt(pts, t1, glide)
  const out = pts.filter(p => p.t < t0).map(p => ({ t: p.t, v: p.v }))
  out.push({ t: t0, v: a })
  if (glide !== 'linear' || ease) {
    const n = Math.max(1, Math.round((t1 - t0) / every))
    for (let i = 1; i < n; i++) { const x = i / n; out.push({ t: t0 + (t1 - t0) * x, v: a + (b - a) * (ease ? ease(x) : x) }) }
  }
  out.push({ t: t1, v: b })
  for (const p of pts) if (p.t > t1) out.push({ t: p.t, v: p.v })
  return out
}

/**
 * Fewer points, within `tolerance` (in the value's own units) of the same picture. Linear: points
 * a straight line already passes close to go (Ramer-Douglas-Peucker on the value). Step: a point
 * that moves the value less than the tolerance from the last one kept goes. The ends always stay.
 */
export function thin (pts, tolerance, glide = 'step') {
  if (pts.length < 3 || !(tolerance > 0)) return pts.slice()
  if (glide !== 'linear') {
    const out = [pts[0]]
    for (let i = 1; i < pts.length - 1; i++) if (Math.abs(pts[i].v - out[out.length - 1].v) >= tolerance) out.push(pts[i])
    out.push(pts[pts.length - 1])
    return out.map(p => ({ t: p.t, v: p.v }))
  }
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [i, j] = stack.pop()
    const a = pts[i]; const b = pts[j]
    let worst = 0; let at = -1
    for (let k = i + 1; k < j; k++) {
      const on = b.t === a.t ? a.v : a.v + (b.v - a.v) * (pts[k].t - a.t) / (b.t - a.t)
      const d = Math.abs(pts[k].v - on)
      if (d > worst) { worst = d; at = k }
    }
    if (at >= 0 && worst > tolerance) { keep[at] = 1; stack.push([i, at], [at, j]) }
  }
  return pts.filter((_, i) => keep[i]).map(p => ({ t: p.t, v: p.v }))
}

/**
 * Every value in t0..t1 moved by dv, the rest left as it was: a stretch raised or lowered. The
 * edges get what they need to keep the outside unchanged: for step playback a point where the
 * stretch begins (at the new value) and one where it ends (back at the old); for linear playback
 * two points at each edge, a jump.
 */
export function offset (pts, t0, t1, dv, glide = 'step') {
  if (!pts.length || !(t1 > t0) || !dv) return pts.map(p => ({ t: p.t, v: p.v }))
  const linear = glide === 'linear'
  const first = pts[0].t; const last = pts[pts.length - 1].t
  const inside = p => p.t >= t0 && (linear ? p.t <= t1 : p.t < t1)
  const out = []
  for (const p of pts) if (p.t < t0) out.push({ t: p.t, v: p.v })
  if (t0 > first && t0 <= last && !pts.some(p => p.t === t0)) {
    const v = valueAt(pts, t0, glide)
    if (linear) out.push({ t: t0, v })
    out.push({ t: t0, v: v + dv })
  }
  for (const p of pts) if (inside(p)) out.push({ t: p.t, v: p.v + dv })
  if (t1 >= first && t1 < last && !pts.some(p => p.t === t1)) {
    const v = valueAt(pts, t1, glide)
    if (linear) out.push({ t: t1, v: v + dv })
    out.push({ t: t1, v })
  }
  for (const p of pts) if (p.t >= t0 && !inside(p)) out.push({ t: p.t, v: p.v })
  return out
}

/**
 * A drawn curve laid into a series: `drawn` (points in time order) takes the place of whatever
 * was between its first and last time, and the rest is left as it was. Where the drawing stops
 * short of the end of the data the old value comes back there (for step playback a point at the
 * old value; for linear the drawn line simply joins the next old point).
 */
export function paint (pts, drawn, glide = 'step') {
  if (!drawn.length) return pts.map(p => ({ t: p.t, v: p.v }))
  const a = drawn[0].t; const b = drawn[drawn.length - 1].t
  const out = []
  for (const p of pts) if (p.t < a) out.push({ t: p.t, v: p.v })
  for (const p of drawn) out.push({ t: p.t, v: p.v })
  if (glide !== 'linear' && pts.length && b > a && b < pts[pts.length - 1].t && !pts.some(p => p.t === b)) {
    out.pop(); out.push({ t: b, v: valueAt(pts, b, glide) })   // the drawing's last point is where it lets go
  }
  for (const p of pts) if (p.t > b) out.push({ t: p.t, v: p.v })
  return out
}

/** Points put back in time order (after a drag has carried one past its neighbour). Same-time points keep their order. */
export function sorted (pts) {
  return pts.map((p, i) => ({ p, i })).sort((a, b) => byTime(a.p, b.p) || a.i - b.i).map(x => ({ t: x.p.t, v: x.p.v }))
}

// ---- several tracks on one clock: { id, label, points, glide?, min?, max?, int? } ----

/** Where a set of tracks runs: { t0, t1 } over all of them. */
export function span (tracks) {
  let t0 = Infinity; let t1 = -Infinity
  for (const tr of tracks) if (tr.points.length) { const e = extent(tr.points); if (e.t0 < t0) t0 = e.t0; if (e.t1 > t1) t1 = e.t1 }
  return t0 === Infinity ? { t0: 0, t1: 0 } : { t0, t1 }
}

/** The tracks moved together so the earliest point is at time 0: { tracks, dt } (dt is what was added). */
export function rebase (tracks) {
  const dt = -span(tracks).t0
  return { tracks: dt ? tracks.map(tr => ({ ...tr, points: shift(tr.points, dt) })) : tracks, dt }
}

/** Every track trimmed to t0..t1 (the take's ends pulled in). */
export function trimAll (tracks, t0, t1) {
  return tracks.map(tr => ({ ...tr, points: trim(tr.points, t0, t1, tr.glide) }))
}
