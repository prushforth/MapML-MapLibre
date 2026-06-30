# MapML-MapLibre TODO

Outstanding work items. Cross-references into the parent MapML.js workspace
use absolute-ish paths so they can be opened from this repo's workspace.

For the upstream test-suite mapping (which MapML.js tests are covered,
deferred, or out of scope) see [tests-migration.md](tests-migration.md).

## LayerControl — markup port from MapML.js  *(done; gaps below)*

The DOM produced by [src/controls/LayerControl.ts](src/controls/LayerControl.ts)
now matches MapML.js: `<fieldset class="mapml-layer-item">` per
`<map-layer>` with `mapml-layer-item-properties` (toggle + remove/settings
buttons) and `mapml-layer-item-settings` (opacity `<details>` and grouped
extents fieldset). Each `<map-extent>` produces its own
`<fieldset class="mapml-layer-extent">` via the same per-element method.

Sources of truth:
- `MapLayer.getLayerControlHTML()` in [src/elements/map-layer.ts](src/elements/map-layer.ts)
- `MapExtent.getLayerControlHTML()` in [src/elements/map-extent.ts](src/elements/map-extent.ts)
- Shared DOM helpers in [src/controls/layerControlDom.ts](src/controls/layerControlDom.ts)
- Cherry-picked CSS in [src/controls/layerControl.css.ts](src/controls/layerControl.css.ts)
- Reference: `../MapML.js/src/mapml/elementSupport/layers/createLayerControlForLayer.js`
  and `../MapML.js/src/mapml/elementSupport/extents/createLayerControlForExtent.js`

### Remaining gaps (track here, no separate items)

- **Drag-to-reorder** of fieldsets — the bulk of the original
  `createLayerControl*` JS handles touch/mouse drag, swap, and z-index
  shuffling of `<map-layer>` / `<map-extent>` elements. Not ported.
  Smoke test asserts presence of the fieldsets but not reorder behaviour.
- **`<map-link rel="style"|"self style">`** — `getAlternateStyles()` builds
  a radio-button group inside the settings panel. No `<map-style>` /
  alternate-style support yet.
- **`<map-select>`** — each extent's `<map-select>` produces a
  `<details>` in the settings panel. No `<map-select>` element yet.
- **Localisation** — MapML.js reads `mapEl.locale.lmRemoveLayer` /
  `lcOpacity` / `lmLayerSettings`. We use hardcoded English strings.
- **Legend link** — when a layer has `_legendUrl`, the name span wraps an
  `<a target="_blank">`. We always render plain text.
- **Opacity blend** — `MapLayer.setOpacity()` overwrites per-extent opacity
  rather than multiplying. Fine for v1; revisit if both sliders are
  exposed simultaneously.
- **`<map-extent>` `units` attribute change** doesn't currently rebuild
  the link layers (only `checked` / `hidden` are wired). Authors
  typically don't mutate `units` post-connect, but it would be nicer to
  handle it the same way `<map-link>` already does.

## ReloadButton / navigation history  *(done; gaps below)*

[src/controls/ReloadButton.ts](src/controls/ReloadButton.ts) is wired to
the viewer's bounded history ring. The viewer captures center/zoom on the
first `moveend` after `load` and on every subsequent `moveend`, with a
`#traversalCall` skip counter so programmatic `reload()`/`back()`/
`forward()` jumps don't push duplicate entries. Ring is capped at
`MapmlViewer.HISTORY_LIMIT = 64`. The button toggles `aria-disabled`
from `mapml:historychanged`; click calls `viewer.reload()` and focuses
the canvas.

Sources of truth:
- History ring + `reload()`/`back()`/`forward()` in
  [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts)
- Button + glyph CSS in
  [src/controls/ReloadButton.ts](src/controls/ReloadButton.ts) and
  [src/controls/reloadButton.css.ts](src/controls/reloadButton.css.ts)
- Reference: `../MapML.js/src/mapml/control/ReloadButton.js` and
  the `_history` / `reload` machinery in
  `../MapML.js/src/mapml-viewer.js`.

### Remaining gaps

- **Back/Forward UI** — `MapmlViewer.back()` / `forward()` exist but
  there's no exposed control yet. MapML.js exposes them via the context
  menu; we'll likely surface them through the same when the context menu
  port lands.
- **Context-menu integration** — MapML.js toggles `Back` / `Forward` /
  `Reload` context-menu items in lockstep with the button. Out of scope
  until the context menu itself is ported.
- **Projection changes** are stored in the entry but not yet acted on by
  `reload()` (it only applies center + zoom). When projection-switch
  support lands, `reload()` should also restore the projection.
- **Initial-view drift** — the captured initial entry is whatever the
  map's center/zoom is at the `load` event. If the page sets `lat`/`lon`/
  `zoom` *after* connect, the "initial" entry will be from before that
  change. Acceptable for v1.


## Out-of-scope reminders (already noted in the porting plan)

These are *not* immediate but worth keeping in view:

- `<map-meta>`, `<map-style>`, `<map-caption>`, `<map-a>`, `<map-select>` elements.
- `rel="alternate"` projection negotiation.
- Non-OSMTILE `<map-input>` axis/unit combinations (needs `proj4` + the
  CRS axis tables in `../MapML.js/src/mapml/GlobalM.js`).
- `<map-link rel="features|image|query|style|stylesheet">`.
- `<map-feature>` → GeoJSON + focus-proxy a11y overlay.
- `SearchButton` (`../MapML.js/src/mapml/control/SearchButton.js`).
- Pulling the MapML core (parser, template engine, CRS metadata) out of
  this repo into a `@mapml/core` package shared with MapML.js (plan Phase B).

