// A timeline of strips: several time series, one under the other, on one time axis. Plain DOM and
// one canvas inside a container the host owns, so a framework (or none) can place it.
//
//   const tl = createTimeline(container, { ruler: secondsRuler() })
//   tl.setTracks([{ id, label, points: [{ t, v }], glide: 'step' | 'linear', min, max, int, color }])
//   tl.setPlayhead(t | null)                       // the host's clock; null hides it
//   tl.zoom(f) / setZoom(pps) / zoomFit() / zoomTo(t0, t1) / scrollTo(t)     // as waverly's WindowedView
//   tl.timeToX(t) / xToTime(x)
//   tl.destroy()
//
// The view keeps a virtual scroll position (t0, in the axis's units) and a zoom (px per unit) and
// draws only what is in the window. What the units are is the ruler's business: secondsRuler() for
// free time, beatsRuler({ beatsPerBar }) when the host's time is beats. A ruler is
// { ticks(t0, t1, pps) -> [{ t, label?, major? }], format(t) -> text }.
//
// The container may live in another window (a popup): the view uses that window's frames and pixel ratio.
//
// Looking: wheel scrolls, ctrl/cmd + wheel (or a pinch) zooms about the pointer, the pointer shows
// the time and each strip's value there.
//
// Editing (unless `editable: false`). The view works out the new tracks, shows them, and tells the
// host, which owns the data and its undo:  onEdit({ label, tracks, before })
//   drag in a strip        select a range of that strip
//   drag in the ruler      select a range of every strip
//   drag a strip's bar     slide that strip in time against the others (the bar along its top)
//   drag the take's ends   trim the start or the end of every strip (the lines at its two ends, in the ruler)
//   drag a point           move it: up and down is its value, sideways its time (no further than its neighbours)
//   drag inside a selection, up or down: raise or lower that stretch (each strip by the same share of its height)
//   Option/Alt + drag in a strip, or any drag there with the brush on (setTool('draw')): draw the
//                          curve; what was under the stroke is replaced, thinned to what can be seen
//   Delete / Backspace     take the selection out: across every strip the rest closes up (time is
//                          removed, the strips stay in step); in one strip the value holds across
//                          the hole (the others must not slip). Shift does the other of the two.
//   Escape                 no selection
// The same from code, for a host's buttons: getSelection(), deleteSelection({ ripple }),
// cropToSelection(), clearSelection(); onSelection(sel | null) says when it changes.
// After any edit the strips are moved together so the earliest point is at time 0.

import { cut, extent, offset, paint, rebase, shift, span, thin, trimAll, valueAt } from './series.js'

const RULER_H = 20
const MAX_PPS = 20000
const SLACK = 512   // the canvas is allocated in steps of this many CSS px
const COLORS = ['#6cf', '#fc6', '#9e6', '#f8a', '#c9f', '#6ec', '#fa6', '#9af']
const THEME = {
  bg: '#1c1c1c', strip: '#242424', stripAlt: '#202020', band: 'rgba(255,255,255,0.05)', line: '#3a3a3a',
  text: '#ddd', dim: '#888', ruler: '#2b2b2b', playhead: '#f33', hover: 'rgba(255,255,255,0.35)',
  font: '11px ui-monospace, Menlo, monospace',
}

const NICE = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]

function clock (t, decimals) {
  const neg = t < 0 ? '-' : ''; const a = Math.abs(t)
  if (a >= 60) { const m = Math.floor(a / 60); const s = a - m * 60; return `${neg}${m}:${s.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0')}` }
  return neg + a.toFixed(decimals)
}

/** Time in seconds: ticks on round numbers at least `gap` px apart, four minor ticks between. */
export function secondsRuler ({ gap = 80 } = {}) {
  return {
    ticks (t0, t1, pps) {
      const step = NICE.find(s => s * pps >= gap) || NICE[NICE.length - 1]
      const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0
      const out = []
      for (let i = Math.floor(t0 / step); i * step <= t1; i++) {
        out.push({ t: i * step, label: clock(i * step, decimals), major: true })
        for (let k = 1; k < 5; k++) out.push({ t: (i + k / 5) * step })
      }
      return out
    },
    format: t => clock(t, 2) + ' s',
  }
}

/**
 * Time in beats: bars numbered from 1, beats between them, finer divisions as the zoom allows.
 * `beat` is how long a beat is in the timeline's own time (1 when the timeline is in beats already).
 */
export function beatsRuler ({ beatsPerBar = 4, gap = 60, beat = 1 } = {}) {
  const inner = beatsIn({ beatsPerBar, gap })
  if (!(beat > 0) || beat === 1) return inner
  return {
    ticks: (t0, t1, pps) => inner.ticks(t0 / beat, t1 / beat, pps * beat).map(k => ({ ...k, t: k.t * beat })),
    format: t => inner.format(t / beat),
  }
}
function beatsIn ({ beatsPerBar, gap }) {
  return {
    ticks (t0, t1, pps) {
      let bars = 1
      while (bars * beatsPerBar * pps < gap) bars *= 2
      const barStep = bars * beatsPerBar
      const minor = bars > 1 ? barStep / 2 : pps >= gap * 2 ? 0.25 : 1
      const out = []
      for (let i = Math.floor(t0 / minor); i * minor <= t1; i++) {
        const t = i * minor
        const major = Math.abs(t / barStep - Math.round(t / barStep)) < 1e-9
        out.push(major ? { t, label: String(Math.round(t / beatsPerBar) + 1), major } : { t })
      }
      return out
    },
    format (t) { const bar = Math.floor(t / beatsPerBar); return `${bar + 1}.${(t - bar * beatsPerBar + 1).toFixed(2)}` },
  }
}

const show = (v, int) => (v === undefined ? '' : int ? String(Math.round(v)) : Number(v.toPrecision(4)).toString())

const BAR_H = 9      // the bar along the top of a strip's data: its handle
const GRAB = 6       // px either side of a take's end that takes hold of it
const NEAR = 6       // px from a point that takes hold of it

export function createTimeline (container, { ruler = secondsRuler(), stripHeight = 56, gutter = 120, theme = {}, onViewChange = null, editable = true, onEdit = null, onSelection = null, tool: tool0 = 'select' } = {}) {
  let tool = tool0 === 'draw' ? 'draw' : 'select'   // what a plain drag in a strip does
  const C = { ...THEME, ...theme }
  let tracks = []
  let dur = { t0: 0, t1: 1 }
  let pps = 100; let t0 = 0
  let playhead = null; let hover = null
  let raf = 0; let dead = false; let fitted = false
  let alloc = { w: 0, h: 0, dpr: 0 }; let lastW = 0   // the canvas as allocated (CSS px), and the width last drawn for
  let sel = null       // { t0, t1, ids: null (every strip) | [id] }
  let drag = null      // the gesture under way: { kind: 'select' | 'slide' | 'trimL' | 'trimR', ... }

  // the container's own window: it may be a popup of the page that runs this code
  const doc = container.ownerDocument
  const win = doc.defaultView || window
  const prevPosition = container.style.position; const prevOverflow = container.style.overflow
  if (!container.style.position) container.style.position = 'relative'
  container.style.overflow = 'hidden'   // the canvas is wider than what is shown
  const canvas = doc.createElement('canvas')
  Object.assign(canvas.style, { display: 'block', touchAction: 'none', userSelect: 'none' })
  container.appendChild(canvas)

  const width = () => container.clientWidth || 600
  const height = () => RULER_H + Math.max(1, tracks.length) * stripHeight
  const area = () => Math.max(50, width() - gutter)          // px of the time axis
  const timeToX = t => gutter + (t - t0) * pps
  const xToTime = x => t0 + (x - gutter) / pps
  const length = () => Math.max(1e-6, dur.t1 - Math.min(0, dur.t0))
  const fitPps = () => Math.min(MAX_PPS, (area() - 24) / length())

  function invalidate () {
    if (raf || dead) return
    raf = win.requestAnimationFrame(() => { raf = 0; render() })
  }
  function clampScroll () {
    const lo = Math.min(0, dur.t0) - 12 / pps
    const hi = Math.max(lo, dur.t1 + 12 / pps - area() / pps)
    t0 = Math.max(lo, Math.min(hi, t0))
  }
  function setZoom (next, anchorX = gutter + area() / 2) {
    const at = xToTime(anchorX)
    pps = Math.max(fitPps(), Math.min(MAX_PPS, next))
    t0 = at - (anchorX - gutter) / pps
    clampScroll(); invalidate()
    return pps
  }
  function zoomFit () {
    pps = fitPps(); t0 = Math.min(0, dur.t0) - 12 / pps
    fitted = true; invalidate()
  }

  // value -> y inside a strip: the track's own range when it gives one, else what the points span
  function rangeOf (tr) {
    const e = extent(tr.points)
    let lo = tr.min !== undefined ? Math.min(tr.min, e.count ? e.min : tr.min) : e.min
    let hi = tr.max !== undefined ? Math.max(tr.max, e.count ? e.max : tr.max) : e.max
    if (!(hi > lo)) { const pad = Math.abs(lo) * 0.1 || 0.5; lo -= pad; hi += pad }
    return { lo, hi }
  }

  // A strip's value scale: where a value sits in it and back. While a drag is changing values the
  // range it began with is kept, so the picture does not rescale under the hand.
  const PAD_B = 7
  function scaleOf (tr, i) {
    const top = RULER_H + i * stripHeight; const h = stripHeight
    const padT = editable ? BAR_H + 7 : PAD_B   // points stay clear of the bar
    const { lo, hi } = (drag && drag.ranges && drag.ranges[tr.id]) || rangeOf(tr)
    const span = h - padT - PAD_B
    return { top, h, lo, hi, span, y: v => top + h - PAD_B - (v - lo) / (hi - lo) * span, val: y => lo + (top + h - PAD_B - y) / span * (hi - lo) }
  }
  // the points as the gesture under way would leave them
  function previewOf (tr) {
    if (!drag) return tr.points
    if (drag.kind === 'slide' && drag.id === tr.id && drag.dt) return shift(tr.points, drag.dt)
    if (drag.kind === 'point' && drag.id === tr.id && drag.moved) return tr.points.map((p, k) => (k === drag.index ? { t: drag.t, v: drag.v } : p))
    if (drag.kind === 'offset' && drag.dv[tr.id]) return offset(tr.points, drag.t0, drag.t1, drag.dv[tr.id], tr.glide)
    if (drag.kind === 'draw' && drag.id === tr.id) return paint(tr.points, strokeOf(drag, tr), tr.glide)
    return tr.points
  }

  // A brush stroke is kept by pixel column (the last value drawn in each), so going back over a
  // stretch redraws it. As points: one a column, whole numbers for a whole-number strip, then
  // thinned by what a pixel of the strip's height is worth, so a stroke is not hundreds of points.
  function strokeOf (d, tr) {
    const cols = [...d.cols.keys()].sort((a, b) => a - b)
    let pts = cols.map(c => ({ t: Math.max(0, xToTime(c)), v: whole(tr, d.cols.get(c)) }))
    pts = pts.filter((p, k) => !k || p.t > pts[k - 1].t)
    const sc = d.ranges[tr.id]
    return pts.length > 2 ? thin(pts, (sc.hi - sc.lo) / Math.max(20, stripHeight - BAR_H - 14), tr.glide) : pts
  }
  function brush (d, x, y) {
    const tr = tracks[d.i]; const sc = scaleOf(tr, d.i)
    const v = Math.max(sc.lo, Math.min(sc.hi, sc.val(y)))
    const cx = Math.round(Math.max(gutter, x))
    if (d.last) {   // every column between this sample and the one before, on the line between them
      const [x0, v0] = d.last; const step = cx > x0 ? 1 : -1
      for (let c = x0 + step; c !== cx + step && cx !== x0; c += step) d.cols.set(c, v0 + (v - v0) * (c - x0) / (cx - x0))
    }
    d.cols.set(cx, v); d.last = [cx, v]
  }

  function drawStrip (ctx, tr, i, w) {
    const { top, h, lo, hi, y } = scaleOf(tr, i)
    const color = tr.color || COLORS[i % COLORS.length]
    ctx.fillStyle = i % 2 ? C.stripAlt : C.strip
    ctx.fillRect(0, top, w, h)
    const sliding = drag && drag.kind === 'slide' && drag.id === tr.id
    const pts = previewOf(tr)
    ctx.save()
    ctx.beginPath(); ctx.rect(gutter, top, w - gutter, h); ctx.clip()
    if (pts.length) {
      // where the track has data: the strip as an object on the timeline, with a bar to take it by
      const xa = timeToX(pts[0].t); const xb = timeToX(pts[pts.length - 1].t)
      ctx.fillStyle = C.band
      ctx.fillRect(xa, top + 2, Math.max(1, xb - xa), h - 4)
      if (editable) { ctx.globalAlpha = sliding ? 0.75 : 0.32; ctx.fillStyle = color; ctx.fillRect(xa, top + 2, Math.max(8, xb - xa), BAR_H); ctx.globalAlpha = 1 }
      const tA = xToTime(gutter); const tB = xToTime(w)
      let a = 0; while (a + 1 < pts.length && pts[a + 1].t < tA) a++
      let b = pts.length - 1; while (b > 0 && pts[b - 1].t > tB) b--
      const linear = tr.glide === 'linear'
      ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'
      ctx.beginPath()
      ctx.moveTo(timeToX(pts[a].t), y(pts[a].v))
      for (let k = a + 1; k <= b; k++) {
        const x = timeToX(pts[k].t)
        if (!linear) ctx.lineTo(x, y(pts[k - 1].v))
        ctx.lineTo(x, y(pts[k].v))
      }
      ctx.stroke()
      // the points themselves once there is room to tell them apart
      const shown = b - a + 1
      if (shown <= 2 || (timeToX(pts[b].t) - timeToX(pts[a].t)) / shown > 7) {
        ctx.fillStyle = color
        for (let k = a; k <= b; k++) { ctx.beginPath(); ctx.arc(timeToX(pts[k].t), y(pts[k].v), 2.5, 0, 6.2832); ctx.fill() }
      }
    }
    ctx.restore()
    // the gutter: name, range, and the value under the playhead (or the pointer)
    ctx.fillStyle = C.bg; ctx.fillRect(0, top, gutter - 1, h)
    ctx.fillStyle = color; ctx.fillRect(0, top + 3, 3, h - 6)
    ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = 'left'
    ctx.fillStyle = C.text
    ctx.fillText(clip(ctx, tr.label ?? tr.id ?? '', gutter - 14), 8, top + 5)
    ctx.fillStyle = C.dim
    ctx.fillText(clip(ctx, `${show(lo, tr.int)} .. ${show(hi, tr.int)}`, gutter - 14), 8, top + 19)
    const at = playhead ?? (hover ? hover.t : null)
    if (at !== null && pts.length) {
      const v = valueAt(pts, at, tr.glide)
      ctx.fillStyle = color
      ctx.fillText(clip(ctx, show(v, tr.int), gutter - 14), 8, top + 33)
      const x = timeToX(at)
      if (x >= gutter && x <= w) { ctx.beginPath(); ctx.arc(x, y(v), 3.5, 0, 6.2832); ctx.fill() }
    }
    ctx.fillStyle = C.line; ctx.fillRect(0, top + h - 1, w, 1)
  }

  function clip (ctx, text, max) {
    let s = String(text)
    if (ctx.measureText(s).width <= max) return s
    while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1)
    return s + '…'
  }

  function render () {
    if (dead) return
    const w = width(); const h = height()
    const dpr = win.devicePixelRatio || 1
    // The canvas is kept wider than the container (which clips it) and made again only when the
    // container outgrows it (a wider screen), the strips change in number or the pixel ratio changes. Making a canvas
    // again empties it, and on some screens that empty frame shows: a drag of the window's edge
    // flashed at every step when the canvas followed the width exactly.
    // As wide as the screen it is on from the start, so no drag of a window's edge ever makes it again.
    const screenW = (win.screen && win.screen.width) || 0
    if (alloc.w < w || alloc.h !== h || alloc.dpr !== dpr) {
      alloc = { w: Math.max(Math.ceil(w / SLACK) * SLACK, screenW), h, dpr }
      canvas.width = Math.round(alloc.w * dpr); canvas.height = Math.round(h * dpr)
      canvas.style.width = alloc.w + 'px'; canvas.style.height = h + 'px'
    }
    if (w !== lastW) {
      lastW = w
      if (fitted) { pps = fitPps(); t0 = Math.min(0, dur.t0) - 12 / pps } else { pps = Math.max(pps, fitPps()); clampScroll() }
    }
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, h)
    tracks.forEach((tr, i) => drawStrip(ctx, tr, i, w))
    if (!tracks.length) { ctx.fillStyle = C.dim; ctx.font = C.font; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText('nothing recorded here', gutter + 10, RULER_H + stripHeight / 2) }

    // ruler
    ctx.fillStyle = C.ruler; ctx.fillRect(0, 0, w, RULER_H)
    ctx.save(); ctx.beginPath(); ctx.rect(gutter, 0, w - gutter, h); ctx.clip()
    ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = 'left'
    for (const tick of ruler.ticks(xToTime(gutter), xToTime(w), pps)) {
      const x = Math.round(timeToX(tick.t))
      ctx.fillStyle = C.dim
      ctx.fillRect(x, 0, 1, tick.major ? 7 : 3)
      if (tick.major) { ctx.fillStyle = 'rgba(255,255,255,0.04)'; ctx.fillRect(x, RULER_H, 1, h - RULER_H) }
      if (tick.label) { ctx.fillStyle = C.dim; ctx.fillText(tick.label, x + 3, 6) }
    }
    // the take's own ends
    ctx.fillStyle = 'rgba(255,255,255,0.18)'
    for (const t of [dur.t0, dur.t1]) ctx.fillRect(Math.round(timeToX(t)), RULER_H, 1, h - RULER_H)
    // the selection, on the strips it covers
    const shown = drag && drag.kind === 'select' && drag.moved ? { t0: Math.min(drag.a, drag.b), t1: Math.max(drag.a, drag.b), ids: drag.ids } : sel
    if (shown) {
      const xa = timeToX(shown.t0); const xb = timeToX(shown.t1)
      tracks.forEach((tr, i) => {
        if (shown.ids && !shown.ids.includes(tr.id)) return
        ctx.fillStyle = 'rgba(100,170,255,0.22)'; ctx.fillRect(xa, RULER_H + i * stripHeight, xb - xa, stripHeight - 1)
      })
      ctx.fillStyle = 'rgba(100,170,255,0.5)'; ctx.fillRect(xa, 0, xb - xa, shown.ids ? 3 : RULER_H)
    }
    // a take's end being pulled in: what will go is dimmed
    if (drag && (drag.kind === 'trimL' || drag.kind === 'trimR')) {
      ctx.fillStyle = 'rgba(0,0,0,0.6)'
      if (drag.kind === 'trimL') ctx.fillRect(timeToX(dur.t0), RULER_H, timeToX(drag.t) - timeToX(dur.t0), h - RULER_H)
      else ctx.fillRect(timeToX(drag.t), RULER_H, timeToX(dur.t1) - timeToX(drag.t), h - RULER_H)
      ctx.fillStyle = '#fc6'; ctx.fillRect(Math.round(timeToX(drag.t)) - 1, 0, 2, h)
    }
    if (editable) { ctx.fillStyle = 'rgba(255,255,255,0.55)'; for (const t of [dur.t0, dur.t1]) ctx.fillRect(Math.round(timeToX(t)) - 1, 0, 3, RULER_H) }
    if (hover && !drag && playhead === null) { ctx.fillStyle = C.hover; ctx.fillRect(Math.round(timeToX(hover.t)), 0, 1, h) }
    if (playhead !== null) { ctx.fillStyle = C.playhead; ctx.fillRect(Math.round(timeToX(playhead)) - 0.5, 0, 2, h) }
    ctx.restore()
    // the time under the playhead or the pointer, in the corner over the gutter
    const at = playhead ?? (hover ? hover.t : null)
    ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = 'left'
    ctx.fillStyle = playhead !== null ? C.playhead : C.text
    ctx.fillText(at === null ? ruler.format(dur.t1 - dur.t0) : ruler.format(at), 8, 5)
    if (onViewChange) onViewChange({ pps, t0, playhead, width: w, height: h, dpr, canvasWidth: canvas.width, window: win })
  }

  // ---- pointer and wheel ----
  const xOf = e => e.clientX - canvas.getBoundingClientRect().left
  const onWheel = (e) => {
    e.preventDefault()
    fitted = false
    if (e.ctrlKey || e.metaKey) setZoom(pps * Math.exp(-e.deltaY * 0.01), Math.max(gutter, xOf(e)))
    else {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      t0 += delta / pps; clampScroll(); invalidate()
    }
  }
  const yOf = e => e.clientY - canvas.getBoundingClientRect().top
  // what is under a point: a take's end, a strip's bar, a strip, the ruler, or nothing (the gutter)
  function hit (x, y, alt = false) {
    const drawing = (tool === 'draw') !== alt   // the brush, or Option/Alt for the other of the two
    if (x < gutter) return null
    if (y < RULER_H) {
      if (Math.abs(x - timeToX(dur.t0)) <= GRAB) return { kind: 'trimL' }
      if (Math.abs(x - timeToX(dur.t1)) <= GRAB) return { kind: 'trimR' }
      return { kind: 'ruler' }
    }
    const i = Math.floor((y - RULER_H) / stripHeight)
    const tr = tracks[i]
    if (!tr) return null
    const top = RULER_H + i * stripHeight; const pts = tr.points
    if (pts.length && y >= top + 2 && y <= top + 2 + BAR_H + 2) {
      const xa = timeToX(pts[0].t); const xb = Math.max(xa + 8, timeToX(pts[pts.length - 1].t))
      if (x >= xa && x <= xb) return { kind: 'slide', id: tr.id }
    }
    if (drawing) return { kind: 'draw', id: tr.id, i }
    // a point, when one is close enough to be meant
    const sc = scaleOf(tr, i)
    let best = -1; let bestD = NEAR * NEAR
    for (let k = 0; k < pts.length; k++) {
      const dx = timeToX(pts[k].t) - x
      if (dx < -NEAR) continue
      if (dx > NEAR) break
      const dy = sc.y(pts[k].v) - y; const d = dx * dx + dy * dy
      if (d <= bestD) { best = k; bestD = d }
    }
    if (best >= 0) return { kind: 'point', id: tr.id, index: best, i }
    if (sel && (!sel.ids || sel.ids.includes(tr.id)) && x >= timeToX(sel.t0) && x <= timeToX(sel.t1)) return { kind: 'offset', id: tr.id }
    return { kind: 'strip', id: tr.id }
  }
  const CURSOR = { trimL: 'ew-resize', trimR: 'ew-resize', slide: 'grab', ruler: 'crosshair', strip: 'crosshair', point: 'move', offset: 'ns-resize', draw: 'cell' }
  const whole = (tr, v) => (tr.int ? Math.round(v) : v)
  const inTake = t => Math.max(Math.min(0, dur.t0), Math.min(dur.t1, t))
  const stamp = t => ruler.format(t)
  function setSel (next) { sel = next; if (onSelection) onSelection(sel ? { ...sel } : null); invalidate() }
  // an edit: shown at once, then the host is told (it owns the data and the undo)
  function commit (label, next, { keepSel = false } = {}) {
    const before = tracks
    const based = rebase(next); const moved = based.tracks
    if (!keepSel) { sel = null; if (onSelection) onSelection(null) } else if (sel && based.dt) sel = { ...sel, t0: sel.t0 + based.dt, t1: sel.t1 + based.dt }
    api.setTracks(moved, { fit: false })
    if (onEdit) onEdit({ label, tracks: moved.map(tr => ({ ...tr })), before })
  }
  const onDown = (e) => {
    if (!editable || e.button !== 0) return
    const x = xOf(e); const h = hit(x, yOf(e), e.altKey)
    if (!h) return
    try { canvas.setPointerCapture(e.pointerId) } catch (err) { /* */ }
    canvas.focus({ preventScroll: true })
    if (h.kind === 'trimL' || h.kind === 'trimR') drag = { kind: h.kind, t: h.kind === 'trimL' ? dur.t0 : dur.t1 }
    else if (h.kind === 'slide') { drag = { kind: 'slide', id: h.id, x0: x, dt: 0 }; canvas.style.cursor = 'grabbing' }
    else if (h.kind === 'draw') {
      const tr = tracks[h.i]
      drag = { kind: 'draw', id: h.id, i: h.i, cols: new Map(), last: null, ranges: { [tr.id]: rangeOf(tr) } }
      brush(drag, x, yOf(e))
    } else if (h.kind === 'point') {
      const tr = tracks.find(k => k.id === h.id); const p = tr.points[h.index]
      drag = { kind: 'point', id: h.id, index: h.index, i: h.i, x0: x, y0: yOf(e), t: p.t, v: p.v, moved: false, ranges: { [tr.id]: rangeOf(tr) } }
    } else if (h.kind === 'offset') {
      const ranges = {}; for (const tr of tracks) if (!sel.ids || sel.ids.includes(tr.id)) ranges[tr.id] = rangeOf(tr)
      drag = { kind: 'offset', y0: yOf(e), t0: sel.t0, t1: sel.t1, dv: {}, ranges }
    }
    else drag = { kind: 'select', ids: h.kind === 'strip' ? [h.id] : null, x0: x, a: inTake(xToTime(x)), b: inTake(xToTime(x)), moved: false }
    e.preventDefault(); invalidate()
  }
  const onMove = (e) => {
    const x = xOf(e)
    if (drag) {
      if (drag.kind === 'select') { drag.b = inTake(xToTime(x)); if (Math.abs(x - drag.x0) > 3) drag.moved = true }
      else if (drag.kind === 'slide') drag.dt = (x - drag.x0) / pps
      else if (drag.kind === 'draw') brush(drag, x, yOf(e))
      else if (drag.kind === 'point') {
        const y = yOf(e)
        if (Math.abs(x - drag.x0) > 2 || Math.abs(y - drag.y0) > 2) drag.moved = true
        const tr = tracks.find(k => k.id === drag.id); const pts = tr.points; const k = drag.index
        const lo = k > 0 ? pts[k - 1].t : -Infinity; const hi = k < pts.length - 1 ? pts[k + 1].t : Infinity
        drag.t = Math.max(lo, Math.min(hi, xToTime(x)))
        drag.v = whole(tr, scaleOf(tr, drag.i).val(y))
      } else if (drag.kind === 'offset') {
        const y = yOf(e)
        tracks.forEach((tr, i) => { if (drag.ranges[tr.id]) { const sc = scaleOf(tr, i); drag.dv[tr.id] = whole(tr, (drag.y0 - y) / sc.span * (sc.hi - sc.lo)) } })
      }
      else if (drag.kind === 'trimL') drag.t = Math.max(dur.t0, Math.min(dur.t1 - 4 / pps, xToTime(x)))
      else drag.t = Math.min(dur.t1, Math.max(dur.t0 + 4 / pps, xToTime(x)))
      hover = { t: drag.kind === 'select' ? drag.b : drag.kind === 'offset' ? Math.max(drag.t0, Math.min(drag.t1 - 1e-9, xToTime(x))) : (drag.t ?? xToTime(x)) }
      invalidate(); return
    }
    hover = x >= gutter ? { t: xToTime(x) } : null
    if (editable) { const h = hit(x, yOf(e), e.altKey); canvas.style.cursor = h ? CURSOR[h.kind] : '' }
    invalidate()
  }
  const onUp = (e) => {
    if (!drag) return
    const d = drag; drag = null
    try { canvas.releasePointerCapture(e.pointerId) } catch (err) { /* */ }
    canvas.style.cursor = ''
    if (d.kind === 'select') setSel(d.moved && d.a !== d.b ? { t0: Math.min(d.a, d.b), t1: Math.max(d.a, d.b), ids: d.ids } : null)
    else if (d.kind === 'slide') {
      const tr = tracks.find(k => k.id === d.id)
      if (tr && Math.abs(d.dt) * pps >= 1) commit(`slide ${tr.label ?? tr.id} ${d.dt > 0 ? 'later' : 'earlier'} by ${stamp(Math.abs(d.dt))}`, tracks.map(k => (k.id === d.id ? { ...k, points: shift(k.points, d.dt) } : k)))
    } else if (d.kind === 'draw') {
      const tr = tracks[d.i]; drag = d; const stroke = tr ? strokeOf(d, tr) : []; drag = null   // strokeOf reads the scale kept in the drag
      if (stroke.length > 1) commit(`draw ${tr.label ?? tr.id} from ${stamp(stroke[0].t)} to ${stamp(stroke[stroke.length - 1].t)} (${stroke.length} points)`, tracks.map(k => (k.id === d.id ? { ...k, points: paint(k.points, stroke, k.glide) } : k)), { keepSel: true })
    } else if (d.kind === 'point') {
      const tr = tracks.find(k => k.id === d.id)
      if (tr && d.moved) commit(`move a point of ${tr.label ?? tr.id} to ${show(d.v, tr.int)} at ${stamp(d.t)}`, tracks.map(k => (k.id === d.id ? { ...k, points: k.points.map((p, j) => (j === d.index ? { t: d.t, v: d.v } : p)) } : k)), { keepSel: true })
    } else if (d.kind === 'offset') {
      const ids = Object.keys(d.dv).filter(id => d.dv[id])
      if (ids.length) {
        const names = tracks.filter(k => d.dv[k.id]).map(k => `${k.label ?? k.id} by ${d.dv[k.id] > 0 ? '+' : ''}${show(d.dv[k.id], k.int)}`)
        commit(`${stamp(d.t0)} to ${stamp(d.t1)}: ${names.join(', ')}`, tracks.map(k => (d.dv[k.id] ? { ...k, points: offset(k.points, d.t0, d.t1, d.dv[k.id], k.glide) } : k)), { keepSel: true })
      }
    } else if (d.kind === 'trimL' && d.t > dur.t0) commit(`trim ${stamp(d.t - dur.t0)} off the start`, trimAll(tracks, d.t, dur.t1))
    else if (d.kind === 'trimR' && d.t < dur.t1) commit(`trim ${stamp(dur.t1 - d.t)} off the end`, trimAll(tracks, dur.t0, d.t))
    invalidate()
  }
  const onLeave = () => { if (!drag) { hover = null; invalidate() } }
  const onKey = (e) => {
    if (!editable) return
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); e.stopPropagation(); api.deleteSelection({ ripple: e.shiftKey ? !!sel.ids : !sel.ids }) }
    else if (e.key === 'Escape' && sel) { e.preventDefault(); e.stopPropagation(); setSel(null) }
  }
  canvas.tabIndex = 0; canvas.style.outline = 'none'
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onUp)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('keydown', onKey)
  // A resize is drawn at once, inside the observer's callback (which runs before that frame is
  // painted), not a frame later: a frame late shows the old picture stretched to the new width at
  // every step of a drag. The window's own resize event is a second way in, for a window whose
  // observer is slow to report.
  const onResize = () => { if (raf) { try { win.cancelAnimationFrame(raf) } catch (e) { /* */ } raf = 0 } render() }
  const ro = win.ResizeObserver ? new win.ResizeObserver(onResize) : null
  if (ro) ro.observe(container)
  win.addEventListener('resize', onResize)
  // moved to a screen with another pixel ratio: nothing resized, but the canvas has to be made again
  let dprQuery = null
  const onDpr = () => { watchDpr(); render() }
  function watchDpr () {
    if (dprQuery) dprQuery.removeEventListener('change', onDpr)
    dprQuery = win.matchMedia ? win.matchMedia(`(resolution: ${win.devicePixelRatio || 1}dppx)`) : null
    if (dprQuery) dprQuery.addEventListener('change', onDpr, { once: true })
  }
  watchDpr()

  const api = {
    canvas,
    /** The window the view is in: run a playhead on its frames (`tl.window.requestAnimationFrame`), not the opener's. */
    window: win,
    /** The strips, top to bottom. `fit: false` keeps the zoom and scroll where they are (an edit, not another take). */
    setTracks (list, { fit = true } = {}) {
      tracks = (list || []).map(tr => ({ ...tr, points: tr.points || [] }))
      const s = span(tracks)
      dur = s.t1 > s.t0 ? s : { t0: s.t0, t1: s.t0 + 1 }
      if (sel && sel.ids) { const ids = sel.ids.filter(id => tracks.some(tr => tr.id === id)); if (!ids.length) { sel = null; if (onSelection) onSelection(null) } else sel = { ...sel, ids } }
      if (fit || fitted) zoomFit(); else { clampScroll(); invalidate() }
    },
    /** What a plain drag in a strip does: 'select' (a range; points and selections can be dragged) or 'draw' (the brush). Option/Alt gives the other. */
    setTool (t) { tool = t === 'draw' ? 'draw' : 'select'; invalidate() },
    get tool () { return tool },
    /** The selection: { t0, t1, ids: null (every strip) | [id] } or null. */
    getSelection: () => (sel ? { ...sel } : null),
    clearSelection: () => setSel(null),
    /**
     * Take the selection out. ripple: the rest closes up (the default across every strip);
     * not: the value holds across the hole (the default in one strip, so it stays in step with the others).
     */
    deleteSelection ({ ripple } = {}) {
      if (!sel || !editable) return false
      const all = !sel.ids; const rip = ripple === undefined ? all : !!ripple
      const { t0: a, t1: b } = sel
      const next = tracks.map(tr => (all || sel.ids.includes(tr.id) ? { ...tr, points: cut(tr.points, a, b, { ripple: rip, glide: tr.glide }) } : tr))
      const what = all ? 'every strip' : sel.ids.map(id => { const tr = tracks.find(k => k.id === id); return tr ? tr.label ?? tr.id : id }).join(', ')
      commit(`${rip ? 'cut out' : 'flatten'} ${stamp(a)} to ${stamp(b)} of ${what}`, next)
      return true
    },
    /** Keep only the selected stretch of time, in every strip. */
    cropToSelection () {
      if (!sel || !editable) return false
      commit(`crop to ${stamp(sel.t0)} .. ${stamp(sel.t1)}`, trimAll(tracks, sel.t0, sel.t1))
      return true
    },
    setRuler (r) { ruler = r; invalidate() },
    setPlayhead (t) { const next = typeof t === 'number' && isFinite(t) ? t : null; if (next !== playhead) { playhead = next; invalidate() } },
    setZoom,
    zoom: (f, anchorX) => { fitted = false; return setZoom(pps * f, anchorX) },
    zoomFit,
    zoomTo (a, b) { if (!(b > a)) return; fitted = false; pps = Math.max(fitPps(), Math.min(MAX_PPS, area() / (b - a) * 0.95)); t0 = a - (area() / pps - (b - a)) / 2; clampScroll(); invalidate() },
    scrollTo (t) { fitted = false; t0 = t; clampScroll(); invalidate() },
    timeToX, xToTime,
    get view () { return { pps, t0, playhead, t1: dur.t1 } },
    render,
    destroy () {
      dead = true
      try { if (raf) win.cancelAnimationFrame(raf) } catch (e) { /* its window has gone */ }
      if (ro) ro.disconnect()
      try { win.removeEventListener('resize', onResize); if (dprQuery) dprQuery.removeEventListener('change', onDpr) } catch (e) { /* its window has gone */ }
      for (const [ev, fn] of [['wheel', onWheel], ['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onUp], ['pointerleave', onLeave], ['keydown', onKey]]) canvas.removeEventListener(ev, fn)
      canvas.remove()
      container.style.position = prevPosition; container.style.overflow = prevOverflow
    },
  }
  return api
}
