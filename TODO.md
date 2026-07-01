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

- **Back/Forward UI** — shipped via the context menu (Alt+ArrowLeft /
  Alt+ArrowRight and the menu items themselves). A dedicated toolbar
  button pair is not planned.
- **Context-menu integration** — shipped. The menu's Back / Forward /
  Reload items toggle in lockstep with the ReloadButton off
  `mapml:historychanged`.
- **Projection changes** are stored in the entry but not yet acted on by
  `reload()` (it only applies center + zoom). When projection-switch
  support lands, `reload()` should also restore the projection.
- **Initial-view drift** — the captured initial entry is whatever the
  map's center/zoom is at the `load` event. If the page sets `lat`/`lon`/
  `zoom` *after* connect, the "initial" entry will be from before that
  change. Acceptable for v1.


## ContextMenu / LayerContextMenu  *(done first-pass; gaps below)*

Two menu owners share the `.mapml-contextmenu` shell CSS:

- **Map-level** menu ([src/controls/ContextMenu.ts](src/controls/ContextMenu.ts))
  — shown by right-clicking the map canvas or via Shift+F10 / ContextMenu.
  Items: Back / Forward / Reload / (View | Exit) fullscreen / Toggle Controls.
  Map-wide shortcuts (Alt+ArrowLeft/Right, Ctrl+R) work whether or not the
  menu is open; single-letter shortcuts (F, T) only work while the menu is
  open, matching MapML.js.
- **Layer & Extent** menus ([src/controls/LayerContextMenu.ts](src/controls/LayerContextMenu.ts))
  — shown by right-clicking a `fieldset.mapml-layer-item` (`.mapml-layer-menu`)
  or `fieldset.mapml-layer-extent` (`.mapml-extent-menu`). Items:
  Zoom To Layer/Sub-layer (Z), Copy Layer/Sub-layer (L).

Sources of truth:
- [tests/context-menu.spec.ts](tests/context-menu.spec.ts) — 14 tests.
- [tests/layer-context-menu.spec.ts](tests/layer-context-menu.spec.ts) — 9 tests.
- [demo/layer-context-menu.html](demo/layer-context-menu.html) — fixture with
  `<map-meta name="extent"|"zoom">` so Zoom-To is verifiable end-to-end
  for OSMTILE.
- Reference: `../MapML.js/src/mapml/handlers/ContextMenu.js`.

### Remaining gaps

- **Copy submenu** (map / extent / location) — MapML.js opens on `C`, with
  three items each writing a serialised representation to the clipboard.
  Ours currently has no Copy item on the map-level menu. Location-in-tcrs
  / tilematrix is blocked on proj4 + the CRS axis tables (`src/core/crs.ts`).
- **Paste** — MapML.js accepts `<map-feature>` / `<map-layer>` / GeoJSON
  from the clipboard and inserts into the viewer. Blocked on `<map-feature>`
  + parser hardening (Phase D / Phase B).
- **View Source** — MapML.js opens a new window with the serialised viewer
  DOM. Small; would land alongside Copy.
- **Debug Toggle** — MapML.js has a `D` shortcut + menu item that toggles
  a debug overlay. Blocked on the debug overlay itself (Phase D).
- **Per-extent Zoom-To fidelity** — `MapExtent.zoomTo()` currently falls
  back to the parent layer's `<map-meta name="extent">`. Once
  `<map-input>` + CRS axis tables land, each extent should derive its own
  bounds from the min/max of its `type="location"` inputs.
- **Layer / Extent Remove item** — MapML.js's per-layer menu also has a
  "Remove Layer" / "Remove Sub-layer" item (in addition to the ✕ button in
  the LayerControl fieldset). Trivial to add if desired.
- **Layer / Extent keyboard-triggered open** — right-click is the only
  entry point today; MapML.js also opens the layer menu via Shift+F10 on
  the layer fieldset. Small addition; wait for the layer-control
  keyboard-nav work.
- **Reload restores projection** — same gap already listed under
  ReloadButton; the menu's Reload item inherits it.


## `controlslist` / `controlsList`  *(done; gaps below)*

`<mapml-viewer>` exposes the same `controlslist` attribute + `controlsList`
DOMTokenList property as MapML.js. Wired into `#installControls` so each
token gates the corresponding install decision — subtractive tokens
(`noreload`, `nofullscreen`, `nozoom`, `nolayer`, `noscale`) skip a
default-on control; additive tokens (`geolocation`, `search`) opt into a
default-off control. Matches MapML.js exactly so authors can copy pages
across renderers.

Sources of truth:
- Token-list wrapper: [src/core/controlsList.ts](src/core/controlsList.ts)
- Wiring: `#installControls` / `#uninstallControls` / getter+setter in
  [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts).
- Tests: [tests/controls-list.spec.ts](tests/controls-list.spec.ts) (8
  tests).
- Reference: `../MapML.js/src/mapml/utils/DOMTokenList.js` +
  the `_controlsList` / `_showControls` machinery in
  `../MapML.js/src/mapml-viewer.js`.

### Remaining gaps

- **`search` token no-ops with a one-shot warning** — SearchButton is not
  implemented yet. The token is accepted (round-trips the attribute) but
  emits `console.warn('… search UI is not yet implemented')` on install.
  Remove the warning when SearchButton lands.
- **`controlsList` on `web-map`** — MapML.js also exposes this on the
  legacy `<web-map>` element. We ship `<mapml-viewer>` only, so N/A.


## Attribution control — *sacred*  *(done; gaps below)*

Attribution is installed unconditionally on `connectedCallback` — the
`controls` attribute and every `controlslist` token are ignored. Removing
`controls` at runtime leaves attribution in place. Matches MapML.js's
`toggleableAttributionControl: true` + `Map.addInitHook` policy: a
developer might forget to include `<map-link rel="license">`, but the
attribution control still shows up to remind them.

Injected content: the Maps4HTML W3C Community and Business Groups icon +
link (via `customAttribution` on our {@link MapmlAttributionControl}
subclass). The subclass forces the prefix left-most (MapLibre's stock
control length-sorts, which would push our long HTML prefix to the
right) and preserves source insertion order — i.e. `<map-layer>` DOM
order — for the rest. It also bypasses MapLibre's `DOM.sanitize`, which
strips `src` attributes containing `data:` URLs and would otherwise
break the inlined W3C-CG badge (renders as a broken image). Inputs are
trusted: the prefix is a hardcoded constant; `<map-link rel="license">`
title/href values are HTML-escaped in `formatLicenseLink` in
[src/elements/map-link.ts](src/elements/map-link.ts).

Sources of truth:
- `#installAttribution` + `MAPS4HTML_W3CCG_ICON` / `MAPS4HTML_ATTRIBUTION_HTML`
  in [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts).
- Subclass: [src/controls/MapmlAttributionControl.ts](src/controls/MapmlAttributionControl.ts)
  (overrides `_updateAttributions` to force prefix-first, source-order,
  no sanitize).
- Fixtures: [demo/no-controls.html](demo/no-controls.html) (viewer with
  no `controls` attribute; attribution still renders),
  [demo/attribution-order.html](demo/attribution-order.html) (two
  layers with distinguishable licenses; verifies layer-order).
- Tests: [tests/attribution.spec.ts](tests/attribution.spec.ts) (6
  tests: sacred install, prefix + icon `src` decodes, prefix left-most,
  layer order, survives `removeAttribute('controls')`, unaffected by
  `controlslist` tokens).
- Reference: `../MapML.js/src/mapml/control/AttributionButton.js` and
  the `Map.mergeOptions({attributionControl: false, toggleableAttributionControl: true})`
  init hook.

### Remaining gaps

- **Keyboard shortcuts dialog link** — MapML.js's `AttributionButton`
  also injects a `<dialog class="shortcuts-dialog">` with the localised
  `kbdShortcuts` / `kbdMovement` tables and an opener link in the
  attribution popover. Not ported yet; awaits localisation work
  (`mapEl.locale.*` is currently hardcoded English throughout).
- **Ukraine flag + Leaflet link** — MapML.js's prefix also includes a
  Ukraine flag and the Leaflet "made with" link. Intentionally omitted:
  MapLibre isn't Leaflet, and the flag is an author-level choice, not a
  library concern. Authors can add either via `<map-link rel="license">`.
- **Sanitize bypass carries responsibility** — because we set
  `innerHTML` directly, any future path that lets author-supplied HTML
  reach `source.attribution` must escape at the source. Today the only
  such path is `formatLicenseLink` in `map-link.ts`, and it escapes.


## `view` attribute — flat / globe / perspective  *(design; not started)*

MapLibre GL JS supports globe and perspective rendering modes over a
Mercator tile pyramid. We want to expose that via a new **viewer-level
`view` attribute**, orthogonal to `projection` so that PCRS semantics
stay intact.

### Vocabulary

- `view="map"` — 2D flat rendering (**default when absent**, so existing
  pages keep working unchanged — progressive enhancement).
- `view="globe"` — MapLibre globe mode.
- `view="perspective"` — pitched 3D view (still flat Mercator, tilt only).

Absent `view` **must** behave identically to today. Swapping in a
MapML-MapLibre viewer for a MapML.js viewer on an existing OSMTILE page
should be a drop-in.

### Constraints

- `view="globe"` is only valid with `projection="OSMTILE"`. Any other
  projection (`CBMTILE`, `WGS84`, `APSTILE`) combined with
  `view="globe"` is an **error** (console warn + refuse to enable globe
  mode; keep rendering flat). WGS84-on-globe *may* be revisited later —
  it could be useful for polar work — but is out of scope for the first
  pass.
- `view="perspective"` should be permissive across projections that
  MapLibre supports flat (i.e. OSMTILE for now; other projections stay
  flat until proj4 + CRS axis tables land).
- PCRS coords in `<map-meta name="extent">`, `<map-link rel="tile">`
  templates, `layer.extent`, etc. continue to speak the declared
  `projection`'s PCRS. `view` is a **rendering hint only** — it never
  changes how markup is authored or interpreted.

### Sub-tasks

- Attribute + observedAttribute wiring on `<mapml-viewer>`; validate the
  projection/view combination in `attributeChangedCallback`.
- Apply on `load`: call `renderer.setProjection({type: 'globe'})` /
  `renderer.setPitch(...)` / plain 2D per attribute value.
- New **ViewControl** (or a submenu in the ContextMenu) that toggles
  between the valid values for the current projection. Disabled entries
  for globe when projection ≠ OSMTILE.
- Tests: fixture `demo/view-modes.html`; spec asserts default = flat, that
  `view="globe"` flips MapLibre's projection and that OSMTILE tiles still
  load, that non-OSMTILE + globe warns and stays flat, that the control
  toggles.
- History-ring interaction: `view` changes should probably **not** push
  a history entry (view is a UI mode, not a location). Confirm during
  implementation.
- Update `MapmlViewer.reload()` to also restore `view` alongside centre/
  zoom (once the ReloadButton "restores projection" gap is also
  addressed).

Reference for MapLibre side:
- `renderer.setProjection({type: 'globe' | 'mercator'})`
- `renderer.setPitch(deg)` / `renderer.setBearing(deg)` for perspective.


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

