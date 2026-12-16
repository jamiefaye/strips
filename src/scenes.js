// Scenes in a row: the model a film strip shows, and its edits. Pure, no DOM.
//
// A scene is whatever the host has (an InAct entry: a sketch with its header) with two things
// this file reads:
//   dur    seconds it stays; 0 or missing means "the player's default" (every function takes that
//          default as `def`, 2 when not given)
//   cues   [{ at, ... }]: things that happen `at` seconds after the scene comes up, kept in order
// The numbers are in whatever the host counts in (seconds, or for a scene it marks so, beats):
// nothing here converts. Where a length in seconds is wanted for a scene counted otherwise,
// `def` may be a function, `def(scene)`, that gives it.
// Everything else on a scene is carried along untouched. Every edit returns a new list and leaves
// the one given alone, so the list before an edit is its undo.

const DEF = 2

/** How long a scene stays. */
export const lengthOf = (scene, def = DEF) => (typeof def === 'function' ? def(scene) : scene && scene.dur > 0 ? scene.dur : def)

/** When each scene comes up, and after the last the time the whole row takes: n + 1 numbers. */
export function starts (scenes, def = DEF) {
  const out = [0]
  for (const s of scenes) out.push(out[out.length - 1] + lengthOf(s, def))
  return out
}

export const total = (scenes, def = DEF) => scenes.reduce((sum, s) => sum + lengthOf(s, def), 0)

/** The scene that is up at time t and how far into it: { index, at }. Past the end is the last scene's end. */
export function sceneAt (scenes, t, def = DEF) {
  if (!scenes.length) return null
  let from = 0
  for (let i = 0; i < scenes.length; i++) {
    const len = lengthOf(scenes[i], def)
    if (t < from + len || i === scenes.length - 1) return { index: i, at: Math.max(0, Math.min(len, t - from)) }
    from += len
  }
  return null
}

const span = (scenes, from, count) => {
  const a = Math.max(0, Math.min(scenes.length, from))
  return [a, Math.max(0, Math.min(scenes.length - a, count))]
}

/** `count` scenes from `from`, taken out. */
export function remove (scenes, from, count = 1) {
  const [a, n] = span(scenes, from, count)
  return [...scenes.slice(0, a), ...scenes.slice(a + n)]
}

/** `list` put in so its first scene is number `at`. */
export function insert (scenes, at, list) {
  const a = Math.max(0, Math.min(scenes.length, at))
  return [...scenes.slice(0, a), ...list, ...scenes.slice(a)]
}

/**
 * `count` scenes from `from`, moved to stand before what is now scene `to` (`to` = the length
 * puts them last). A `to` inside the stretch being moved changes nothing.
 */
export function move (scenes, from, count, to) {
  const [a, n] = span(scenes, from, count)
  if (!n || (to >= a && to <= a + n)) return scenes.slice()
  const taken = scenes.slice(a, a + n)
  const rest = remove(scenes, a, n)
  return insert(rest, to > a ? to - n : to, taken)
}

const copyOf = s => ({ ...s, cues: (s.cues || []).map(c => ({ ...c })) })

/** `count` scenes from `from`, again, straight after themselves. */
export function duplicate (scenes, from, count = 1) {
  const [a, n] = span(scenes, from, count)
  return insert(scenes, a + n, scenes.slice(a, a + n).map(copyOf))
}

const change = (scenes, i, fn) => scenes.map((s, k) => (k === i ? fn(s) : s))

/**
 * How long scene i stays. Its cues keep their times: one past the new end is not played (the
 * player calls a scene's cues off when the scene goes) and comes back if the scene is made longer.
 */
export function setDur (scenes, i, dur, min = 0.1) {
  return change(scenes, i, s => ({ ...s, dur: Math.max(min, Math.round(dur * 1000) / 1000) }))
}

/**
 * Scene i made two at `at` seconds in: the same scene twice, the first staying `at`, the second
 * the rest, each with the cues that fall in it. (Played, the second half starts the sketch again:
 * a split is for putting something between, or for giving the halves different sketches.)
 * `mark` and `key` stay with the first half.
 */
export function split (scenes, i, at, def = DEF) {
  const s = scenes[i]
  if (!s) return scenes.slice()
  const len = lengthOf(s, def)
  if (!(at > 0 && at < len)) return scenes.slice()
  const cues = s.cues || []
  const first = { ...s, dur: round(at), cues: cues.filter(c => c.at < at).map(c => ({ ...c })) }
  const second = { ...s, dur: round(len - at), mark: false, key: false, cues: cues.filter(c => c.at >= at).map(c => ({ ...c, at: round(c.at - at) })) }
  return [...scenes.slice(0, i), first, second, ...scenes.slice(i + 1)]
}

const round = t => Math.round(t * 1000) / 1000
const sorted = cues => cues.slice().sort((a, b) => a.at - b.at)

/** Cue k of scene i, at another time (never before the scene comes up). Returns the list and where the cue now stands: { scenes, k }. */
export function moveCue (scenes, i, k, at) {
  const s = scenes[i]
  if (!s || !s.cues || !s.cues[k]) return { scenes: scenes.slice(), k }
  const moved = { ...s.cues[k], at: Math.max(0, round(at)) }
  const cues = sorted(s.cues.map((c, j) => (j === k ? moved : c)))
  return { scenes: change(scenes, i, x => ({ ...x, cues })), k: cues.indexOf(moved) }
}

export function removeCue (scenes, i, k) {
  return change(scenes, i, s => ({ ...s, cues: (s.cues || []).filter((c, j) => j !== k) }))
}

/** A cue added to scene i: `cue` is { at, ... }. */
export function addCue (scenes, i, cue) {
  return change(scenes, i, s => ({ ...s, cues: sorted([...(s.cues || []), { ...cue, at: Math.max(0, round(cue.at)) }]) }))
}

/** A flag of scene i (`mark`, `key`) turned over. */
/** Scene i as `fn(scene)` gives it (a host's own field, one the strip does not know). The same list when nothing changed. */
export function patch (scenes, i, fn) {
  const s = scenes[i]
  if (!s) return scenes
  const next = fn(s)
  return next && next !== s ? change(scenes, i, () => next) : scenes
}

export function toggle (scenes, i, flag) {
  return change(scenes, i, s => ({ ...s, [flag]: !s[flag] }))
}
