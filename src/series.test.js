import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cut, extent, fill, fromPairs, offset, paint, rebase, shift, sorted, span, thin, toPairs, trim, trimAll, valueAt } from './series.js'

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`)
const flat = pts => pts.map(p => [Number(p.t.toFixed(6)), Number(p.v.toFixed(6))])

test('pairs to points and back: gaps add up, the round trip is the same data', () => {
  const pairs = [0, 10, 0.8, 14, 0.2, 15.3, 2.4, 19]
  const pts = fromPairs(pairs)
  assert.deepEqual(flat(pts), [[0, 10], [0.8, 14], [1, 15.3], [3.4, 19]])
  const back = toPairs(pts)
  back.forEach((x, i) => near(x, pairs[i]))
  assert.deepEqual(flat(fromPairs([0.5, 1, 1, '+0.5', 1, '-2'])), [[0.5, 1], [1.5, 1.5], [2.5, -0.5]])
  assert.deepEqual(fromPairs([0, 1, -1, 2, 1, 'x', 1, 3]).map(p => p.v), [1, 3], 'a bad pair is left out')
  assert.deepEqual(fromPairs([]), []); assert.deepEqual(toPairs([]), [])
})

test('valueAt: step holds, linear glides, the ends hold either way', () => {
  const pts = fromPairs([1, 10, 1, 20, 2, 0])
  assert.equal(valueAt(pts, 0), 10); assert.equal(valueAt(pts, 1.5), 10); assert.equal(valueAt(pts, 2), 20); assert.equal(valueAt(pts, 9), 0)
  near(valueAt(pts, 1.5, 'linear'), 15); near(valueAt(pts, 3, 'linear'), 10); assert.equal(valueAt(pts, 0, 'linear'), 10)
  assert.equal(valueAt([], 1), undefined)
  assert.deepEqual(extent(pts), { t0: 1, t1: 4, min: 0, max: 20, count: 3 })
})

test('shift moves every point; a first point before 0 is written from 0', () => {
  const pts = shift(fromPairs([0, 1, 1, 2]), -0.25)
  assert.deepEqual(flat(pts), [[-0.25, 1], [0.75, 2]])
  assert.deepEqual(toPairs(pts), [0, 1, 0.75, 2])
})

test('trim keeps the middle with the value playback had at each edge', () => {
  const pts = fromPairs([0, 0, 1, 10, 1, 20, 1, 30])
  assert.deepEqual(flat(trim(pts, 0.5, 2.5)), [[0.5, 0], [1, 10], [2, 20], [2.5, 20]])
  assert.deepEqual(flat(trim(pts, 0.5, 2.5, 'linear')), [[0.5, 5], [1, 10], [2, 20], [2.5, 25]])
  assert.deepEqual(flat(trim(pts, 1, 2)), [[1, 10], [2, 20]], 'an edge on a point does not double it')
  assert.deepEqual(trim(pts, 2, 1), [])
  assert.deepEqual(flat(trim(pts, -1, 9)), flat(pts), 'edges outside the data add nothing')
  assert.deepEqual(flat(trim(fromPairs([2, 5, 1, 6]), 0, 2.5)), [[2, 5], [2.5, 5]], 'a late start keeps its lead-in')
  assert.deepEqual(trim(pts, 5, 9), [])
  assert.equal(pts.length, 4, 'the source is untouched')
})

test('cut: left open the rest stays put; rippled it moves up and the join is a jump', () => {
  const pts = fromPairs([0, 0, 1, 10, 1, 20, 1, 30, 1, 40])
  assert.deepEqual(flat(cut(pts, 0.5, 2.5)), [[0, 0], [2.5, 20], [3, 30], [4, 40]])
  assert.deepEqual(flat(cut(pts, 0.5, 2.5, { ripple: true })), [[0, 0], [0.5, 20], [1, 30], [2, 40]])
  assert.deepEqual(flat(cut(pts, 3.5, 9)), [[0, 0], [1, 10], [2, 20], [3, 30]], 'a cut past the end only shortens')
  assert.deepEqual(flat(cut(pts, 1, 1)), flat(pts))
  assert.deepEqual(flat(cut(fromPairs([1.2, 3, 1, 5, 1, 6]), 1, 2)), [[1, 3], [2, 3], [2.2, 5], [3.2, 6]], 'a hole over the start: the start value holds across it')
  assert.deepEqual(flat(cut(fromPairs([1.2, 3, 1, 5]), 0, 1)), [[1.2, 3], [2.2, 5]], 'a hole before the data changes nothing')
})

test('fill: a run from the value at one edge to the value at the other', () => {
  const pts = fromPairs([0, 0, 1, 50, 1, 7, 2, 100])
  const lin = fill(pts, 0, 4, { glide: 'linear' })
  assert.deepEqual(flat(lin), [[0, 0], [4, 100]])
  const steps = fill(pts, 0, 4, { every: 1 })
  assert.deepEqual(flat(steps), [[0, 0], [1, 25], [2, 50], [3, 75], [4, 100]])
  const eased = fill(pts, 0, 4, { glide: 'linear', every: 2, ease: x => x * x })
  assert.deepEqual(flat(eased), [[0, 0], [2, 25], [4, 100]])
  const inner = fill(fromPairs([0, 0, 1, 10, 1, 99, 1, 30, 1, 40]), 1, 3, { every: 1 })
  assert.deepEqual(flat(inner), [[0, 0], [1, 10], [2, 20], [3, 30], [4, 40]], 'the rest stays')
})

test('thin: a line loses the points it passes through, a staircase its small steps; the ends stay', () => {
  const line = Array.from({ length: 11 }, (_, i) => ({ t: i, v: i * 2 }))
  assert.deepEqual(flat(thin(line, 0.01, 'linear')), [[0, 0], [10, 20]])
  const bent = [...line.slice(0, 5), { t: 5, v: 30 }, ...line.slice(6)]
  assert.deepEqual(thin(bent, 0.5, 'linear').map(p => p.t), [0, 4, 5, 6, 10])
  const stairs = [0, 0.1, 0.2, 1, 1.05, 2, 2.01].map((v, t) => ({ t, v }))
  assert.deepEqual(thin(stairs, 0.5).map(p => p.v), [0, 1, 2, 2.01])
  assert.deepEqual(thin(stairs, 0), stairs)
})

test('tracks: the span of a set, rebased to 0, trimmed together; sorted puts a dragged point back', () => {
  const tracks = [
    { id: 'a', points: fromPairs([2, 1, 1, 2]) },
    { id: 'b', points: fromPairs([1, 5, 4, 6]), glide: 'linear' },
    { id: 'c', points: [] },
  ]
  assert.deepEqual(span(tracks), { t0: 1, t1: 5 })
  const r = rebase(tracks)
  assert.equal(r.dt, -1); assert.deepEqual(span(r.tracks), { t0: 0, t1: 4 }); assert.equal(r.tracks[0].id, 'a')
  const t = trimAll(tracks, 2, 3)
  assert.deepEqual(flat(t[0].points), [[2, 1], [3, 2]])
  assert.deepEqual(flat(t[1].points), [[2, 5.25], [3, 5.5]])
  assert.deepEqual(flat(sorted([{ t: 2, v: 1 }, { t: 1, v: 2 }, { t: 1, v: 3 }])), [[1, 2], [1, 3], [2, 1]])
})

test('offset: a stretch raised, the outside as it was', () => {
  const pts = fromPairs([0, 0, 1, 10, 1, 20, 1, 30])
  assert.deepEqual(flat(offset(pts, 0.5, 2.5, 5)), [[0, 0], [0.5, 5], [1, 15], [2, 25], [2.5, 20], [3, 30]])
  assert.deepEqual(flat(offset(pts, 1, 2, 5)), [[0, 0], [1, 15], [2, 20], [3, 30]], 'edges on points: the first is in, the last is out')
  assert.deepEqual(flat(offset(pts, -1, 9, -2)), [[0, -2], [1, 8], [2, 18], [3, 28]], 'the whole strip')
  assert.deepEqual(flat(offset(pts, 0.5, 2.5, 5, 'linear')), [[0, 0], [0.5, 5], [0.5, 10], [1, 15], [2, 25], [2.5, 30], [2.5, 25], [3, 30]])
  assert.deepEqual(flat(offset(pts, 1, 2, 0)), flat(pts)); assert.equal(pts[1].v, 10, 'the source is untouched')
})

test('paint: a drawn curve takes the place of what was under it', () => {
  const pts = fromPairs([0, 0, 1, 10, 1, 20, 1, 30])
  const drawn = [{ t: 0.5, v: 4 }, { t: 1.2, v: 6 }, { t: 1.6, v: 8 }]
  assert.deepEqual(flat(paint(pts, drawn)), [[0, 0], [0.5, 4], [1.2, 6], [1.6, 10], [2, 20], [3, 30]], 'step: the old value comes back where the drawing stops')
  assert.deepEqual(flat(paint(pts, drawn, 'linear')), [[0, 0], [0.5, 4], [1.2, 6], [1.6, 8], [2, 20], [3, 30]])
  assert.deepEqual(flat(paint(pts, [{ t: 2.5, v: 1 }, { t: 4, v: 2 }])), [[0, 0], [1, 10], [2, 20], [2.5, 1], [4, 2]], 'past the end: the series grows')
  assert.deepEqual(flat(paint([], drawn)), flat(drawn)); assert.deepEqual(flat(paint(pts, [])), flat(pts))
})
