import test from 'node:test'
import assert from 'node:assert/strict'
import { addCue, duplicate, insert, lengthOf, move, moveCue, remove, removeCue, sceneAt, setDur, split, starts, toggle, total } from './scenes.js'

const row = () => [
  { sketch: 'a', dur: 4, cues: [{ n: 1, at: 1 }, { n: 2, at: 3 }] },
  { sketch: 'b', dur: 0, cues: [] },
  { sketch: 'c', dur: 10, mark: true, cues: [{ n: 3, at: 6 }] },
  { sketch: 'd', dur: 1 },
]
const names = list => list.map(s => s.sketch).join('')

test('a scene with no time of its own takes the default', () => {
  assert.equal(lengthOf({ dur: 0 }), 2)
  assert.equal(lengthOf({}, 5), 5)
  assert.deepEqual(starts(row()), [0, 4, 6, 16, 17])
  assert.deepEqual(starts(row(), 3), [0, 4, 7, 17, 18])
  assert.equal(total(row()), 17)
})

test('the scene that is up at a time', () => {
  assert.deepEqual(sceneAt(row(), 0), { index: 0, at: 0 })
  assert.deepEqual(sceneAt(row(), 5), { index: 1, at: 1 })
  assert.deepEqual(sceneAt(row(), 6), { index: 2, at: 0 })
  assert.deepEqual(sceneAt(row(), 99), { index: 3, at: 1 })
  assert.equal(sceneAt([], 1), null)
})

test('remove, insert and duplicate leave the list given alone', () => {
  const r = row()
  assert.equal(names(remove(r, 1, 2)), 'ad')
  assert.equal(names(insert(r, 1, [{ sketch: 'x' }])), 'axbcd')
  assert.equal(names(insert(r, 99, [{ sketch: 'x' }])), 'abcdx')
  const d = duplicate(r, 0, 2)
  assert.equal(names(d), 'ababcd')
  d[2].cues[0].at = 9
  assert.equal(r[0].cues[0].at, 1)
  assert.equal(names(r), 'abcd')
})

test('move puts a stretch before the scene named', () => {
  const r = row()
  assert.equal(names(move(r, 0, 1, 4)), 'bcda')
  assert.equal(names(move(r, 0, 1, 2)), 'bacd')
  assert.equal(names(move(r, 2, 2, 0)), 'cdab')
  assert.equal(names(move(r, 1, 2, 4)), 'adbc')
  assert.equal(names(move(r, 1, 2, 2)), 'abcd')
  assert.equal(names(move(r, 1, 2, 1)), 'abcd')
  assert.equal(names(move(r, 1, 2, 3)), 'abcd')
})

test('a shorter scene keeps its cues', () => {
  const r = setDur(row(), 0, 2)
  assert.equal(r[0].dur, 2)
  assert.equal(r[0].cues.length, 2)
  assert.equal(setDur(row(), 0, -3)[0].dur, 0.1)
})

test('a split shares the cues between the halves', () => {
  const r = split(row(), 0, 2.5)
  assert.equal(names(r), 'aabcd')
  assert.deepEqual([r[0].dur, r[1].dur], [2.5, 1.5])
  assert.deepEqual(r[0].cues, [{ n: 1, at: 1 }])
  assert.deepEqual(r[1].cues, [{ n: 2, at: 0.5 }])
  const m = split(row(), 2, 4)
  assert.deepEqual([m[2].mark, m[3].mark], [true, false])
  // a scene on the default time splits by it; a split at an end does nothing
  assert.deepEqual(split(row(), 1, 0.5).slice(1, 3).map(s => s.dur), [0.5, 1.5])
  assert.equal(split(row(), 0, 4).length, 4)
  assert.equal(split(row(), 0, 0).length, 4)
})

test('cues move, stay in order, come and go', () => {
  const { scenes, k } = moveCue(row(), 0, 0, 3.5)
  assert.deepEqual(scenes[0].cues, [{ n: 2, at: 3 }, { n: 1, at: 3.5 }])
  assert.equal(k, 1)
  assert.equal(moveCue(row(), 0, 1, -2).scenes[0].cues[0].at, 0)
  assert.deepEqual(removeCue(row(), 0, 0)[0].cues, [{ n: 2, at: 3 }])
  assert.deepEqual(addCue(row(), 3, { n: 4, at: 0.25 })[3].cues, [{ n: 4, at: 0.25 }])
  assert.deepEqual(addCue(row(), 0, { n: 4, at: 2 })[0].cues.map(c => c.n), [1, 4, 2])
})

test('a flag turns over', () => {
  assert.equal(toggle(row(), 2, 'mark')[2].mark, false)
  assert.equal(toggle(row(), 0, 'key')[0].key, true)
})

test('patch changes one scene by the host\'s own function, and leaves the list alone when nothing changed', async () => {
  const { patch } = await import('./scenes.js')
  const list = [{ dur: 1, sketch: 'a' }, { dur: 2, sketch: 'b' }]
  const next = patch(list, 1, s => ({ ...s, fx: { name: 'iris' } }))
  assert.deepEqual(next[1], { dur: 2, sketch: 'b', fx: { name: 'iris' } })
  assert.equal(next[0], list[0])
  assert.notEqual(next, list)
  assert.equal(patch(list, 1, s => s), list)
  assert.equal(patch(list, 7, s => ({ ...s, dur: 9 })), list)
})

test('a length may come from the host: a scene counted in something else than seconds', () => {
  const secs = s => (s.dur > 0 ? s.dur * (s.unit === 'b' ? 0.5 : 1) : 2)
  const list = [{ sketch: 'a', dur: 16, unit: 'b' }, { sketch: 'b', dur: 3 }, { sketch: 'c', dur: 0 }]
  assert.deepEqual(starts(list, secs), [0, 8, 11, 13])
  assert.equal(lengthOf(list[0], secs), 8)
  assert.deepEqual(sceneAt(list, 9, secs), { index: 1, at: 1 })
  // an edit keeps what the host put on a scene and on a cue
  const cut = split([{ sketch: 'a', dur: 16, unit: 'b', cues: [{ n: 1, at: 12, unit: 'b' }] }], 0, 8)
  assert.deepEqual(cut.map(s => [s.dur, s.unit]), [[8, 'b'], [8, 'b']])
  assert.deepEqual(cut[1].cues, [{ n: 1, at: 4, unit: 'b' }])
  assert.equal(setDur(list, 0, 20)[0].unit, 'b')
})
