# MapML-MapLibre TODO

Outstanding work items. Cross-references into the parent MapML.js workspace
use absolute-ish paths so they can be opened from this repo's workspace.

For the upstream test-suite mapping (which MapML.js tests are covered,
deferred, or out of scope) see [tests-migration.md](tests-migration.md).

> **Note on this file.** The "done; gaps below" sections have grown into
> long implementation summaries that duplicate what the source docblocks
> (and `tests-migration.md`) already record. If it becomes noisy again,
> options worth considering:
>
> 1. Track remaining work as GitHub issues / a Milestone, and keep
>    TODO.md as a *pointer* to that board plus the "standing rules"
>    section only.
> 2. Move each `done; gaps below` block's implementation notes into the
>    corresponding source-file docblock (already the primary source of
>    truth), and shrink TODO.md to just the gap bullets.
> 3. Split into `TODO.md` (remaining work only, short) + a separate
>    `docs/behaviours.md` for the cross-implementation-parity inventory
>    now at the bottom of this file.
>
> Left in place for now — flag when either lands.

## Remote + inline authoring parity — a standing rule

`<map-layer src="…">` is now a supported feature. Every new
feature landed from here on **MUST work equivalently in both
authoring modes** — inline light-DOM children of `<map-layer>`,
*and* the same children grafted into the layer's shadow root from
a fetched MapML document.

Practical rules (full detail in
[.github/BEHAVIOURS.md](.github/BEHAVIOURS.md#remote--inline-parity--a-standing-invariant)):

- Walk `layer.contentRoot`, never `layer.children`, when
  iterating a `<map-layer>`'s MapML descendants.
- Use `shadowCrossingClosest` / `shadowCrossingClosestByTag`
  ([src/core/shadow.ts](src/core/shadow.ts)), never
  `Element.closest()`, for parent lookups from a descendant of a
  potentially-remote `<map-layer>`.
- Route relative `tref` / `href` construction through
  `MapLink.#getBaseUrl()` / `#resolveAgainstBase()` so URLs in a
  remote doc resolve against the doc's URL, not the host page.
- Add a Playwright smoke covering the remote-DOM path to
  [tests/remote-layer.spec.ts](tests/remote-layer.spec.ts) when
  the feature is user-observable through a `<map-layer src>`.
- Deferred inline-only pieces go on row Rm.15 in BEHAVIOURS.md;
  don't ship silent parity gaps.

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

- **Drag-to-reorder** — *done*. Both layers and sub-layers are draggable
  from the toggle-label surface of their fieldset. The drop handler
  rewrites `<map-layer>` / `<map-extent>` DOM order in the viewer's
  light DOM (guarded by a `data-moving` attribute so connect/disconnect
  callbacks no-op and renderer state survives the move) and re-stacks
  the MapLibre layers via `renderer.moveLayer` so DOM order = z-order.
  Shared helper: [src/controls/layerControlDrag.ts](src/controls/layerControlDrag.ts).
  Viewer entry points: `MapmlViewer.applyLayerReorder(newOrder)` and
  `MapmlViewer.applyExtentReorder(owningLayer, newOrder)`. Tests:
  [tests/layer-reorder.spec.ts](tests/layer-reorder.spec.ts) (3 tests
  covering both scopes plus a mouse-driven drag over the shadow DOM).
  Reference: `../MapML.js/src/mapml/elementSupport/layers/createLayerControlForLayer.js`
  and `../MapML.js/src/mapml/elementSupport/extents/createLayerControlForExtent.js`.
- **`<map-link rel="style"|"self style">`** — *done*. Layers whose
  content advertises two or more style-relation links now surface a
  `<details class="mapml-layer-item-style mapml-control-layers">`
  radio group in the settings panel. Selecting an alternate radio
  dispatches `changestyle` on the `<map-layer>`, which rewrites `src`
  and re-fetches. Sources: `MapLink.#applyStyle` +
  `MapLink.getLayerControlOption()` in
  [src/elements/map-link.ts](src/elements/map-link.ts); aggregation
  in `MapLayer.getLayerControlHTML` +
  `#handleChangeStyle` in [src/elements/map-layer.ts](src/elements/map-layer.ts).
  Locale key: `lmStyle` (`"Style"`). Fixture:
  [demo/map-link-style.html](demo/map-link-style.html); tests:
  [tests/map-link-style.spec.ts](tests/map-link-style.spec.ts).
- **`<map-select>`** — *done*. Shipped as
  [src/elements/map-select.ts](src/elements/map-select.ts) with the
  `<details>`-in-settings-panel rendering, wired to
  `<map-link rel="features">` via `MapExtent.refreshLinks`. Tests:
  [tests/map-select.spec.ts](tests/map-select.spec.ts).
- **Localisation** — done for this control (see the dedicated
  [Localisation](#localisation-mapmljs-parity-done-gaps-below) section
  below for the whole picture).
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
  button pair is a potential extension to go alongside the reload button.
- **Context-menu integration** — shipped. The menu's Back / Forward /
  Reload items toggle in lockstep with the ReloadButton off
  `mapml:historychanged`.
- **Projection changes are captured but not restored on reload** —
  N/A while MapML-MapLibre only ships OSMTILE. The history entry
  carries a `projection` field so there's nothing meaningful to
  restore across a single-projection viewer. Revisit alongside
  `view="globe"` / `view="perspective"` etc  — at that point `reload()` should restore projection AND view along  with centre / zoom + pitch or whatever attribute values relate to the view.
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
- [tests/context-menu.spec.ts](tests/context-menu.spec.ts) — 26 tests.
- [tests/layer-context-menu.spec.ts](tests/layer-context-menu.spec.ts) — 9 tests.
- [demo/layer-context-menu.html](demo/layer-context-menu.html) — fixture with
  `<map-meta name="extent"|"zoom">` so Zoom-To is verifiable end-to-end
  for OSMTILE.
- Reference: `../MapML.js/src/mapml/handlers/ContextMenu.js`.

### Remaining gaps

- **Copy submenu** — *done*. `Copy` opens a Map / Extent / Location
  popup (mounted as a sibling of the main menu in the shadow root)
  matching MapML.js's `.mapml-submenu` shape and item order. Each
  submenu item reads `M.options.defaultExtCoor` /
  `defaultLocCoor` at click time, so page authors can override the
  serialisation CS at runtime the same way MapML.js supports. The
  serializers live in
  [src/controls/contextMenuCopyPaste.ts](src/controls/contextMenuCopyPaste.ts)
  and write the clipboard via `navigator.clipboard.writeText`. GCRS /
  PCRS / TCRS / TILEMATRIX are wired for OSMTILE with closed-form
  transforms; non-OSMTILE + `map` / `tile` variants ship placeholder
  text (`(not implemented yet)`) matching MapML.js's own placeholder
  output, so string-diff tests round-trip.
- **Paste** — *done*. `Paste` (P) consumes `navigator.clipboard.readText()`
  and dispatches via
  [`pasteToViewer`](src/controls/contextMenuCopyPaste.ts). Supported
  shapes: `<map-layer>…</map-layer>` (appended verbatim),
  `<map-feature>…</map-feature>` (wrapped in a `<map-layer
  label="{dfPastedLayer}" checked>` with a `<map-meta
  name="projection">` recording the paste-time projection), an
  absolute URL (appended as `<map-layer src="…">`), and
  **GeoJSON** JSON (Feature / FeatureCollection / Geometry). GeoJSON
  routes through [`MapmlViewer.geojson2mapml`](src/elements/mapml-viewer.ts)
  → [`geojson2mapml`](src/core/geojson2mapml.ts), producing a
  `<map-layer>` with the same `[extent, projection, cs]` `<map-meta>`
  scaffold + one `<map-feature>` per input feature that MapML.js emits.
  The default `<map-properties>` table headers are localized via new
  `popupPropName` / `popupPropValue` locale keys. The
  connect-race that briefly flagged a freshly pasted `<map-layer>` as
  `disabled` is fixed: `<map-link>` now cascades a `validateDisabled`
  through the parent extent + layer after `#apply()` succeeds, and the
  extent's own `#validateDisabled` re-tallies the owning layer when
  its state flips (regression covered by the "pasted `<map-layer>` is
  enabled in the layer control" spec).
- **View Source** — *done*. Shipped as the last item in the
  map-level context menu (`V` shortcut), matching MapML.js's `cmViewSource`
  slot. Calls [`MapmlViewer.viewSource()`](src/elements/mapml-viewer.ts),
  which opens a new tab loading a `blob:` URL. Content is a
  pretty-printed rendering of the viewer's markup via
  [src/core/prettyPrintMapml.ts](src/core/prettyPrintMapml.ts) —
  MapML-MapLibre extension over MapML.js's raw `outerHTML` dump, so
  the tab shows an indented tree instead of a single long line. The
  source is snapshotted in `connectedCallback` (matches MapML.js's
  `this._source = this.outerHTML`) so runtime pastes / drag-drop
  don't drift the tab's contents away from the author's original
  markup.
- **Debug Toggle** — shipped as a disabled `toggle-debug` menu item with
  its localized label + `D` shortcut. Enable it when the debug overlay
  itself lands (Phase D).
- **URL paste — content-type sniff** — today URL paste always
  assumes MapML. MapML.js additionally `fetch`es the URL, inspects
  `Content-Type` (`application/json` / `application/geo+json`), and
  routes GeoJSON URLs through `geojson2mapml` too. Small follow-up now
  that the JSON branch is wired — the same helper handles both
  paths.
- **Copy → Location for non-OSMTILE + `map`/`tile` variants** —
  OSMTILE ships closed-form transforms for `gcrs` / `pcrs` / `tcrs` /
  `tilematrix`. Non-OSMTILE projections and the `map` / `tile` /
  `tilematrix` variants currently emit MapML.js's own "not implemented
  yet" placeholder text (matches upstream byte-for-byte, so string
  diff tests still pass) with the click stored as GCRS inside
  `<map-geometry>`. Real values want proj4 + the per-projection CRS
  tables — see the `proj4 + non-OSMTILE CRS tables` note at the
  bottom of `tests-migration.md`.
- **Copy submenu keyboard: reveal on hover into ArrowUp/Down** — mouse
  hover on the Copy item opens the submenu with focus staying on the
  main menu (matches MapML.js). Arrow-down inside the main menu does
  *not* automatically pull focus into the submenu; you have to press
  `ArrowRight` (or `C`, or `Enter`) explicitly. MapML.js's `_onKeyDown`
  cycles focus into the submenu on ArrowDown when the submenu is open.
  Nice-to-have polish; ports easily once we decide it's worth the
  extra edge-case handling around submenu-closing when arrow-down
  reaches the end.
- **Per-extent Zoom-To fidelity** — *done*. `MapExtent.zoomTo()` now
  derives its own `{ bounds, zoom }` via
  [src/core/crs.ts](src/core/crs.ts) +
  [src/core/inputBounds.ts](src/core/inputBounds.ts) (OSMTILE closed
  form; GCRS + PCRS + TILEMATRIX `<map-input>` axes supported).
  Fallback chain: extent's own inputs / meta → parent layer's meta →
  parent layer's `zoomTo()` if nothing derivable.
  See [tests/extent-derivation.spec.ts](tests/extent-derivation.spec.ts).
- **Layer / Extent Remove item** — MapML.js's per-layer menu also has a
  "Remove Layer" / "Remove Sub-layer" item (in addition to the ✕ button in
  the LayerControl fieldset). Trivial to add if desired.
- **Layer / Extent keyboard-triggered open** — right-click is the only
  entry point today; MapML.js also opens the layer menu via Shift+F10 on
  the layer fieldset. Small addition; wait for the layer-control
  keyboard-nav work.
- **Reload restores projection** — same "N/A while single-projection"
  as under ReloadButton; the menu's Reload item inherits it.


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

- **Keyboard shortcuts dialog link** — captured in the
  [Localisation](#localisation--mapmljs-parity--done-gaps-below) section
  below (the whole thing is a localised popup, so tracking it there).
- **Ukraine flag + Leaflet link** — MapML.js's prefix also includes a
  Ukraine flag and the Leaflet "made with" link. Intentionally omitted:
  MapLibre isn't Leaflet, and the flag is an author-level choice, not a
  library concern. Authors can add either via `<map-link rel="license">`.
- **Sanitize bypass carries responsibility** — because we set
  `innerHTML` directly, any future path that lets author-supplied HTML
  reach `source.attribution` must escape at the source. Today the only
  such path is `formatLicenseLink` in `map-link.ts`, and it escapes.


## `<map-caption>` → viewer `aria-label`  *(done; gaps below)*

The `<map-caption>` element ships as a bare tag
([src/elements/map-caption.ts](src/elements/map-caption.ts)) — no
per-element observer, no side effects. All logic lives on the viewer
in [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts):
`#installCaptionObserver` mounts one `MutationObserver` on the viewer
subtree (`childList` + `subtree` + `characterData`) that calls
`#syncCaptionAriaLabel` on any mutation.

Rules, mirroring MapML.js's `mapCaptionObserver` +
`HTMLMapCaptionElement`:

- Adopt the first `<map-caption>` descendant only when `aria-label`
  is absent — never clobber an author-set value.
- Once adopted, keep aria-label in sync with the caption's
  `textContent`.
- Lock onto the caption **element identity** (not the text): if the
  tracked caption is removed, clear aria-label rather than falling
  through to a sibling caption.
- If the author sets aria-label out from under us, release
  management for good.

Sources of truth:
- Element: [src/elements/map-caption.ts](src/elements/map-caption.ts)
- Observer + sync: `#installCaptionObserver` / `#syncCaptionAriaLabel`
  in [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts)
- Fixtures: [demo/map-caption.html](demo/map-caption.html),
  [demo/map-caption-author-label.html](demo/map-caption-author-label.html)
- Tests: [tests/map-caption.spec.ts](tests/map-caption.spec.ts) —
  7 tests porting MapML.js's
  `test/e2e/mapml-viewer/mapml-viewerCaption.test.js`.

### Remaining gaps

- **`<map-caption>` inside `<map-layer>` → layer name in LayerControl**
  — MapML.js uses a nested `<map-caption>` as a fallback for the
  layer's control label when no `label` attribute is present.
  We currently only fall back to the localised `dfLayer`. Small
  addition when we revisit LayerControl labels.
- **Screen-reader announcement of the aria-label change** — swapping
  aria-label on the viewer while an AT is focused there doesn't
  reliably re-announce. Same limitation MapML.js has; would need an
  `aria-live` region for a fix. Track under the wider a11y-announce
  work.


## Localisation — MapML.js parity  *(done; gaps below)*

Full MapML.js localisation model ported.

**Model** (mirrors MapML.js's `_setLocale` in `src/mapml-viewer.js` +
`GlobalM.js`):

- Five bundles are frozen at module load and exposed on the `M`
  singleton (`M.options.localeEn` / `localeFr` / `localeJa` / `localeSv` /
  `localeUk`). MapML.js only bundles `localeEn` + `localeFr`; we ship
  more, but the shape is identical.
- `M.options.locale` starts as the bundle that best matches
  `navigator.language`, defaulting to English. Overridable at load time
  by a `<map-options>` element in `<head>` whose `innerHTML` is a JSON
  object with a `locale` field — same `Object.assign(M.options, …)`
  semantics MapML.js uses.
- Per-viewer, `getViewerLocale(viewer)` matches the viewer against the
  CSS `:lang()` selector for every bundled tag and falls through to
  `M.options.locale` when no bundled tag matches — `<html lang="…">`
  and `lang="browser-language"` both work as in MapML.js.
- `window.M` is attached as a compatibility escape hatch so pages that
  inspect `M.options.locale` from author JS keep working.

**Localised surfaces**:

- Custom controls read `viewer.locale` at install time:
  - Context menu / LayerContextMenu items + shortcut hints
  - LayerControl fieldset button titles, opacity summary
  - ReloadButton title + aria-label
  - `<map-layer>.label` default → `dfLayer`
  - `<map-extent>.label` default → `dfExtent`
- MapLibre-native controls get their strings via MapLibre's own
  `locale` MapOption at Map construction (see `mapmlLocaleToMapLibre`
  in [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts)):
  - `NavigationControl.ZoomIn` / `.ZoomOut` → `btnZoomIn` / `btnZoomOut`
  - `FullscreenControl.Enter` / `.Exit` → `btnFullScreen` / `btnExitFullScreen`
  - `AttributionControl.ToggleAttribution` → `btnAttribution`
  - `GeolocateControl.FindMyLocation` → `btnLocTrackOff` (initial state)
- [MapmlGeolocateControl](src/controls/MapmlGeolocateControl.ts)
  installs a `MutationObserver` on the geolocate button and flips
  `title`/`aria-label` between `btnLocTrackOff` / `btnLocTrackOn` /
  `btnLocTrackLastKnown` as MapLibre changes the button's state
  classes — same three-state contract as MapML.js's `GeolocationButton`.
  It also subscribes to MapLibre's `geolocate` /
  `trackuserlocationend` events to:
  - label the `.maplibregl-user-location-dot` (`title` +
    `aria-label`) with `btnMyLocTrackOn` (ACTIVE_LOCK) or
    `btnMyLastKnownLocTrackOn` (BACKGROUND);
  - mount a permanent `maplibregl.Popup`
    (`.mapml-user-location-popup`, `closeButton: false`,
    `closeOnClick/Move: false`, `focusAfterOpen: false`) pinned to
    the current location fix while tracking is active — same
    visible-label semantics MapML.js gets for free from Leaflet's
    `bindTooltip(text, { permanent: true })`;
  - mark the dot as a keyboard tab stop (`tabindex="0"` +
    `role="img"`) so Tab out of the map canvas focuses the dot
    before reaching the top-left controls — matches the natural tab
    order Leaflet Markers give MapML.js (`keyboard: true` default).

**Tests**: [tests/i18n.spec.ts](tests/i18n.spec.ts) ports each block of
MapML.js's `test/e2e/mapml-viewer/localization.test.js`, adapted to our
control set (Tests 1–4 + 6, plus a `<html lang>` inheritance case and
an M-options invariants block). Coverage across en / fr / uk on
[demo/i18n.html](demo/i18n.html), plus a runtime `<map-options>` override
on [demo/i18n-options.html](demo/i18n-options.html).

### Remaining gaps

- **Attribution keyboard-shortcuts dialog** — MapML.js's
  `AttributionButton` injects a `<dialog class="shortcuts-dialog">` with
  the `kbdShortcuts` / `kbdMovement` tables plus an opener link in the
  attribution popover. Not ported yet. When it lands, extend `Locale`
  with `kbdShortcuts`, `kbdMovement`, `kbd*` (all already in the
  vendored `mapml-extension` bundle) and consume them.
- **Search UI strings** (`btnSearch` / `searchPlaceholder` /
  `btnSearchClose`) — blocked on `SearchButton` port; already accepted
  as a `controlslist` token with a one-shot warning.
- **Geolocate: visible last-known tooltip** — for the BACKGROUND
  state, MapML.js/Leaflet still shows a hover-only tooltip; we set
  `title` + `aria-label` on the dot (both hover + AT visible) but
  don't render an on-map label. Add a second `maplibregl.Popup`
  variant for BACKGROUND if we want full visual parity there too.
- **Geolocate: user-location marker as a proper `FeatureIndex`
  member** — our dot is `tabindex="0"` so it sits between the
  canvas and the controls, but it isn't integrated with the
  MapML.js-style `FeatureFocusIndex` (arrow-key navigation through
  the map's focusable features). The FeatureFocusIndex shipped
  alongside `<map-feature>` (see `src/renderer/FeatureFocusIndex.ts`);
  extending it to enroll the geolocate dot as a virtual entry (so
  arrow keys hop from features to the dot and back) is a follow-up.
- **`MapmlGeolocateControl` observer covers state-transition titles
  only**; MapLibre still owns the initial title (via
  `_getUIString('GeolocateControl.FindMyLocation')`), which we redirect
  through the MapOption. Both paths converge on `btnLocTrackOff`.
- **`<map-a>`** — when this element lands, its DOM-building entry
  point should take a `Locale` in the same style as
  `MapLayer.getLayerControlHTML(locale)` /
  `MapExtent.getLayerControlHTML(locale)`. Nothing in the current
  model resists that.
- **Locale-change reactivity** — like MapML.js, we read locale once at
  install time. Changing a viewer's `lang` after connect (or mutating
  `M.options.locale` at runtime) doesn't relabel already-mounted DOM.
  A rebuild-on-lang-change reactivity story would go here if we ever
  want it.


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


## GeoJSON API — `M.geojson2mapml` + `M.mapml2geojson`  *(done; gaps below)*

Both directions of the GeoJSON API are wired to match MapML.js:

- **`M.geojson2mapml(json, options?)`** and
  **`viewer.geojson2mapml(json, options?)`** — build a `<map-layer>`
  from GeoJSON. Source in [src/core/geojson2mapml.ts](src/core/geojson2mapml.ts).
  Options: `label`, `projection`, `caption`, `properties`,
  `geometryFunction` (same shape as MapML.js).
- **`M.mapml2geojson(layer, options?)`**,
  **`layer.mapml2geojson(options?)`**, and
  **`feature.mapml2geojson(options?)`** — read a `<map-layer>` (or
  `<map-feature>`) back to a plain GeoJSON `FeatureCollection` /
  `Feature`. Source in [src/core/mapml2geojson.ts](src/core/mapml2geojson.ts).
  Options: `propertyFunction`, `transform` (default `true`),
  `projection` override. Handles Point / LineString / Polygon (with
  holes) / MultiPoint / MultiLineString / MultiPolygon /
  GeometryCollection. Unwraps `<map-a>` / `<map-span>` around
  geometries. Reads `<map-meta name="extent">` into `bbox`.

Sources of truth:
- [src/core/geojson2mapml.ts](src/core/geojson2mapml.ts) and
  [src/core/mapml2geojson.ts](src/core/mapml2geojson.ts)
- Global binding site: [src/index.ts](src/index.ts) (`M.geojson2mapml`
  and `M.mapml2geojson` are attached here to avoid a circular import
  between `core/*` and `i18n/locale.ts`).
- Tests:
  - GeoJSON → MapML: 2 paste tests in
    [tests/context-menu.spec.ts](tests/context-menu.spec.ts)
    ("GeoJSON Feature" + "FeatureCollection" branches).
  - MapML → GeoJSON: 12 tests in
    [tests/mapml2geojson.spec.ts](tests/mapml2geojson.spec.ts).
- Reference: `../MapML.js/src/mapml/utils/Util.js#geojson2mapml`,
  `#mapml2geojson`, `#_geometry2geojson`, `#_table2properties`,
  `#_breakArray`, and the entry points in
  `../MapML.js/src/mapml-viewer.js`, `src/layer.js`,
  `src/map-feature.js`.

### Remaining gaps

- **Non-OSMTILE projections** — `pcrs` coordinates are transformed to
  GCRS using the OSMTILE closed-form Web Mercator math. CBMTILE /
  APSTILE / WGS84 will land alongside proj4 + the per-projection CRS
  tables (see `proj4 + non-OSMTILE CRS tables` in `tests-migration.md`).
- **URL paste — content-type sniff** — see the note under
  ContextMenu Paste; the same helper (`viewer.geojson2mapml`) is
  already available, so URL paste just needs a `Content-Type` check.
- **`M.mapml2geojson` doesn't take a `Location` header / URL input** —
  MapML.js's version is `Util.mapml2geojson(element, options)` only;
  no URL branch. We match. Included here for completeness so future
  work doesn't accidentally add scope creep.


## `<map-link rel="image">` — WMS-style per-viewport overlay  *(done; gaps below)*

`<map-link rel="image">` is the WMS-shaped `<map-link>` variant: one
request per viewport, URL rebuilt from a `bbox` / `width` / `height`
template on every `moveend`. Shipped alongside `rel="query"` (which
shares the template-var recognition + viewport-corner math).

Sources of truth:

- Template engine: {@link evaluateImageTemplate} in
  [src/core/template.ts](src/core/template.ts) — recognises
  `type=width` / `type=height` / `type=location position=… axis=…
  units=(pcrs|gcrs)` inputs and substitutes viewport values resolved
  from `<mapml-viewer>.extent`.
- Renderer: `addImageLayer` / `updateImageLayer` on
  {@link MapRenderer} + implementation in
  [src/renderer/MapLibreRenderer.ts](src/renderer/MapLibreRenderer.ts)
  (MapLibre-native `type: "image"` source + `updateImage()`).
- Element wiring: `rel === 'image'` branch of `MapLink.#apply()` in
  [src/elements/map-link.ts](src/elements/map-link.ts) — registers a
  moveend listener that resolves the template + calls
  `updateImageLayer`.
- Fixture: [demo/wms-image.html](demo/wms-image.html) (fake WMS host,
  both PCRS and GCRS variants).
- Reference: `../MapML.js/src/mapml/layers/TemplatedImageLayer.js`
  (Leaflet-managed `<img>` overlay pair; MapLibre gives us
  `type: "image"` as a first-class primitive so we skip most of the
  hand-rolled DOM shuffling).

### Remaining gaps

- **`step` attribute** — MapML.js's `TemplatedImageLayer` honours a
  `step` attribute on `<map-link>` that keeps the same image URL
  across N zoom levels (rescaling the DOM element). MapLibre's
  `type: "image"` raster source stretches for free during pan/zoom
  animations, so today we simply refetch on every `moveend`. Revisit
  if bandwidth-conscious authors ask for it.
- **`rel="query"`** — *done*. Its own section below tracks remaining
  gaps.

## `<map-link rel="query">` — click-driven identify  *(done; gaps below)*

Click on the map \u2192 resolve the tref against the click point + current
view \u2192 fetch the response \u2192 open a popup at the click location.
Ports MapML.js's `<map-link rel="query">` \u2192
`TemplatedFeaturesOrTilesLayer` \u2192 `QueryHandler._query` pipeline
onto MapLibre.

Recognised template variables (superset of `rel="image">`):

- **Cursor-relative** (`rel="query"`-specific):
  - `type="location" units="map" axis="i|j"` \u2192 cursor pixel in the
    viewport (CSS pixels, top-left origin).
  - `type="location" units="tile" axis="i|j"` \u2192 cursor pixel within
    the tile that contains it (0..tileSize-1).
  - `type="location" units="tilematrix" axis="column|row"` (no
    `position`) \u2192 integer tile column/row containing the cursor.
  - `type="location" units="tcrs" axis="x|y"` (no `position`) \u2192
    cursor in tile-pixel space at the current zoom.
  - `type="location" units="pcrs" axis="easting|northing"` (no
    `position`) \u2192 cursor position in projection meters.
  - `type="location" units="gcrs" axis="longitude|latitude"` (no
    `position`) \u2192 cursor position in degrees.
- **Viewport-relative** (shared with `rel="image">`):
  - `type="width"`, `type="height"` \u2192 CSS pixel viewport size.
  - `type="zoom"` \u2192 integer zoom.
  - `type="location" units="pcrs|gcrs" position="top-left|top-right|
    bottom-left|bottom-right" axis="…"` \u2192 viewport corner.
  - `type="hidden"` + `value` \u2192 literal.

The presence of a `position` attribute is what distinguishes the
viewport-corner branch from the cursor branch for `pcrs`/`gcrs`
location inputs.

Response handling (v1):

- `text/html` / `application/xhtml+xml` \u2192 sandboxed
  `<iframe srcdoc>` in the popup (MapML.js-parity;
  `sandbox="allow-same-origin allow-forms"` \u2014 no `allow-scripts`).
- `text/plain` (and anything else) \u2192 escaped `<pre>` in the popup.
- `text/mapml` / `application/vnd.mapml-mime-type` \u2192 placeholder
  popup announcing the fragment path isn't parsed yet (deferred to
  a follow-on slice that materialises the returned `<map-feature>`s).

Sources of truth:

- Template engine: {@link evaluateQueryTemplate} +
  {@link ClickSnapshot} in [src/core/template.ts](src/core/template.ts).
  Layered on top of {@link imageValueFor} so viewport-corner shapes
  fall through without duplication.
- Element wiring: `MapLink.#applyQuery` +
  `MapLink.#fetchAndDisplayQueryResponse` in
  [src/elements/map-link.ts](src/elements/map-link.ts). Registers a
  `click` listener that self-scopes via
  {@link MapLink.isVisible} (same check the extent's disabled-cascade
  uses). {@link buildClickSnapshot} computes every CRS the template
  might reference. {@link renderQueryResponseHtml} sniffs
  Content-Type.
- Renderer surface: new `openContentPopup({ lngLat, properties })`
  on {@link MapRenderer}, implemented in
  [src/renderer/MapLibreRenderer.ts](src/renderer/MapLibreRenderer.ts)
  as a thin wrapper around the existing
  `#openFeatureContentPopupAt` \u2014 same popup DOM, same keyboard
  behaviour, same styling as `<map-feature>` click popups.
- Fixture: [demo/wms-query.html](demo/wms-query.html) (fake WMS
  GetFeatureInfo shape + bare cursor-GCRS shape).
- Response parser: {@link parseQueryResponse} in
  [src/core/queryResponse.ts](src/core/queryResponse.ts). Sniffs
  Content-Type; returns an array of `QueryFeatureProperties` bags
  ready for the popup builder. Server-supplied HTML always routes
  through a sandboxed `<iframe srcdoc>` (`allow-same-origin
  allow-forms`, no `allow-scripts`) \u2014 same isolation boundary
  MapML.js applies.
- Tests: [tests/wms-query.spec.ts](tests/wms-query.spec.ts) (12
  Playwright: 8 baseline + 4 multi-feature) +
  [src/core/queryResponse.test.ts](src/core/queryResponse.test.ts)
  (12 new vitest cases) +
  [src/core/template.test.ts](src/core/template.test.ts) (12 new
  cases from the initial slice).
- Reference: `../MapML.js/src/mapml/handlers/QueryHandler.js` +
  `../MapML.js/src/mapml/layers/TemplatedFeaturesOrTilesLayer.js`.

### Supported response types

- **`text/mapml` / `application/vnd.mapml-mime-type` /
  `application/mapml+xml`** \u2014 parse XML, one popup entry per
  `<map-feature>`. Popup counter shows `1/N`, `<` / `>` nav
  wired.
- **`application/json` / `application/geo+json` /
  `application/geojson`** \u2014 JSON.parse \u2192
  {@link geojson2mapml} \u2192 same per-feature popup entries. Null
  geometries get a Point at the click location before conversion
  (matches MapML.js's WMS GetFeatureInfo fallback).
- **`text/html` / `application/xhtml+xml`** \u2014 single popup entry
  with the body in a sandboxed iframe (`sandbox="allow-same-origin
  allow-forms"`).
- **`text/plain` / anything unrecognised** \u2014 single popup entry
  with the body wrapped in HTML-escaped `<pre>`.
- **Empty response** \u2014 no popup opens (matches MapML.js's
  `features.length > 0` guard).

### Remaining gaps

- **Feature geometry rendering** \u2014 returned features are shown
  in a popup but not rendered as visible highlights on the map.
  MapML.js's `QueryHandler` builds a transient `MapFeatureLayer`
  attached to the query link's owning layer, so the features
  visibly appear (and disappear on popup close). Our GeoJSON path
  goes through `geojson2mapml` which produces the DOM but we
  discard the geometry after extracting properties. Ports
  alongside the fragment-materialisation work.
- **Per-feature centroid \u2192 "Zoom to here" link** \u2014 query popups
  omit the zoom-link today because we don't compute a per-feature
  centroid (only the click point is known). MapML.js zooms to
  the feature's own bbox. Ports when we start walking the
  geometry.
- **Top-queryable-layer disambiguation** \u2014 every rel="query" link
  registers its own click listener today; two overlapping
  queryable layers both fire and both open popups (the last one
  wins visually because the renderer reuses a single popup
  instance). MapML.js's `QueryHandler._getTopQueryableLayer`
  picks the DOM-top layer via `layers[l].queryable()` and
  fires only its templates. Central click coordinator + per-
  layer `queryable()` predicate would port that behaviour.
- **Keyboard-triggered query** \u2014 MapML.js's
  `_queryTopLayerAtMapCenter` maps Enter / Space to a synthetic
  click at the map centre when the map is focused. Not wired
  here; would go alongside the top-queryable-layer coordinator.
- **Query-link attribution** \u2014 `<map-link rel="license">` on a
  layer whose only children are `rel="query"` links doesn't
  surface in the attribution popover today. Query links don't
  add a renderer *layer*, so they don't have a source-attribution
  or layer-metadata slot to hang the license on. Sibling
  `rel="tile"` / `rel="image"` links pick it up, so the common
  "queryable tile + license" shape works; a query-only layer
  needs a separate mechanism (probably a renderer-side set of
  invisible attribution entries kept on the AttributionControl).
- **`_leafletLayer` / feature `_linkEl` back-references** \u2014
  MapML.js stores back-pointers from returned `<map-feature>`s to
  the originating `<map-link>` for later inspection. Ports along
  with the fragment-materialisation path.

## Remote content (`<map-layer src="…">`)  *(done)*

Shipped in Slice B/C. `<map-layer src="…">` fetches, parses
`text/mapml`, and grafts the top-level `<map-head>` / `<map-body>`
children into an attached shadow root. Every DOM walker uses
`contentRoot` and `shadowCrossingClosest*` (see the standing
[remote + inline parity rule](#remote--inline-authoring-parity--a-standing-rule)
above) so inline and remote content behave identically. `rel="alternate"`
projection negotiation is wired.

Sources of truth:
- `MapLayer.#loadRemote` / `#teardownRemote` / `#selectAlternate`
  in [src/elements/map-layer.ts](src/elements/map-layer.ts)
- Shadow-crossing helpers in [src/core/shadow.ts](src/core/shadow.ts)
- Base-URL resolution: `MapLink.#getBaseUrl` /
  `MapLink.#resolveAgainstBase` in
  [src/elements/map-link.ts](src/elements/map-link.ts)
- Tests: [tests/remote-layer.spec.ts](tests/remote-layer.spec.ts)
  (8) + [tests/remote-alternate.spec.ts](tests/remote-alternate.spec.ts)
  (4)

## `<map-link rel="tile">` — WMS-GetMap-per-tile variant  *(done)*

Shipped. The bbox-tref shape — four viewport-corner tilematrix
inputs feeding `bbox={txmin},{tymin},{txmax},{tymax}` per tile — is
recognised by [`evaluateTileTemplate`](src/core/template.ts) and
routes through a `mapmlwmstile://` MapLibre protocol handler that
substitutes each tile's PCRS bbox on demand
([src/renderer/MapLibreRenderer.ts](src/renderer/MapLibreRenderer.ts)).
Fixture: [demo/wms-tile.html](demo/wms-tile.html); tests:
[tests/wms-tile.spec.ts](tests/wms-tile.spec.ts). Non-OSMTILE
projections wait on the broader proj4 + CRS tables unlock.

## Remaining work not covered above

Not blocked, just not started yet. Ordered roughly by "close to
starting" \u2192 "further out".

- **`<map-a>` element** — feature anchor link. Not implemented as a
  custom element; `mapml2geojson` already unwraps `<map-a>` wrappers
  around geometries but nothing renders / navigates them. Close to
  starting.
- **PMTiles support** — `<map-link rel="tile" type="application/pmtiles">`
  + `<map-link rel="stylesheet" type="application/pmtiles+stylesheet">`.
  MapLibre is a first-class PMTiles target: the `pmtiles` npm package
  ships `new Protocol().tile` designed for `maplibregl.addProtocol('pmtiles', …)`,
  so the transport layer ports directly into the same shape as our
  existing `mapmlwmstile://` handler
  ([src/renderer/mapLibreWmsProtocol.ts](src/renderer/mapLibreWmsProtocol.ts)).
  Architecture split:
    1. **Transport** — register `pmtiles://` protocol handler once
       per renderer (idempotent, module-level flag like
       `mapmlWmsTileProtocolRegistered`). Extend
       [`evaluateTileTemplate`](src/core/template.ts) (or add a
       sibling evaluator) so `type="application/pmtiles"` links
       return the `pmtiles://` URL unchanged instead of MapLibre's
       raster `{x}/{y}/{z}` interpolation. Route through
       `renderer.createVectorTileLayer` (new — takes a MapLibre
       style-JSON `layers` array).
    2. **Style sheet module** — MapML.js's
       `../MapML.js/src/pmtilesRules.js` is Leaflet-canvas-flavoured
       (`protomapsL.CircleSymbolizer` / `LineSymbolizer` / etc.).
       MapLibre's equivalent is a JSON style spec
       (`{ type: 'fill', paint: {…} }`). Same MapML *markup* stays
       (`<map-link rel="stylesheet" type="application/pmtiles+stylesheet">`
       pointing at a `.js` module), only the module's exported shape
       differs. Draft a "MapLibre pmtiles+stylesheet" ES-module
       contract that exports one function per URL template returning
       `{ id, type, source, 'source-layer', paint, layout, minzoom,
       maxzoom }[]`. Ship a demo sheet paralleling MapML.js's
       Spearfish rules so the sample fixture round-trips visually.
    3. **Fixture + tests** — `demo/pmtiles.html` +
       `tests/pmtiles.spec.ts` using a small vendored `.pmtiles`
       archive (or a stubbed `pmtiles://` responder for CI).
    4. Reference: MapML.js's
       [src/mapml/layers/TemplatedPMTilesLayer.js](../MapML.js/src/mapml/layers/TemplatedPMTilesLayer.js)
       for the map-link → layer wiring pattern; ignore its Leaflet-
       specific composition (`protomapsL.leafletLayer` / `paint`).
- **`media` attribute on `<map-link>` / `<map-style>` / `<map-layer>`**
  *(Track C in the code)* — the viewer-level bridge
  {@link matchMedia} is now shipped
  ([src/elements/matchMedia.ts](src/elements/matchMedia.ts) plus
  the `MapmlViewer.matchMedia(query)` method), so authors can call
  `viewer.matchMedia('(map-zoom < 15) and (prefers-lang: en)')` and
  get a live `MediaQueryList` that fires `change` on `map-moveend`
  / `map-projectionchange` / OS-level `prefers-color-scheme` flips.
  Supported features: `map-projection`, `map-zoom`, four
  `map-*-easting` / `map-*-northing` bbox corners, `prefers-lang`,
  `prefers-color-scheme`, `prefers-map-content`. Tests:
  [src/elements/matchMedia.test.ts](src/elements/matchMedia.test.ts)
  (20 unit tests) +
  [tests/match-media.spec.ts](tests/match-media.spec.ts) (9 Playwright).
  Sources:
  [../MapML.js/src/mapml/elementSupport/viewers/matchMedia.js](../MapML.js/src/mapml/elementSupport/viewers/matchMedia.js).
  All three consumers of `viewer.matchMedia(mq)` are wired:
    - `<map-link>` observes `media`, subscribes via
      `viewer.matchMedia(mq)`, and drives
      `this.disabled = !mql.matches` — the existing disabled
      cascade (link \u2192 extent \u2192 layer) picks up the rest for free.
      See [src/elements/map-link.ts](src/elements/map-link.ts)
      (`#registerMediaQuery` + `#teardownMediaQuery`) and
      [tests/map-link-media.spec.ts](tests/map-link-media.spec.ts)
      (5 tests).
    - `<map-style>` gates its `isActive` verdict on the query
      and (un)installs its mirrored shadow-root `<style>` in
      lockstep; a non-matching query drops the contributor from
      the layer's paint aggregator via `notifyStylesChanged`. See
      [src/elements/map-style.ts](src/elements/map-style.ts)
      (`#registerMediaQuery` + `#applyMediaMatch`) and
      [tests/map-style-media.spec.ts](tests/map-style-media.spec.ts)
      (7 tests).
    - `<map-layer>` implements the "REALLY disabled" semantic:
      on a non-matching flip, the layer is unregistered from the
      viewer (dropped from the layer control), its group is
      detached from `renderer.root` (nothing paints), and any
      in-flight `src=` fetch is aborted via `#remoteLoadToken`.
      The `disabled` attribute is set as a state marker and
      `validateDisabled` short-circuits so the extent tally can't
      clear it while media doesn't match. See
      [src/elements/map-layer.ts](src/elements/map-layer.ts)
      (`#registerMediaQuery` + `#deactivateForMedia` +
      `#activateForMedia`) and
      [tests/map-layer-media.spec.ts](tests/map-layer-media.spec.ts)
      (7 tests). Double-range shape
      (`(0 <= map-zoom <= 3)`) works too \u2014 the
      media-query-solver decomposes it into two single-op
      `solveUnknownFeature` callbacks that the existing
      `solveRangeFeature` branch handles unchanged
      ([src/elements/matchMedia.test.ts](src/elements/matchMedia.test.ts)
      pins this via a dedicated case).
    - `<map-link rel="stylesheet" media="\u2026">` \u2014 test-only slice
      on top of the `<map-link>` media cascade; the stylesheet
      contributor already tracks
      `#stylesheetContributor.isActive` and gets re-registered
      via the shared `#apply` / `#teardown` lifecycle when
      `disabled` flips. See
      [tests/map-link-stylesheet-media.spec.ts](tests/map-link-stylesheet-media.spec.ts)
      (4 tests) + [demo/map-link-stylesheet-media.html](demo/map-link-stylesheet-media.html).
      Includes the upstream "disabled overrides the media query
      because they compete to change it" case \u2014 an author write
      to `disabled = false` wins over the media matcher's most
      recent verdict until the next `change` event fires.
  No remaining follow-ups for `viewer.matchMedia` \u2014 all three
  attribute consumers (`<map-link>`, `<map-style>`, `<map-layer>`)
  and both `<map-link>` `rel` variants (`tile` / `image` /
  `features` / `query` / `stylesheet`) are wired.
- **URL paste content-type sniff** — pasting an absolute URL always
  appends a `<map-layer src="\u2026">` today. MapML.js additionally
  `fetch`es the URL and, on `Content-Type: application/json` /
  `application/geo+json`, routes through `geojson2mapml`. Small
  follow-up now that the JSON-text branch already uses that helper
  (see [src/controls/contextMenuCopyPaste.ts](src/controls/contextMenuCopyPaste.ts)).
- **`SearchButton`** — `controlslist` accepts a `search` token but
  emits a one-shot warning on install; no UI yet. Ports MapML.js's
  `../MapML.js/src/mapml/control/SearchButton.js`. Blocks the
  `btnSearch` / `searchPlaceholder` / `btnSearchClose` locale keys
  from being consumed.
- **`FeatureIndexOverlay`** — visual "1..7" numbered nav overlay +
  number-key / Home / End / PgUp / PgDn shortcuts. Keyboard focus
  + arrow-key inter-feature navigation itself shipped alongside
  `<map-feature>` (see
  [src/renderer/FeatureFocusIndex.ts](src/renderer/FeatureFocusIndex.ts));
  the overlay is only the visual affordance on top of that machinery.
  Targeted file: `src/controls/FeatureIndexOverlay.ts`.
- **Debug overlay** — the map-level context menu has a disabled
  `toggle-debug` item wired to `cmToggleDebug`. Enable it when the
  debug overlay itself lands (Phase D placeholder).
- **Attribution keyboard-shortcuts dialog** — MapML.js's
  `AttributionButton` injects a `<dialog class="shortcuts-dialog">`
  with the `kbdShortcuts` / `kbdMovement` tables plus an opener link
  in the attribution popover. Not ported yet.
- **`lat` / `lon` / `zoom` reflect on `moveend`** — MapML.js writes
  the current centre + zoom back to the viewer's attributes after
  every `moveend`. MapML-MapLibre reads them at connect time but
  never writes them (see ReloadButton gaps above).
- **Non-OSMTILE `<map-input>` axis/unit combinations** — needs
  `proj4` + the per-projection CRS axis tables from
  `../MapML.js/src/mapml/GlobalM.js`. Unlocks CBMTILE / APSTILE /
  WGS84 across every feature that speaks PCRS/GCRS.
- **Pulling the MapML core into `@mapml/core`** — parser, template
  engine, CRS metadata shared between MapML.js and MapML-MapLibre
  (plan Phase B).


## Behaviours worth codifying for Web Platform Tests  *(cross-implementation parity)*

MapML aspires to be a web standard. Today there are two Leaflet-backed
implementations (MapML.js and the older `web-map` variant) and this
MapML-MapLibre port; more renderers may follow. That means the tests
which live in each implementation's repo describe *implementation*
behaviour, not *specification* behaviour, and some of what "just works"
today only does so because of a specific renderer's defaults.

To make future [Web Platform
Tests](https://web-platform-tests.org/) possible — WPT verifies that
different browser/implementation combinations produce the same
observable behaviour from the user's POV — we should **flag every
behaviour we implement that (a) isn't described anywhere in the MapML
specification / vocabulary docs today, and (b) came for free from the
underlying renderer in one implementation but has to be built by hand
in another**.

### Working discipline for future feature work

When implementing or porting a feature:

1. If you find yourself writing code that reproduces something the
   other implementation gets from Leaflet / MapLibre / Web Components /
   the browser's default a11y, note that behaviour here (or in the
   feature's own "Remaining gaps" list) so it's discoverable.
2. Prefer describing the behaviour in **user-observable terms** ("dot
   focused first after canvas", "reload button disabled when history
   is at initial") rather than internals ("Leaflet Marker
   `keyboard: true`") — that's the shape WPT expects.
3. If the behaviour maps to a MapML.js test that already asserts it,
   link the test path.
4. If it doesn't yet have a test in either implementation, mark it
   `⚑ needs-cross-impl-test`.

### Inventory of behaviours discovered so far

(Not exhaustive — grow this list as you touch each feature.)

| Behaviour (user-observable) | MapML.js source of truth | MapML-MapLibre implementation | Notes |
|---|---|---|---|
| `<map-options>` in `<head>` overrides `M.options.locale` before viewers connect | `src/mapml/GlobalM.js` | `applyMapOptionsOverride` in [src/i18n/locale.ts](src/i18n/locale.ts) | Locale keys covered by [tests/i18n.spec.ts](tests/i18n.spec.ts). |
| `viewer.matches(':lang(TAG)')` selects the matching bundle; other tags fall through to `M.options.locale` | `_setLocale` in `src/mapml-viewer.js` | `getViewerLocale` in [src/i18n/locale.ts](src/i18n/locale.ts) | Applies to inherited `<html lang>` too. |
| `window.M.options` singleton exposes `locale{En,Fr,…}` + mutable `locale` | `GlobalM.js` | [src/i18n/locale.ts](src/i18n/locale.ts) | `localeEn` etc. are frozen. |
| Attribution control installs unconditionally on connect, ignores `controls` + `controlslist` | `Map.addInitHook` + `toggleableAttributionControl: true` | `#installAttribution` in [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts) | "Sacred" policy — user can't suppress data-licensing UI. |
| Prefix (Maps4HTML CG icon + link) is left-most in the attribution popover | `_updateAttributions` override in MapML.js AttributionControl | [src/controls/MapmlAttributionControl.ts](src/controls/MapmlAttributionControl.ts) | MapLibre's stock control length-sorts; we override. |
| Layer/source attributions appear in `<map-layer>` DOM order | same | same | MapLibre's stock control length-sorts + dedupes; we preserve insertion order. |
| History ring: bounded (64) capture of centre/zoom on every `moveend` after `load`; programmatic `reload()`/`back()`/`forward()` don't push duplicates | `_history`/`reload` in `mapml-viewer.js` | history ring in [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts) | Ring cap matters for parity — MapML.js is 64. |
| Reload button + menu item disabled when `historyIndex === 0` | `ReloadButton.js` | [src/controls/ReloadButton.ts](src/controls/ReloadButton.ts) + ContextMenu item | Both surfaces flip in lockstep off `mapml:historychanged`. |
| Ctrl+R reloads only when history ring has >1 entry (else browser reload passes through) | `mapml-viewer.js` keydown handler | ContextMenu `#handleMapWideShortcut` | Prevents keyboard trap for authors who want to full-refresh. |
| Alt+ArrowLeft / Alt+ArrowRight map-wide back/forward | `mapml-viewer.js` keydown | ContextMenu `#handleMapWideShortcut` | Works with menu closed. |
| Right-click / `Shift+F10` / `ContextMenu` opens the map-level context menu | `ContextMenu.js` | [src/controls/ContextMenu.ts](src/controls/ContextMenu.ts) | Menu-open shortcuts (F, T) only work while open. |
| Layer/extent fieldset shape: `fieldset.mapml-layer-item > .mapml-layer-item-properties + .mapml-layer-item-settings` | `createLayerControlForLayer.js` / `createLayerControlForExtent.js` | `MapLayer.getLayerControlHTML` / `MapExtent.getLayerControlHTML` | Author CSS + Playwright selectors target this shape. |
| Right-click on layer/extent fieldset opens `.mapml-layer-menu` / `.mapml-extent-menu`; extent nests inside layer, extent wins | `ContextMenu.js`'s `_show` | [src/controls/LayerContextMenu.ts](src/controls/LayerContextMenu.ts) | |
| Layer control auto-collapses on `movestart`, *unless* a layer/extent right-click menu is open | LayerControl `_expand`/`_collapse` | [src/controls/LayerControl.ts](src/controls/LayerControl.ts) | |
| `controlslist` is a DOMTokenList; subtractive `no*` tokens gate default-on controls, additive tokens (`geolocation`, `search`) opt in | MapML.js `_controlsList` | [src/core/controlsList.ts](src/core/controlsList.ts) | Mirrors HTML `controlslist` DOMTokenList precedent. |
| First `<map-caption>` descendant's `textContent` is mirrored onto the viewer's `aria-label`; author-set aria-label is respected; removing the tracked caption clears aria-label rather than falling through to a sibling | `HTMLMapCaptionElement` + `mapCaptionObserver` in `src/map-caption.js` / `src/mapml-viewer.js` | `#installCaptionObserver` + `#syncCaptionAriaLabel` in [src/elements/mapml-viewer.ts](src/elements/mapml-viewer.ts) | Covered by [tests/map-caption.spec.ts](tests/map-caption.spec.ts). |
| **User-location marker (dot) is a keyboard tab stop** between map canvas and controls | Leaflet Marker `keyboard: true` default | [src/controls/MapmlGeolocateControl.ts](src/controls/MapmlGeolocateControl.ts) sets `tabindex="0"` + `role="img"` | ⚑ needs-cross-impl-test — MapML.js gets this "for free" and has no test asserting it. |
| **User-location marker shows a permanent visible label while ACTIVE_LOCK** | Leaflet `bindTooltip(text, {permanent:true})` | `#ensurePopup` in [MapmlGeolocateControl.ts](src/controls/MapmlGeolocateControl.ts) mounts a `maplibregl.Popup` | ⚑ needs-cross-impl-test — MapML.js has no assertion on visibility, only on `._tooltip._content`. |
| **User-location marker `title`/`aria-label` flips between `btnMyLocTrackOn` and `btnMyLastKnownLocTrackOn`** | GeolocationButton MutationObserver | GeolocateControl observer here | Covered by our [tests/i18n.spec.ts](tests/i18n.spec.ts); MapML.js has no explicit assertion. |
| Geolocate button title cycles `btnLocTrackOff` → `btnLocTrackOn` → `btnLocTrackLastKnown` | GeolocationButton | GeolocateControl observer | Covered on both sides. |
| Locale is resolved once per install; runtime `viewer.lang` change doesn't relabel already-mounted DOM | `_setLocale` called from `initialize` | our controls read `viewer.locale` at their own `onAdd` / connect | Matches MapML.js's implicit contract; worth explicit spec. |

**Adding to the inventory**: when you find yourself replicating a
Leaflet/MapLibre default with hand-rolled code (or vice versa), append
a row here with (a) a user-observable description of the behaviour,
(b) the MapML.js file it's implemented in, (c) our implementation
site, and (d) any note about test coverage on either side.

