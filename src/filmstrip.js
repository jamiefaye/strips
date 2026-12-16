// A film strip: scenes in a row, each a frame with its picture, its number, how long it stays and
// the cues that happen in it. One canvas in a container the host owns, as the timeline is.
//
//   const fs = createFilmstrip(container, { mode: 'time', picture, onEdit, onPick, onOpen })
//   fs.setScenes([{ dur, sketch, mark, key, cues: [{ n, at }] }])     // see scenes.js
//   fs.setMode('time' | 'scene')      // a frame as wide as its seconds, or every frame the same
//   fs.setPlayhead({ index, at } | null)                              // the host's player
//   fs.zoom(f) / zoomFit() / reveal(index)
//   fs.destroy()
//
// Two ways to look at the same row. 'time': the axis is seconds and a frame is as wide as the
// scene is long, so the pacing shows. 'scene': every frame has the same width, so a two second
// scene is as easy to find and to take hold of as a two minute one; the ruler then says when each
// scene comes up.
//
// A third mode, 'grid', is the matrix: every scene a small cell (`gridCell` px wide, zoom makes
// them bigger or smaller), row after row, as many rows as fit in `gridMaxHeight` (px, or a
// function) with the wheel for the rest. Select, move, copy, paste, delete and open work as in a
// row; cues, a scene's length and how it arrives are for the rows. Up and down go by a row.
// What a frame shows is `show`: 'text', 'picture', 'both' (lines over the picture) or 'stack'
// (picture above, lines under); setShow(what), setFrameHeight(px).
// The host gives the pictures: picture(scene, index) returns something a canvas can draw (an
// image, a canvas, a bitmap) or nothing, and calls fs.invalidate() when one arrives. A frame
// with no picture shows the scene's first lines on a colour of its own; `text(scene)` is the
// host's own choice of lines, shown as given; without it, the sketch's first lines of code.
//
// Looking: wheel scrolls, ctrl/cmd + wheel (or a pinch) zooms about the pointer.
//
// Editing (unless `editable: false`, or after setEditable(false): looking, selecting and copying still work). The view works out the new row, shows it, and tells the
// host, which owns the data and its undo:  onEdit({ label, scenes, before })
//   click a frame          select it (Shift + click: from the last one clicked to this one) and
//                          tell the host: onPick(index, event)
//   double-click a frame   onOpen(index, event)
//   drag a frame           move it, or the whole selection when the frame is in it, to the line shown
//   drag a frame's right edge ('time' only): how long the scene stays
//   drag a cue             when in its scene it happens; click selects it
//   Delete / Backspace     take out the selected cue or scenes
//   Left / Right           the selection to the scene before or after (Shift keeps the other end)
//   Enter                  onOpen for the selected scene (onPick when the host gives no onOpen)
//   Cmd/Ctrl + A           select every scene
//   Cmd/Ctrl + D           the selected scenes again, after themselves
//   M / K                  turn the selected scenes' mark, or their key, over
//   cut, copy, paste       as text, when the host gives toText(scenes) and fromText(text): the
//                          clipboard holds the host's own file form, so it pastes anywhere
//   Escape                 no selection
// How a scene arrives (a transition, say) is the host's: join(scene, index) returns nothing (no
// box) or { label, on } and the frame shows a small box at its top left, `label >`, filled when
// `on`. A click on it selects the scene (unless it is in the selection already) and tells the
// host, which shows its own list: onJoin(index, { rect, event }), rect being the box in the
// window. The host makes the change with change(label, fn): fn(scene, index) gives each selected
// scene as it should be, one edit however many.
// A scene's numbers are seconds unless the host says otherwise: unit(thing), asked of a scene or
// a cue, returns nothing (seconds) or { per, step, mark }: how many seconds one of its units is
// now (a beat at the tempo), the step a drag moves it by, and what to write after the number.
// The strip draws and drags by it and leaves the numbers in the host's own count; retime() when
// the answer has changed. setDuration and a playhead's `at` are seconds.
// The same from code, for a host's buttons: getSelection(), select(from, to), deleteSelection(),
// duplicateSelection(), splitAt(index, at), toggleMark(), toggleKey(), copyText(), pasteText(text).

import { createSurface, clipText } from './surface.js'
import { duplicate, insert, move, moveCue, patch, remove, removeCue, setDur, split, starts, toggle } from './scenes.js'

const RULER_H = 20
const HEAD_H = 15     // a frame's own line: number, time, mark
const CUE_H = 16      // the lane along a frame's foot where its cues stand
const GRAB = 5        // px from a frame's right edge that takes hold of it
const NEAR = 6        // px from a cue that takes hold of it
const JOIN_H = 13     // the box that says how a scene arrives
const NICE = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]
const THEME = {
  bg: '#1c1c1c', ruler: '#2b2b2b', text: '#ddd', dim: '#888', line: '#111', playhead: '#f33',
  select: '#6cf', mark: '#fc6', cue: '#9e6', now: '#fff', join: '#f9c',
  font: '11px ui-monospace, Menlo, monospace', code: '10px ui-monospace, Menlo, monospace',
}

function clock (t, decimals = 0) {
  const a = Math.max(0, t)
  if (a >= 60) { const m = Math.floor(a / 60); const s = a - m * 60; return `${m}:${s.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0')}` }
  return a.toFixed(decimals)
}
const secs = t => (t >= 60 ? clock(t, 1) : `${Number(t.toFixed(t < 10 ? 2 : 1))} s`)

// a colour of a scene's own, from its text: the same sketch is the same colour wherever it stands
function hueOf (text) {
  let h = 0
  const s = String(text || '')
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h % 360
}

// what to show of a sketch with no picture: its first lines that are not comments or blank
function linesOf (text, n) {
  const out = []
  for (const ln of String(text || '').split('\n')) {
    const t = ln.trim()
    if (!t || t.startsWith('//')) continue
    out.push(t)
    if (out.length >= n) break
  }
  return out
}

export function createFilmstrip (container, {
  mode: mode0 = 'time', frameHeight: frameHeight0 = 96, show: show0 = 'both', sceneWidth = 150, defaultDur = 2, theme = {}, editable = true, follow = true,
  picture = null, text = null, cueLabel = c => (c.n === undefined ? '' : String(c.n)),
  toText = null, fromText = null, emptyText = 'no scenes here',
  join = null, onJoin = null, unit = null, gridCell = 112, gridMaxHeight = 300,
  onEdit = null, onPick = null, onOpen = null, onSelection = null, onDraw = null,
} = {}) {
  // the host's text is shown as given, line for line (it chose them); a sketch, its first lines of code
  const shownLines = (sc, n) => {
    if (text) { try { const t = text(sc); if (typeof t === 'string') return t.split('\n').map(l => l.trim()).filter(Boolean).slice(0, n) } catch (e) {} }
    return linesOf(sc.sketch, n)
  }
  const C = { ...THEME, ...theme }
  // the box that says how scene i arrives: null (none), or where it is and what it says
  const joinOf = (sc, i) => { if (!join) return null; try { const j = join(sc, i); return j ? { label: String(j.label || ''), on: !!j.on } : null } catch (e) { return null } }
  let measure = null   // a context to measure text with, when there is no draw in hand
  function joinBox (sc, b) {
    const j = joinOf(sc, b.i)
    if (!j) return null
    const x = Math.round(b.x); const w = Math.max(1, Math.round(b.x + b.w) - x - 1)
    if (w < 16 || mode === 'grid') return null     // a cell of the matrix is for finding a scene, not for setting how it arrives
    if (!measure) measure = canvas.getContext('2d')
    measure.font = C.font
    const full = j.label ? Math.ceil(measure.measureText(j.label + ' >').width) + 8 : 14
    const bw = full <= w - 8 ? full : 14        // no room for the name: the box alone
    return { ...j, x: x + 5, y: b.y + HEAD_H + 3, w: bw, h: JOIN_H, named: bw === full && !!j.label }
  }
  const MODES = ['time', 'scene', 'grid']
  let mode = MODES.includes(mode0) ? mode0 : 'time'
  let scenes = []
  let frameHeight = frameHeight0
  const SHOWS = ['text', 'picture', 'both', 'stack']
  let show = SHOWS.includes(show0) ? show0 : 'both'   // what a frame shows of its scene (see setShow)
  let pps = 40; let u0 = 0          // px per unit of the axis (a second, or a scene) and the unit at the left edge
  let fitted = true
  let playhead = null               // { index, at }
  let sel = null                    // { from, to } (scenes, to >= from; anchor is where a Shift + click measures from) or { cue: [scene, k] }
  let anchor = 0
  let drag = null; let hover = null
  let width = () => 0               // the surface's, once there is one

  // ---- the matrix ('grid'): every scene a small cell, row after row ----
  // For finding a scene and going to it, and for moving scenes about: no cue lane, no edge to
  // drag, no box for how a scene arrives. As many rows as fit in `gridMaxHeight` (a number, or
  // a function the host answers) are shown and the wheel turns through the rest.
  const GRID_PAD = 6
  const grid = () => mode === 'grid'
  let cellW = Math.max(56, Math.min(360, gridCell)); let rowTop = 0
  const cellH = () => HEAD_H + Math.round(cellW * 9 / 16) + (show === 'stack' ? 28 : 0)
  const cols = () => Math.max(1, Math.floor((width() - GRID_PAD * 2) / cellW))
  const rowsIn = n => Math.max(1, Math.ceil(n / cols()))
  const gridRows = () => {
    let maxH = 0
    try { maxH = typeof gridMaxHeight === 'function' ? gridMaxHeight() : gridMaxHeight } catch (e) { maxH = 0 }
    return Math.max(1, Math.min(rowsIn(scenes.length), Math.floor(((maxH > 0 ? maxH : 300) - RULER_H - 4) / cellH())))
  }
  const gridViewH = () => gridRows() * cellH()
  function clampGrid () { rowTop = Math.max(0, Math.min(Math.max(0, rowsIn(scenes.length) * cellH() - gridViewH()), rowTop)) }

  const surface = createSurface(container, {
    height: () => (grid() ? RULER_H + 2 + gridViewH() + 2 : RULER_H + frameHeight),
    draw,
    onDraw,
    widthChanged () { if (fitted) fit(); else { pps = Math.max(pps, minPps()); clampScroll() } },
  })
  const { canvas, win, invalidate } = surface
  width = surface.width

  // ---- what a scene's numbers are counted in ----
  // Seconds, unless the host says otherwise: `unit(thing)` for a scene or a cue gives
  // { per, step, mark }: seconds to one of its units now (a beat at the tempo), the step a drag
  // moves by, and what to write after the number ('b'). The numbers themselves stay the host's.
  const unitOf = (thing) => {
    let u = null
    if (unit && thing) { try { u = unit(thing) } catch (e) { u = null } }
    return { per: u && u.per > 0 ? u.per : 1, step: u && u.step > 0 ? u.step : 0.01, mark: (u && u.mark) || '' }
  }
  const lenS = s => (s && s.dur > 0 ? s.dur * unitOf(s).per : defaultDur)       // a scene's length in seconds, as drawn
  const cueS = c => c.at * unitOf(c).per                                         // a cue's time in seconds
  const stepped = (v, thing) => { const st = unitOf(thing).step; return Math.round(Math.round(v / st) * st * 1000) / 1000 }
  const said = (v, thing) => { const u = unitOf(thing); return u.mark ? `${Number(v.toFixed(2))} ${u.mark}` : secs(v) }

  // ---- the axis: where each scene starts, in its units ----
  const shown = () => (drag && drag.kind === 'dur' && drag.moved ? setDur(scenes, drag.i, drag.dur) : drag && drag.kind === 'cue' && drag.moved ? moveCue(scenes, drag.i, drag.k, drag.at).scenes : scenes)
  const edges = list => (mode === 'time' ? starts(list, lenS) : list.map((s, i) => i).concat(list.length))
  const length = list => Math.max(1e-6, edges(list)[list.length] || 0)
  const pad = () => 10 / pps
  const minPps = () => (scenes.length ? Math.max(1e-3, (width() - 20) / length(scenes)) : 1)
  const maxPps = () => (mode === 'time' ? 2000 : 800)
  const xOfU = u => (u - u0) * pps
  const uOfX = x => u0 + x / pps
  function fit () { if (grid()) { clampGrid(); return } pps = Math.min(maxPps(), mode === 'scene' ? Math.max(minPps(), Math.min(sceneWidth, maxPps())) : minPps()); u0 = -pad(); clampScroll() }
  function clampScroll () {
    if (grid()) { clampGrid(); return }
    const lo = -pad(); const hi = Math.max(lo, length(scenes) + pad() - width() / pps)
    u0 = Math.max(lo, Math.min(hi, u0))
  }
  function setZoom (next, anchorX = width() / 2) {
    const at = uOfX(anchorX)
    pps = Math.max(minPps(), Math.min(maxPps(), next))
    u0 = at - anchorX / pps
    clampScroll(); invalidate()
    return pps
  }
  // a frame's box, and the time in a scene at x
  function boxes (list) {
    if (grid()) {
      const c = cols(); const ch = cellH()
      return list.map((s, i) => ({ i, x: GRID_PAD + (i % c) * cellW, w: cellW, y: RULER_H + 2 + Math.floor(i / c) * ch - rowTop, h: ch - 1, len: lenS(s) }))
    }
    const e = edges(list)
    return list.map((s, i) => ({ i, x: xOfU(e[i]), w: (e[i + 1] - e[i]) * pps, y: RULER_H, h: frameHeight, len: lenS(s) }))
  }
  const cueX = (b, at) => b.x + Math.min(1, at / b.len) * b.w

  // ---- drawing ----
  function drawFrame (ctx, s, b) {
    const top = b.y; const h = b.h; const laneH = grid() ? 0 : CUE_H
    const x = Math.round(b.x); const w = Math.max(1, Math.round(b.x + b.w) - x - 1)
    const hue = hueOf(s.sketch)
    const picked = sel && sel.from !== undefined && b.i >= sel.from && b.i <= sel.to
    const moving = drag && drag.kind === 'move' && drag.moved && b.i >= drag.from && b.i <= drag.to
    ctx.save()
    ctx.beginPath(); ctx.rect(x, top, w, h); ctx.clip()
    ctx.fillStyle = `hsl(${hue}, 30%, 17%)`; ctx.fillRect(x, top, w, h)
    // the picture, or the sketch's first lines
    const bodyTop = top + HEAD_H; const bodyH = h - HEAD_H - laneH
    let pic = null
    if (picture) { try { pic = picture(s, b.i) } catch (e) { pic = null } }
    const textX = x + 5
    let textTop = bodyTop; let textH = bodyH; let lines = true; let over = false
    const pw = pic ? pic.videoWidth || pic.naturalWidth || pic.width : 0; const ph = pic ? pic.videoHeight || pic.naturalHeight || pic.height : 0
    if (pw > 0 && ph > 0 && show !== 'text') {
      // the picture fills its box, cut at the sides or top and bottom where the shapes differ
      const cover = (bx, by, bw, bh) => {
        const k = Math.max(bw / pw, bh / ph); const sw = bw / k; const sh = bh / k
        try { ctx.drawImage(pic, (pw - sw) / 2, (ph - sh) / 2, sw, sh, bx, by, bw, bh); return true } catch (e) { return false }   // not drawable yet
      }
      // a frame much wider than its picture (one long scene by time, a show of one scene) shows it whole at the left
      // sized by the frame's own width, not by where its edges happen to round to on this redraw:
      // a frame a pixel wider one moment and narrower the next made its picture shudder
      const wS = Math.max(1, Math.round(b.w) - 1)
      const wide = wS / bodyH > pw / ph * 1.6
      const whole = (bh) => { const dh = Math.max(0, Math.min(bh, Math.round(wS * ph / pw))); const dw = Math.round(dh * pw / ph); return dh >= 24 && cover(x, bodyTop, dw, dh) ? dh : 0 }
      if (show === 'stack') {
        // over and under: the picture whole, the lines beneath it
        const picH = whole(bodyH - (grid() ? 28 : 40))
        if (picH) { textTop = bodyTop + picH; textH = bodyH - picH }
      } else if (wide ? whole(bodyH) : cover(x, bodyTop, wS, bodyH)) {
        if (show === 'picture') lines = false
        else { over = true; ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(x, bodyTop, w, bodyH) }   // both: the lines over the picture, dimmed
      }
    }
    const jb = joinBox(s, b)
    const under = jb && textTop === bodyTop ? JOIN_H + 3 : 0     // the lines start under the box when it stands over them
    if (lines && w - 5 > 24) {
      ctx.font = C.code; ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = over ? '#eee' : `hsl(${hue}, 35%, 72%)`
      shownLines(s, Math.floor((textH - 2 - under) / 12)).forEach((ln, k) => ctx.fillText(clipText(ctx, ln, x + w - textX - 4), textX, textTop + 3 + under + k * 12))
    }
    if (jb) {   // how it arrives: `name >` in a box, filled when something is set
      ctx.fillStyle = jb.on ? C.join : 'rgba(0,0,0,0.6)'; ctx.fillRect(jb.x, jb.y, jb.w, jb.h)
      ctx.strokeStyle = C.join; ctx.lineWidth = 1; ctx.strokeRect(jb.x + 0.5, jb.y + 0.5, jb.w - 1, jb.h - 1)
      ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = jb.on ? '#111' : C.join
      ctx.fillText(jb.named ? jb.label + ' >' : '>', jb.x + 4, jb.y + 1)
    }
    // its own line: number, how long, mark
    ctx.fillStyle = `hsl(${hue}, 35%, ${picked ? 34 : 26}%)`; ctx.fillRect(x, top, w, HEAD_H)
    if (s.key) { ctx.fillStyle = C.text; ctx.fillRect(x, top, 3, h) }   // a key scene starts clean: a bar down its left side
    ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = 'left'
    if (s.mark) { ctx.fillStyle = C.mark; ctx.beginPath(); ctx.moveTo(x + w - 11, top + 2); ctx.lineTo(x + w - 3, top + 2); ctx.lineTo(x + w - 3, top + 12); ctx.lineTo(x + w - 7, top + 8.5); ctx.lineTo(x + w - 11, top + 12); ctx.fill() }
    ctx.fillStyle = C.text
    const long = `${b.i}  ${s.dur > 0 ? said(s.dur, s) : secs(b.len) + ' (default)'}${s.key ? '  key' : ''}`
    const room = w - 8 - (s.mark ? 12 : 0)
    if (room > 10) ctx.fillText(ctx.measureText(long).width <= room ? long : clipText(ctx, String(b.i), room), x + 4, top + 2)
    // its cues, along the foot
    const laneTop = top + h - CUE_H
    if (laneH) { ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(x, laneTop, w, CUE_H) }
    ;(laneH ? s.cues || [] : []).forEach((c, k) => {
      const cx = Math.round(cueX(b, cueS(c)))
      const on = sel && sel.cue && sel.cue[0] === b.i && sel.cue[1] === k
      const late = cueS(c) > b.len       // past the scene's end: kept, not played
      ctx.fillStyle = on ? C.select : late ? C.dim : C.cue
      ctx.fillRect(cx, top + HEAD_H, 1, bodyH); ctx.fillRect(cx, laneTop, 2, CUE_H)
      ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = late ? 'right' : 'left'
      ctx.fillText(cueLabel(c), late ? cx - 2 : cx + 4, laneTop + 3)
    })
    if (moving) { ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(x, top, w, h) }
    ctx.restore()
    if (picked) { ctx.strokeStyle = C.select; ctx.lineWidth = 2; ctx.strokeRect(x + 1, top + 1, w - 2, h - 2) }
    if (playhead && playhead.index === b.i) { ctx.strokeStyle = C.now; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, top + 0.5, w - 1, h - 1) }
  }

  function drawRuler (ctx, w, list) {
    ctx.fillStyle = C.ruler; ctx.fillRect(0, 0, w, RULER_H)
    ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = C.dim
    if (grid()) return     // no axis: the cells are numbered
    if (mode === 'time') {
      const step = NICE.find(s => s * pps >= 80) || NICE[NICE.length - 1]
      for (let i = Math.max(0, Math.floor(uOfX(0) / step)); i * step <= uOfX(w); i++) {
        const x = Math.round(xOfU(i * step))
        ctx.fillRect(x, 0, 1, 7); ctx.fillText(clock(i * step, step < 1 ? 1 : 0), x + 3, 6)
        for (let k = 1; k < 5; k++) ctx.fillRect(Math.round(xOfU((i + k / 5) * step)), 0, 1, 3)
      }
    } else {
      // every frame the same width: the ruler says when each scene comes up
      const at = starts(list, lenS); let last = -1e9
      list.forEach((s, i) => {
        const x = Math.round(xOfU(i))
        if (x < -100 || x > w) return
        ctx.fillRect(x, 0, 1, 7)
        if (x - last >= 44) { ctx.fillText(clock(at[i]), x + 3, 6); last = x }
      })
    }
  }

  function draw (ctx, w, hAll) {
    const list = shown(); const h = grid() ? cellH() : frameHeight
    if (grid()) clampGrid()
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, hAll)
    const bs = boxes(list)
    for (const b of bs) if (b.x + b.w >= 0 && b.x <= w && b.y + b.h >= 0 && b.y <= hAll) drawFrame(ctx, list[b.i], b)
    if (!list.length) { ctx.fillStyle = C.dim; ctx.font = C.font; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText(emptyText, 12, RULER_H + h / 2) }
    drawRuler(ctx, w, list)
    // where a dragged frame will go
    if (drag && drag.kind === 'move' && drag.moved) {
      ctx.fillStyle = drag.dest >= drag.from && drag.dest <= drag.to + 1 ? C.dim : C.mark
      if (grid()) {
        const b = bs[Math.min(drag.dest, bs.length - 1)]
        if (b) ctx.fillRect(Math.round(drag.dest < bs.length ? b.x : b.x + b.w) - 2, b.y, 3, b.h)
      } else {
        const e = edges(list); const x = Math.round(xOfU(e[drag.dest]))
        ctx.fillRect(x - 2, 0, 3, hAll)
      }
    }
    if (drag && drag.kind === 'dur' && drag.moved) { const b = bs[drag.i]; ctx.fillStyle = C.mark; ctx.fillRect(Math.round(b.x + b.w) - 2, 0, 2, hAll) }
    if (playhead && bs[playhead.index]) {
      const b = bs[playhead.index]
      ctx.fillStyle = C.playhead
      if (grid()) { if (b.y + b.h > RULER_H && b.y < hAll) ctx.fillRect(Math.round(cueX(b, playhead.at || 0)) - 0.5, Math.max(RULER_H, b.y), 2, b.h - Math.max(0, RULER_H - b.y)) }
      else ctx.fillRect(Math.round(cueX(b, playhead.at || 0)) - 0.5, 0, 2, hAll)
    }
    // what is under the pointer (or being dragged), at the right of the ruler
    let note = ''
    if (drag && drag.kind === 'dur' && drag.moved) note = `scene ${drag.i} stays ${said(drag.dur, scenes[drag.i])}`
    else if (drag && drag.kind === 'cue' && drag.moved) note = `cue ${cueLabel(scenes[drag.i].cues[drag.k])} at ${said(drag.at, scenes[drag.i].cues[drag.k])}`
    else if (hover && list[hover.i]) note = `scene ${hover.i} of ${list.length}   ${secs(hover.at)} in   ${clock(length(scenes) && starts(list, lenS)[list.length], 0)} in all`
    else if (list.length) note = `${list.length} scenes   ${clock(starts(list, lenS)[list.length], 0)}`
    if (note) {
      ctx.font = C.font; ctx.textBaseline = 'top'; ctx.textAlign = 'right'
      const tw = ctx.measureText(note).width
      ctx.fillStyle = C.ruler; ctx.fillRect(w - tw - 14, 0, tw + 14, RULER_H)
      ctx.fillStyle = C.text; ctx.fillText(note, w - 6, 5)
    }
  }

  // ---- what is under the pointer ----
  const pt = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  function frameAt (x, y) {
    const bs = boxes(scenes)
    for (const b of bs) if (x >= b.x && x < b.x + b.w && (!grid() || y === undefined || (y >= b.y && y < b.y + b.h))) return b
    return null
  }
  // the gap between frames nearest x: the number of the scene it stands before
  function gapAt (x, y) {
    if (grid()) {
      // in the row the pointer is in: before the cell whose left side is nearest, or after the row's last
      let best = drag ? drag.dest : 0; let d = Infinity
      for (const b of boxes(scenes)) {
        if (y < b.y || y >= b.y + b.h) continue
        for (const [gx, gi] of [[b.x, b.i], [b.x + b.w, b.i + 1]]) { const k = Math.abs(gx - x); if (k < d) { d = k; best = gi } }
      }
      return best
    }
    const e = edges(scenes); let best = 0; let d = Infinity
    e.forEach((u, i) => { const k = Math.abs(xOfU(u) - x); if (k < d) { d = k; best = i } })
    return best
  }
  function hit (x, y) {
    const b = frameAt(x, y)
    if (!b) return null
    const s = scenes[b.i]
    const jb = editable && onJoin ? joinBox(s, b) : null
    if (jb && x >= jb.x - 1 && x <= jb.x + jb.w + 1 && y >= jb.y - 1 && y <= jb.y + jb.h + 1) return { kind: 'join', i: b.i, b, box: jb }
    if (editable && !grid() && y >= RULER_H + HEAD_H) {
      let best = -1; let d = NEAR + 1
      ;(s.cues || []).forEach((c, k) => { const dx = Math.abs(cueX(b, cueS(c)) - x); if (dx < d && (y >= RULER_H + frameHeight - CUE_H || dx <= 2)) { d = dx; best = k } })
      if (best >= 0) return { kind: 'cue', i: b.i, k: best, b }
    }
    if (editable && mode === 'time' && b.x + b.w - x <= GRAB && b.w > GRAB * 3) return { kind: 'dur', i: b.i, b }
    // the edge belongs to the frame on its left: just inside the next one's left side is still that edge
    if (editable && mode === 'time' && x - b.x < GRAB && b.i > 0 && b.w > GRAB * 3) return { kind: 'dur', i: b.i - 1, b: boxes(scenes)[b.i - 1] }
    return { kind: 'frame', i: b.i, b }
  }
  const CURSOR = { cue: 'ew-resize', dur: 'col-resize', join: 'pointer', frame: '' }

  function setSel (next) {
    sel = next
    if (onSelection) onSelection(api.getSelection())
    invalidate()
  }
  function commit (label, next, { select } = {}) {
    const before = scenes
    scenes = next
    if (select !== undefined) sel = select
    else if (sel && sel.from !== undefined) sel = next.length ? { from: Math.min(sel.from, next.length - 1), to: Math.min(sel.to, next.length - 1) } : null
    else sel = null
    if (playhead && playhead.index >= scenes.length) playhead = null
    if (fitted) fit(); else clampScroll()   // a show still shown whole stays whole as it grows
    invalidate()
    if (onSelection) onSelection(api.getSelection())
    if (onEdit) onEdit({ label, scenes: next, before })
  }
  const named = (from, to) => (from === to ? `scene ${from}` : `scenes ${from} to ${to}`)

  // ---- pointer and wheel ----
  const onWheel = (e) => {
    e.preventDefault()
    fitted = false
    const [x] = pt(e)
    if (grid()) {
      if (e.ctrlKey || e.metaKey) api.zoom(Math.exp(-e.deltaY * 0.01))
      else { rowTop += e.deltaY; clampGrid(); invalidate() }
    } else if (e.ctrlKey || e.metaKey) setZoom(pps * Math.exp(-e.deltaY * 0.01), x)
    else { u0 += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / pps; clampScroll(); invalidate() }
  }
  const onDown = (e) => {
    if (e.button !== 0) return
    canvas.focus()
    const [x, y] = pt(e); const h = hit(x, y)
    if (!h) { setSel(null); return }
    try { canvas.setPointerCapture(e.pointerId) } catch (err) { /* */ }
    if (h.kind === 'join') drag = { kind: 'join', i: h.i, x0: x, box: h.box, moved: false }
    else if (h.kind === 'cue') drag = { kind: 'cue', i: h.i, k: h.k, x0: x, at: scenes[h.i].cues[h.k].at, moved: false }
    else if (h.kind === 'dur') drag = { kind: 'dur', i: h.i, x0: x, dur0: lenS(scenes[h.i]) / unitOf(scenes[h.i]).per, dur: lenS(scenes[h.i]) / unitOf(scenes[h.i]).per, moved: false }
    else {
      const inSel = sel && sel.from !== undefined && h.i >= sel.from && h.i <= sel.to && !e.shiftKey
      drag = { kind: 'move', i: h.i, x0: x, y0: y, from: inSel ? sel.from : h.i, to: inSel ? sel.to : h.i, dest: h.i, moved: false, shift: e.shiftKey }
    }
  }
  const onMove = (e) => {
    const [x, y] = pt(e)
    if (drag) {
      if (Math.abs(x - drag.x0) > 3 || (drag.y0 !== undefined && Math.abs(y - drag.y0) > 3)) drag.moved = true
      if (drag.kind === 'dur') { const sc = scenes[drag.i]; const u = unitOf(sc); drag.dur = Math.max(Math.max(0.1, u.step), stepped(drag.dur0 + (x - drag.x0) / pps / u.per, sc)) }
      else if (drag.kind === 'cue') {
        // the scene's own box as it stood when the drag began: the cue's time follows the pointer along it
        const b = boxes(scenes)[drag.i]
        const cue = scenes[drag.i].cues[drag.k]; const per = unitOf(cue).per
        drag.at = Math.max(0, Math.min(b.len / per, stepped((x - b.x) / b.w * b.len / per, cue)))
      } else if (drag.kind === 'move' && editable) drag.dest = gapAt(x, y)
      else if (drag.kind === 'move') drag.moved = false
    } else {
      const h = hit(x, y)
      canvas.style.cursor = h ? CURSOR[h.kind] : ''
      const b = frameAt(x, y)
      hover = b ? { i: b.i, at: Math.max(0, (x - b.x) / b.w * b.len) } : null
    }
    invalidate()
  }
  const onUp = (e) => {
    if (!drag) return
    const d = drag; drag = null
    try { canvas.releasePointerCapture(e.pointerId) } catch (err) { /* */ }
    if (d.kind === 'join') {
      if (!d.moved) {
        if (!(sel && sel.from !== undefined && d.i >= sel.from && d.i <= sel.to)) { anchor = d.i; setSel({ from: d.i, to: d.i }) }
        const r = canvas.getBoundingClientRect()
        onJoin(d.i, { rect: { left: r.left + d.box.x, top: r.top + d.box.y, right: r.left + d.box.x + d.box.w, bottom: r.top + d.box.y + d.box.h }, event: e })
      }
    } else if (d.kind === 'cue') {
      if (d.moved) { const r = moveCue(scenes, d.i, d.k, d.at); commit(`cue ${cueLabel(scenes[d.i].cues[d.k])} of scene ${d.i} at ${said(d.at, scenes[d.i].cues[d.k])}`, r.scenes, { select: { cue: [d.i, r.k] } }) } else setSel({ cue: [d.i, d.k] })
    } else if (d.kind === 'dur') {
      if (d.moved && d.dur !== d.dur0) commit(`scene ${d.i} stays ${said(d.dur, scenes[d.i])} (was ${said(d.dur0, scenes[d.i])})`, setDur(scenes, d.i, d.dur), { select: sel })
    } else if (d.moved) {
      const n = d.to - d.from + 1
      if (d.dest < d.from || d.dest > d.to + 1) {
        const at = d.dest > d.from ? d.dest - n : d.dest
        anchor = at
        commit(`${named(d.from, d.to)} moved to ${at}`, move(scenes, d.from, n, d.dest), { select: { from: at, to: at + n - 1 } })
      }
    } else {
      // a click: select, and tell the host (its player may go there)
      if (d.shift && sel && sel.from !== undefined) setSel({ from: Math.min(anchor, d.i), to: Math.max(anchor, d.i) })
      else { anchor = d.i; setSel({ from: d.i, to: d.i }) }
      if (onPick && !d.shift) onPick(d.i, e)
    }
    invalidate()
  }
  const onDbl = (e) => { const [x, y] = pt(e); const h = hit(x, y); if (h && h.kind === 'frame' && onOpen) onOpen(h.i, e) }
  const onLeave = () => { if (!drag) { hover = null; invalidate() } }
  const onKey = (e) => {
    const cmd = e.metaKey || e.ctrlKey
    const has = sel && sel.from !== undefined
    const done = () => { e.preventDefault(); e.stopPropagation() }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel && editable) { done(); api.deleteSelection() }
    else if (e.key === 'Escape' && sel) { done(); setSel(null) }
    else if (cmd && !e.altKey && (e.key === 'a' || e.key === 'A')) { if (api.selectAll()) done() }
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight' || (grid() && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))) && scenes.length && !cmd) {
      done()
      const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -cols() : cols()   // up and down: a row of the matrix
      const end = has ? (anchor === sel.from ? sel.to : sel.from) : (playhead ? playhead.index - step : step > 0 ? -1 : scenes.length)
      const next = Math.max(0, Math.min(scenes.length - 1, end + step))
      if (e.shiftKey && has) setSel({ from: Math.min(anchor, next), to: Math.max(anchor, next) })
      else { anchor = next; setSel({ from: next, to: next }) }
      api.reveal(next)
    } else if (e.key === 'Enter' && has) { done(); if (onOpen) onOpen(sel.from, e); else if (onPick) onPick(sel.from, e) }
    else if (cmd && (e.key === 'd' || e.key === 'D') && has && editable) { done(); api.duplicateSelection() }
    else if (!cmd && !e.altKey && (e.key === 'm' || e.key === 'M') && has && editable) { done(); api.toggleMark() }
    else if (!cmd && !e.altKey && (e.key === 'k' || e.key === 'K') && has && editable) { done(); api.toggleKey() }
  }
  // the clipboard holds the host's text for the scenes, so a paste works in a text editor and from one
  const onCopy = (e) => { const t = api.copyText(); if (t === null) return; e.clipboardData.setData('text/plain', t); e.preventDefault() }
  const onCut = (e) => { if (!editable) return; const t = api.copyText(); if (t === null) return; e.clipboardData.setData('text/plain', t); e.preventDefault(); api.deleteSelection({ verb: 'cut' }) }
  const onPaste = (e) => { if (!editable || !fromText) return; const t = e.clipboardData.getData('text/plain'); if (t && api.pasteText(t)) e.preventDefault() }

  canvas.tabIndex = 0; canvas.style.outline = 'none'
  const LISTEN = [['wheel', onWheel, { passive: false }], ['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onUp], ['pointerleave', onLeave], ['dblclick', onDbl], ['keydown', onKey], ['copy', onCopy], ['cut', onCut], ['paste', onPaste]]
  for (const [ev, fn, opt] of LISTEN) canvas.addEventListener(ev, fn, opt)

  const api = {
    canvas,
    /** The window the view is in (a popup, perhaps): run a playhead on its frames. */
    window: win,
    /** The row. `fit: false` keeps the zoom and scroll where they are (an edit, not another file). */
    setScenes (list, { fit: doFit = true } = {}) {
      scenes = (list || []).slice()
      if (sel && sel.from !== undefined) sel = scenes.length ? { from: Math.min(sel.from, scenes.length - 1), to: Math.min(sel.to, scenes.length - 1) } : null
      else if (sel && sel.cue && !(scenes[sel.cue[0]] && (scenes[sel.cue[0]].cues || [])[sel.cue[1]])) sel = null
      if (playhead && playhead.index >= scenes.length) playhead = null
      if (doFit) { fitted = true; fit() } else if (fitted) fit(); else clampScroll()
      invalidate()
    },
    get scenes () { return scenes },
    setMode (m) {
      const next = MODES.includes(m) ? m : 'time'
      if (next === mode) return
      // stay on the scene that was in the middle (or the one playing, or the one selected)
      const mid = playhead ? playhead.index : sel && sel.from !== undefined ? sel.from : (frameAt(width() / 2) || { i: 0 }).i
      mode = next; fitted = true; rowTop = 0; fit()
      api.reveal(mid)
    },
    get mode () { return mode },
    /** Whether the row can be changed here (a host may show one row to edit and another only to look at and copy from). */
    setEditable (on) { editable = !!on; invalidate() },
    setDefaultDur (d) { if (d > 0 && d !== defaultDur) { defaultDur = d; clampScroll(); invalidate() } },
    /**
     * What a frame shows of its scene: 'text' (its lines), 'picture' (the host's picture filling
     * the frame), 'both' (the lines over the picture, dimmed) or 'stack' (the picture above, the
     * lines under it: give the frames more height for it, setFrameHeight). A scene the host has
     * no picture for shows its lines whichever it is.
     */
    setShow (what) { if (SHOWS.includes(what) && what !== show) { show = what; clampScroll(); invalidate() } },
    get show () { return show },
    /** How tall a frame is (the ruler stands above it). */
    setFrameHeight (h) { h = Math.max(48, Math.round(h)); if (h !== frameHeight) { frameHeight = h; invalidate() } },
    get frameHeight () { return frameHeight },
    /** What `unit` answers has changed (the tempo moved): the row is laid out again. */
    retime () { if (fitted) fit(); else clampScroll(); invalidate() },
    /** Where the host's player is: scene `index`, `at` seconds into it. The view follows it into sight. */
    setPlayhead (p) {
      const next = p && scenes[p.index] ? { index: p.index, at: p.at || 0 } : null
      const moved = next && (!playhead || playhead.index !== next.index)
      playhead = next
      if (moved && follow && !drag) api.reveal(next.index)
      invalidate()
    },
    /** Scroll so scene `index` can be seen (no move when it already can). */
    reveal (index) {
      if (grid()) {
        if (!scenes[index]) return
        const top = Math.floor(index / cols()) * cellH()
        if (top < rowTop) rowTop = top
        else if (top + cellH() > rowTop + gridViewH()) rowTop = top + cellH() - gridViewH()
        clampGrid(); invalidate()
        return
      }
      const b = boxes(scenes)[index]
      if (!b) return
      const w = width()
      if (b.x < 0 || b.x + Math.min(b.w, w * 0.6) > w) { fitted = false; u0 = edges(scenes)[index] - Math.min(w * 0.2, 60) / pps; clampScroll() }
      invalidate()
    },
    /** The selection: { from, to } (scenes), { cue: [scene, k] } or null. */
    getSelection: () => (sel ? (sel.cue ? { cue: sel.cue.slice() } : { ...sel }) : null),
    select (from, to = from) { if (!scenes.length) return; anchor = from; setSel({ from: Math.max(0, Math.min(from, to)), to: Math.min(scenes.length - 1, Math.max(from, to)) }) },
    clearSelection: () => setSel(null),
    /** Every scene. False when the row is empty. */
    selectAll () { if (!scenes.length) return false; anchor = 0; setSel({ from: 0, to: scenes.length - 1 }); return true },
    deleteSelection ({ verb = 'take out' } = {}) {
      if (!sel || !editable) return false
      if (sel.cue) { const [i, k] = sel.cue; commit(`${verb} cue ${cueLabel(scenes[i].cues[k])} of scene ${i}`, removeCue(scenes, i, k)) } else {
        const n = sel.to - sel.from + 1; const at = Math.min(sel.from, scenes.length - n - 1)
        commit(`${verb} ${named(sel.from, sel.to)}`, remove(scenes, sel.from, n), { select: at >= 0 ? { from: at, to: at } : null })
        anchor = Math.max(0, at)
      }
      return true
    },
    duplicateSelection () {
      if (!sel || sel.from === undefined || !editable) return false
      const n = sel.to - sel.from + 1
      commit(`${named(sel.from, sel.to)} again`, duplicate(scenes, sel.from, n), { select: { from: sel.from + n, to: sel.to + n } })
      anchor = sel.from
      return true
    },
    /** Scene `index` made two, `at` seconds in (the playhead's scene and time when not given). */
    splitAt (index = playhead ? playhead.index : -1, at = playhead ? playhead.at : 0) {
      if (!editable || !scenes[index]) return false
      // `at` is seconds, as a playhead's is: in the scene's own count it is that many of its units
      const sc = scenes[index]; const per = unitOf(sc).per
      const next = split(scenes, index, stepped(at / per, sc), lenS(sc) / per)
      if (next.length === scenes.length) return false
      commit(`scene ${index} split at ${secs(at)}`, next, { select: { from: index + 1, to: index + 1 } })
      anchor = index + 1
      return true
    },
    toggleMark () {
      if (!sel || sel.from === undefined || !editable) return false
      let next = scenes
      const on = !scenes[sel.from].mark
      for (let i = sel.from; i <= sel.to; i++) if (!!scenes[i].mark !== on) next = toggle(next, i, 'mark')
      commit(`${named(sel.from, sel.to)} ${on ? 'marked' : 'not marked'}`, next, { select: sel })
      return true
    },
    /** The selected scenes' `key` turned over (to a host a key scene starts from a cleared slate). */
    toggleKey () {
      if (!sel || sel.from === undefined || !editable) return false
      let next = scenes
      const on = !scenes[sel.from].key
      for (let i = sel.from; i <= sel.to; i++) if (!!scenes[i].key !== on) next = toggle(next, i, 'key')
      commit(`${named(sel.from, sel.to)} ${on ? 'key' : 'not key'}`, next, { select: sel })
      return true
    },
    /**
     * A change of the host's own to the selected scenes, or to `from..to` when given: fn(scene, index)
     * returns the scene as it should be (the same object for no change). One edit; false when nothing changed.
     */
    change (label, fn, from = sel && sel.from, to = sel && sel.from !== undefined ? sel.to : from) {
      if (from === undefined || from === null || !editable || !scenes[from] || typeof fn !== 'function') return false
      to = Math.min(scenes.length - 1, Math.max(from, to))
      let next = scenes
      for (let i = from; i <= to; i++) next = patch(next, i, sc => fn(sc, i))
      if (next === scenes) return false
      commit(label, next, { select: sel })
      return true
    },
    /**
     * How long scenes stay, typed: the selected ones, or `from..to` when given (a host's field
     * for the scene that is up). 0 is the player's default. One edit however many scenes.
     */
    setDuration (dur, from = sel && sel.from, to = sel && sel.from !== undefined ? sel.to : from) {
      if (from === undefined || from === null || !editable || !scenes[from] || !(dur >= 0)) return false
      to = Math.min(scenes.length - 1, Math.max(from, to))
      let next = scenes
      for (let i = from; i <= to; i++) next = dur > 0 ? setDur(next, i, dur) : setDur(next, i, 0, 0)
      const now = next[from].dur
      if (next.every((sc, i) => sc.dur === scenes[i].dur)) return false
      commit(`${named(from, to)} ${now > 0 ? (to > from ? 'stay' : 'stays') + ' ' + secs(now) : 'on the default time'}`, next, { select: sel })
      return true
    },
    /** The selected scenes as the host's text (null with no scenes selected or no `toText`). */
    copyText () {
      if (!toText || !sel || sel.from === undefined) return null
      return toText(scenes.slice(sel.from, sel.to + 1))
    },
    /** The scenes in `text` (the host's `fromText` reads it), put in after the selection, or at the end. */
    pasteText (text) {
      if (!editable || !fromText) return false
      let list = []
      try { list = fromText(text) || [] } catch (e) { list = [] }
      if (!list.length) return false
      const at = sel && sel.from !== undefined ? sel.to + 1 : sel && sel.cue ? sel.cue[0] + 1 : scenes.length
      commit(`paste ${list.length === 1 ? 'a scene' : list.length + ' scenes'} at ${at}`, insert(scenes, at, list), { select: { from: at, to: at + list.length - 1 } })
      anchor = at
      api.reveal(at)
      return true
    },
    setZoom,
    zoom: (f, anchorX) => {
      if (grid()) { cellW = Math.max(56, Math.min(360, Math.round(cellW * f))); clampGrid(); invalidate(); return cellW }   // the matrix: bigger or smaller cells
      fitted = false; return setZoom(pps * f, anchorX)
    },
    zoomFit () { if (grid()) cellW = Math.max(56, Math.min(360, gridCell)); fitted = true; fit(); invalidate() },
    get view () { return { pps, u0, mode } },
    invalidate,
    render: surface.render,
    destroy () {
      for (const [ev, fn] of LISTEN) canvas.removeEventListener(ev, fn)
      surface.destroy()
    },
  }
  return api
}
