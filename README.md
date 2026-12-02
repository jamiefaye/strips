# strips

Time series strips on a shared timeline: a model with edit operations and a canvas view.
Plain JavaScript, no framework, no dependencies.

- `src/series.js` is the model: points in absolute time, conversion to and from flat
  gap/value pairs, and the edits (trim, cut, fill, offset, shift, thin). Pure, no DOM.
- `src/timeline.js` is the view: `createTimeline(container, options)` draws the strips on one
  time axis in a container the host owns, with a ruler the host supplies (seconds or beats).
  It reports each edit to the host, which owns the data and the undo.

```js
import { createTimeline, fromPairs, secondsRuler } from 'strips'

const tl = createTimeline(document.getElementById('graph'), {
  ruler: secondsRuler(),
  onEdit: ({ label, tracks, before }) => { /* store tracks; keep `before` for undo */ },
})
tl.setTracks([{ id: 'freq', label: 'osc frequency', points: fromPairs([0, 10, 0.8, 14, 0.2, 15.3]) }])
```

`npm test` runs the model's tests. `dev/demo.html` is a scratch page (serve the folder with any
static server).

Licence: AGPL-3.0, as hydra-synth.
