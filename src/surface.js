// The canvas a view draws on, in a container the host owns: made, kept the right size, drawn on
// the frames of the window the container is in (it may be a popup of the page running this code).
// Shared by the timeline and the film strip.
//
//   const s = createSurface(container, { height: () => px, draw (ctx, w, h, dpr) {}, widthChanged (w) {} })
//   `onDraw(ms)`, when given, is told what each draw took.
//   s.canvas, s.win, s.width(), s.invalidate() (draw on the next frame), s.render() (draw now), s.destroy()

const SLACK = 512   // the canvas is allocated in steps of this many CSS px

export function createSurface (container, { height, draw, widthChanged = null, onDraw = null }) {
  const doc = container.ownerDocument
  const win = doc.defaultView || window
  let raf = 0; let dead = false
  let alloc = { w: 0, h: 0, dpr: 0 }; let lastW = 0   // the canvas as allocated (CSS px), and the width last drawn for
  const prevPosition = container.style.position; const prevOverflow = container.style.overflow
  if (!container.style.position) container.style.position = 'relative'
  container.style.overflow = 'hidden'   // the canvas is wider than what is shown
  const canvas = doc.createElement('canvas')
  Object.assign(canvas.style, { display: 'block', touchAction: 'none', userSelect: 'none' })
  container.appendChild(canvas)

  const width = () => container.clientWidth || 600

  function invalidate () {
    if (raf || dead) return
    raf = win.requestAnimationFrame(() => { raf = 0; render() })
  }

  function render () {
    if (dead) return
    const w = width(); const h = height()
    const dpr = win.devicePixelRatio || 1
    // The canvas is kept wider than the container (which clips it) and made again only when the
    // container outgrows it (a wider screen), its height changes or the pixel ratio changes. Making a canvas
    // again empties it, and on some screens that empty frame shows: a drag of the window's edge
    // flashed at every step when the canvas followed the width exactly.
    // As wide as the screen it is on from the start, so no drag of a window's edge ever makes it again.
    const screenW = (win.screen && win.screen.width) || 0
    if (alloc.w < w || alloc.h !== h || alloc.dpr !== dpr) {
      alloc = { w: Math.max(Math.ceil(w / SLACK) * SLACK, screenW), h, dpr }
      canvas.width = Math.round(alloc.w * dpr); canvas.height = Math.round(h * dpr)
      canvas.style.width = alloc.w + 'px'; canvas.style.height = h + 'px'
    }
    if (w !== lastW) { lastW = w; if (widthChanged) widthChanged(w) }
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (!onDraw) { draw(ctx, w, h, dpr); return }
    // a host that keeps count of where a frame goes is told what the draw took (ms on the main thread)
    const t = win.performance.now()
    draw(ctx, w, h, dpr)
    try { onDraw(win.performance.now() - t) } catch (e) { /* its count is its own */ }
  }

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

  return {
    canvas,
    win,
    width,
    invalidate,
    render,
    destroy () {
      dead = true
      try { if (raf) win.cancelAnimationFrame(raf) } catch (e) { /* its window has gone */ }
      if (ro) ro.disconnect()
      try { win.removeEventListener('resize', onResize); if (dprQuery) dprQuery.removeEventListener('change', onDpr) } catch (e) { /* its window has gone */ }
      canvas.remove()
      container.style.position = prevPosition; container.style.overflow = prevOverflow
    },
  }
}

/** Text cut to fit `max` px, with an ellipsis. */
export function clipText (ctx, text, max) {
  let s = String(text)
  if (ctx.measureText(s).width <= max) return s
  while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1)
  return s + '…'
}
