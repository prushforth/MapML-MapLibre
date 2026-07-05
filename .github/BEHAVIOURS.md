# MapML behaviours — renderer-agnostic user-observable spec

**Status**: work in progress. Seeded with the `rel="query"` section (Q.*)
as a worked example — the shape will be applied to every other feature
family (`<map-feature>`, `<map-caption>`, `<map-link rel="image">`,
LayerControl, etc.) as we sweep back through them.

## Why this document exists

MapML aspires to be a web platform standard. Today it has two Leaflet-
backed implementations (MapML.js and the older `<web-map>` variant) plus
this MapLibre-backed port; more renderers are anticipated (OpenLayers,
Cesium, …). Each renderer imposes its own DOM shape and its own
integration boundaries.

The **user-observable behaviours** of MapML are the same across every
renderer — that's what makes MapML a spec rather than a library. But the
tests written in each implementation's repo are inevitably tangled with
that implementation's rendering primitives (Leaflet `<div>` panes,
MapLibre `<canvas>`, OpenLayers OL/target, etc.).

This document is the **renderer-agnostic behaviour catalog**: every
row is a Given/When/Then description of a MapML behaviour a user would
be able to observe from black-box interaction with the map, along with:

  * the upstream MapML.js test file(s) that assert it, split into
    **renderer-agnostic** bits (portable to any future port) and
    **Leaflet-specific** bits (must be rewritten per port);
  * the same for our MapLibre port's Playwright tests;
  * status per implementation.

**Intended workflows:**

1. **Before declaring a feature slice "done"**, walk the relevant
   section of this document and confirm every `MUST` is either
   covered, deferred with rationale, or out-of-scope for the slice.
2. **When porting to a new renderer**, use this document (not the
   file-per-file test list in [tests-migration.md](../tests-migration.md))
   as the primary spec. The status column tells you what a new port
   needs to catch up on.
3. **When investigating a bug**, check whether the behaviour is
   catalogued. If not, add it as part of the fix so the same class
   of bug isn't re-discovered later.

## Format of a behaviour entry

```
### Q.n Short imperative-title (kebab-case)

**Priority**: MUST | SHOULD | MAY (RFC 2119)
**Given**: pre-conditions (author DOM shape, initial view, etc.)
**When**: user action (click, keyboard, resize, …)
**Then**: user-observable outcome

**Upstream reference (MapML.js)**:
- File: `test/e2e/…/foo.test.js`
- Test name(s): `"Descriptive test title from the file"`
- Fixture: `test/e2e/…/foo.html` (or `foo.mapml`)
- **Renderer-agnostic bits**: what parts of the upstream test logic
  are portable — typically the `page.evaluate` / `expect` steps that
  target MapML-canonical DOM classes (see "Portable selectors" below)
- **Leaflet-specific bits**: what needs to be rewritten — usually
  selectors starting with `.leaflet-*` or references to
  `layer._layer`, `map._map`, or Leaflet's internal object model

**MapML-MapLibre implementation**:
- Test path: `tests/…spec.ts:LINE` (behaviour + assertion)
- Renderer-specific bits: MapLibre-only selectors we use
  (`.maplibregl-*`, `renderer.map.*`, …)

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered            | link to upstream test above |
| MapML-MapLibre   | covered / partial / deferred / out-of-scope | link to our test |
| OpenLayers-port  | pending            | future work |
| (other future)   | pending            | |
```

## Portable selectors — MapML's cross-implementation contract

The DOM class names / element tags below are chosen deliberately as the
**observable contract** every MapML renderer exposes. Tests that target
these are portable across renderers. Contributing implementations MUST
render each named element with the documented class so authors and
tests can rely on them.

### Custom element tag names (universal)

`<mapml-viewer>`, `<map-layer>`, `<map-extent>`, `<map-link>`,
`<map-input>`, `<map-feature>`, `<map-featurecaption>`,
`<map-properties>`, `<map-geometry>`, `<map-meta>`, `<map-caption>`,
`<map-a>`, `<map-select>`, `<map-style>`, `<map-tile>`,
`<map-point>` / `<map-linestring>` / `<map-polygon>` / `<map-multipoint>`
/ `<map-multilinestring>` / `<map-multipolygon>`,
`<map-geometrycollection>`, `<map-coordinates>`.

### DOM classes on renderer-produced surfaces (portable)

| Class | Owner | Role |
|---|---|---|
| `.mapml-popup-content` | Any renderer's popup body wrapper | Content wrapper for feature popups (feature-click or query-response). Role `document`, `tabindex="-1"`. |
| `.mapml-popup-properties` | Same | Author's `<map-properties>` innerHTML container inside the popup (for `<map-feature>` click popups). |
| `.mapml-query-response` | Same | Wrapper around a sandboxed `<iframe srcdoc>` carrying server-supplied HTML/MapML/GeoJSON response body. |
| `.mapml-query-response-text` | Same | Wrapper around a `<pre>` for `text/plain` query responses. |
| `.mapml-zoom-link` | Same | The localised "Zoom to here" `<a>` inside the popup. Its `href` is a `#zoom,lng,lat` fragment (GCRS). |
| `.mapml-popup-divider` | Same | `<hr>` between the popup body and the feature-nav bar. |
| `.mapml-focus-buttons` | Same | The `<nav>` element containing five buttons + counter for feature navigation. |
| `.mapml-popup-button` | Same | Any of the five buttons inside `.mapml-focus-buttons`. |
| `.mapml-feature-count` | Same | The `<p>` inside `.mapml-focus-buttons` displaying `N/total`. |
| `.mapml-layer-item` | LayerControl | `<fieldset>` for one `<map-layer>` in the layer control. |
| `.mapml-layer-item-properties` | LayerControl | Nested fieldset carrying the toggle checkbox + label + remove/settings buttons. |
| `.mapml-layer-item-settings` | LayerControl | Nested fieldset carrying opacity + grouped extents. |
| `.mapml-layer-extent` | LayerControl | `<fieldset>` for one `<map-extent>` in the layer control. |
| `.mapml-layer-grouped-extents` | LayerControl | Wrapper `<fieldset>` grouping multiple `<map-extent>`s under one `<map-layer>`. |
| `.mapml-contextmenu` | ContextMenu | The map-level context menu shell (right-click on canvas). |
| `.mapml-layer-menu` / `.mapml-extent-menu` | ContextMenu | Right-click menus on layer/extent fieldsets. |
| `.mapml-submenu` | ContextMenu | Nested submenu (e.g. Copy → Map / Extent / Location). |
| `.mapml-feature-focus-proxy` | Renderer (feature focus) | Invisible tab-order button per `<map-feature>` — canvas renderers only. Leaflet renders SVG paths as native focusable DOM. |

### Renderer-specific surfaces (NOT portable)

These are implementation-detail selectors that vary between renderers.
Tests should NOT rely on them if the assertion has a portable form
using the classes above.

- MapML.js (Leaflet): `.leaflet-*` (popup pane, control container,
  overlay pane, vector container, image container, tile-pane).
- MapML-MapLibre: `.maplibregl-*` (popup, canvas, ctrl-attrib,
  ctrl group).
- OpenLayers (future): `.ol-*` (control, popup, viewport, etc.).

### Global object surfaces (portable across all implementations)

- `document.querySelector('mapml-viewer').extent` — multi-CRS envelope
  (`topLeft`/`bottomRight` × `pcrs`/`gcrs`/`tcrs[]`/`tilematrix[]`,
  `zoom.{minZoom,maxZoom}`, `projection`).
- `document.querySelector('map-layer').extent` — layer's union envelope.
- `document.querySelector('map-extent').extent` — extent's envelope.
- `document.querySelector('map-link[tref]').extent` — link's envelope.
- `document.querySelector('map-feature').extent` — feature's envelope.
- `M.geojson2mapml(json, options?)` / `viewer.geojson2mapml(json, options?)`
  — GeoJSON → `<map-layer>` DOM conversion.
- `M.mapml2geojson(layerElOrFeature, options?)` /
  `layer.mapml2geojson(options?)` / `feature.mapml2geojson(options?)`.
- `M.options.locale` + `viewer.locale` — i18n bundle.
- Custom events: `mapml:layerschanged`, `mapml:historychanged`, and
  the DOM-standard `input` on the extent/layer checkbox surfaces.

---

## Feature areas

### Q. `<map-link rel="query">` (click-driven identify)

Reference implementations:
- **MapML.js**: `src/mapml/handlers/QueryHandler.js` +
  `src/mapml/layers/TemplatedFeaturesOrTilesLayer.js` +
  `src/map-link.js` (rel dispatch).
- **MapML-MapLibre**: [src/elements/map-link.ts](../src/elements/map-link.ts)
  (`#applyQuery`, `performQueryFetch`) + coordinator in
  [src/elements/mapml-viewer.ts](../src/elements/mapml-viewer.ts)
  (`registerQueryLink` / `#handleQueryClick`) + response parsing in
  [src/core/queryResponse.ts](../src/core/queryResponse.ts).

Upstream test files that seed this section:
- `test/e2e/layers/queryLink.test.js` — 12 individual test cases
- `test/e2e/layers/multipleQueryExtents.test.js` — 5 cases
- `test/e2e/layers/multipleHeterogeneousQueryExtents.test.js` — 2 cases
- `test/e2e/layers/queryGeoJSON.test.js` — 6 cases
- `test/e2e/layers/queryFeatureCSFallback.test.js` — 1 case
- `test/e2e/core/reticle.test.js` — 4 crosshair-reticle cases (seed Q.28.*)

#### Q.1 Cursor coordinate template variables (map-space i/j)

**Priority**: MUST
**Given**: `<map-link rel="query">` inside a `<map-extent>` with
`<map-input type="location" units="map" axis="i">` and `axis="j">`,
tref referencing `{i}` / `{j}`.
**When**: user clicks the map at CSS pixel (px, py) relative to the
map's top-left.
**Then**: the fetched URL has `{i}` substituted with `px` and `{j}`
with `py` (integer CSS pixels, top-left origin).

**Upstream reference (MapML.js)**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: `"Query link shows when within bounds"` (starts the click
  sequence that exercises i/j templating)
- Fixture: `test/e2e/layers/queryLink.html`
- **Renderer-agnostic bits**: Playwright `page.on('request', …)` to
  snoop the query URL; `page.click('mapml-viewer', { position: {x, y} })`
  is Leaflet-agnostic. Assertion is on the fetched URL's query
  parameters.
- **Leaflet-specific bits**: none in this specific case — the
  assertion is on the outbound URL, not on any renderer DOM.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:73](../tests/wms-query.spec.ts) —
  *"click fires request with cursor i/j, viewport bbox, width, and
  height"*
- Renderer-specific bits: uses `mapml-viewer canvas.maplibregl-canvas`
  as the ready-marker before clicking. Any renderer's readiness signal
  would substitute in.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js above |
| MapML-MapLibre   | covered | [tests/wms-query.spec.ts:73](../tests/wms-query.spec.ts) |
| OpenLayers-port  | pending | |

#### Q.2 Tile-space cursor coordinates (units="tile" axis="i|j")

**Priority**: MUST
**Given**: `<map-input type="location" units="tile" axis="i|j">` in
the tref-hosting extent.
**When**: user clicks the map.
**Then**: `{i}` / `{j}` substitutes with the cursor's pixel position
*within the tile that contains the click* (0..tileSize-1, tileSize
defaults to 256 for OSMTILE).

**Upstream reference (MapML.js)**:
- File: `test/e2e/layers/queryLink.test.js`
- Not directly asserted; MapML.js's `QueryHandler._query` supplies
  `tilei` / `tilej` via `tcrsClickLoc.x.toFixed() - tileMatrixClickLoc.x * tileSize`.
- **Renderer-agnostic bits**: same URL-snoop technique as Q.1.

**MapML-MapLibre implementation**:
- Unit-tested in [src/core/template.test.ts](../src/core/template.test.ts) —
  *"substitutes tile-local cursor pixel coords for TILE-units location
  inputs"*
- No dedicated Playwright test yet; the URL-substitution surface is
  covered by the vitest, and the click math is exercised via Q.1's
  end-to-end path.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (indirect) | via QueryHandler code path |
| MapML-MapLibre   | covered (unit)     | vitest cases + Q.1 end-to-end |
| OpenLayers-port  | pending            | |

#### Q.3 Tilematrix cursor coordinates (units="tilematrix" axis="column|row")

**Priority**: MUST
**Given**: `<map-input type="location" units="tilematrix" axis="column|row">`
(no `position`).
**When**: user clicks the map.
**Then**: substitutes with the integer tile column/row containing the
click at the current zoom.

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: `"Tilematrix feature added + popup content updated"`
- **Renderer-agnostic bits**: URL snoop.

**MapML-MapLibre implementation**:
- Unit-tested in [src/core/template.test.ts](../src/core/template.test.ts) —
  *"substitutes tilematrix column/row for TILEMATRIX-units cursor
  inputs (no position)"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered (unit) | |
| OpenLayers-port  | pending | |

#### Q.4 TCRS cursor coordinates (units="tcrs" axis="x|y")

**Priority**: MUST
**Given**: `<map-input type="location" units="tcrs" axis="x|y">` (no
`position`).
**When**: user clicks.
**Then**: substitutes with tile-pixel-space x/y at the current zoom
(`pixel = tile * tileSize`).

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: `"TCRS feature added + popup content updated"`
- **Renderer-agnostic bits**: URL snoop.

**MapML-MapLibre implementation**:
- Unit-tested in [src/core/template.test.ts](../src/core/template.test.ts) —
  *"substitutes TCRS cursor pixel coords for TCRS-units cursor inputs
  (no position)"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered (unit) | |
| OpenLayers-port  | pending | |

#### Q.5 PCRS cursor coordinates (units="pcrs" axis="easting|northing", no position)

**Priority**: MUST
**Given**: `<map-input type="location" units="pcrs" axis="easting|northing">`
*without* a `position` attribute (the presence of `position` swaps to
viewport-corner semantics; see Q.9).
**When**: user clicks.
**Then**: substitutes with the click's projected easting/northing
(meters for OSMTILE / Web Mercator).

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: `"PCRS feature added + popup content updated"`

**MapML-MapLibre implementation**:
- Unit-tested in [src/core/template.test.ts](../src/core/template.test.ts) —
  *"substitutes cursor PCRS coords (easting/northing) when no position
  is set"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered (unit) | |
| OpenLayers-port  | pending | |

#### Q.6 GCRS cursor coordinates (units="gcrs" axis="longitude|latitude", no position)

**Priority**: MUST
**Given**: `<map-input type="location" units="gcrs" axis="longitude|latitude">`
without a `position`.
**When**: user clicks.
**Then**: substitutes with the click's geographic longitude / latitude
in degrees.

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: `"Query link shows when within bounds"` (asserts the URL
  produced on click carries the correct GCRS values).

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:112](../tests/wms-query.spec.ts) —
  *"cursor GCRS coords resolve to click lng/lat when no `position` is
  set"* (end-to-end round-trip: pick a pixel, ask MapLibre what
  lng/lat that pixel maps to, click there, verify the URL carries
  the same values).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered | [tests/wms-query.spec.ts:112](../tests/wms-query.spec.ts) |
| OpenLayers-port  | pending | |

#### Q.7 Viewport width and height (type="width" / "height")

**Priority**: MUST
**Given**: `<map-input type="width">` / `<map-input type="height">`.
**When**: user clicks.
**Then**: substitutes with the viewer element's CSS-pixel dimensions
(clientWidth / clientHeight — the request-side dimensions the server
would render at, regardless of device pixel ratio).

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: implicit in every click-URL assertion.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:73](../tests/wms-query.spec.ts) —
  the "click fires request …" test asserts WIDTH/HEIGHT match
  `viewer.clientWidth` / `clientHeight`.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered | [tests/wms-query.spec.ts:73](../tests/wms-query.spec.ts) |
| OpenLayers-port  | pending | |

#### Q.8 Zoom template variable (type="zoom")

**Priority**: MUST
**Given**: `<map-input type="zoom">` in the tref host extent.
**When**: user clicks.
**Then**: substitutes with the current integer zoom level (rounded).

**Upstream reference**:
- Inline in `queryLink.test.js` fixtures.

**MapML-MapLibre implementation**:
- Unit-tested in [src/core/template.test.ts](../src/core/template.test.ts) —
  *"resolves type='zoom' to the view snapshot zoom"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered (unit) | |
| OpenLayers-port  | pending | |

#### Q.9 Viewport-corner template variables (position-driven)

**Priority**: MUST
**Given**: `<map-input type="location" units="pcrs|gcrs" position="top-left|top-right|bottom-left|bottom-right" axis="easting|northing|longitude|latitude">`.
**When**: user clicks.
**Then**: substitutes with the corresponding *viewport corner*
coordinate — not the cursor coordinate. Position/axis pairs map to
edges: axis(easting|longitude) + `.*-left` → west edge; `.*-right` →
east; axis(northing|latitude) + `top-.*` → north; `bottom-.*` → south.

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js` — `xmin/ymin/xmax/ymax`
  inputs on the query fixture.
- Same logic as `<map-link rel="image">` (see I.* section — TBD).
- **Renderer-agnostic bits**: URL snoop; the four bbox values must
  bracket the current viewport in the declared CS.

**MapML-MapLibre implementation**:
- Unit-tested + end-to-end via the "click fires request with cursor
  i/j, viewport bbox …" test in [tests/wms-query.spec.ts:73](../tests/wms-query.spec.ts).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.10 Aggregation across multiple queryable links

**Priority**: MUST — this is the killer feature the user reported
finding as a bug during the initial port.
**Given**: two (or more) overlapping `<map-link rel="query">` links,
each in their own `<map-extent>`, both reachable at the click point.
**When**: user clicks in the overlap.
**Then**: **one** popup opens whose `.mapml-feature-count` reads
`1/N+M` where N and M are the feature counts of each link's response.
The `.mapml-focus-buttons` prev/next cycle through all N+M features
in DOM order (link 1's features first, then link 2's).

**Upstream reference**:
- File: `test/e2e/layers/multipleQueryExtents.test.js`
- Test names:
  - `"Query on overlapping extents returns features from both extents"`
    (asserts `1/12`)
  - `"Querying overlapping extents, user is able to navigate into
    second set of query results using popup controls"`
- Fixture: `test/e2e/layers/multipleQueryExtents.html`
- **Renderer-agnostic bits**:
  - `page.locator('.mapml-feature-count').toHaveText('1/12')` — uses
    the portable class name; reusable as-is.
  - `page.getByTitle('Next feature').click()` — depends on the
    localised `title` attribute on `.mapml-popup-button`. Portable
    as long as the localisation contract holds; may need to adapt
    for locale-specific test runs.
- **Leaflet-specific bits**: the geometry-assertion path (`svg > g > path`
  under `.mapml-vector-container`) is Leaflet's SVG rendering DOM;
  MapML-MapLibre renders on canvas so this shape doesn't map — a
  future renderer's equivalent would be inspection via `queryRenderedFeatures`
  or its native equivalent.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:1111](../tests/wms-query.spec.ts) —
  *"two overlapping queryable links → popup aggregates features
  from BOTH into a single 1/N counter"*
- Renderer-specific bits: navigates via `.mapml-focus-buttons button`
  index [2] (the "next" button) — same portable class as upstream.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | multipleQueryExtents.test.js |
| MapML-MapLibre   | covered | [tests/wms-query.spec.ts:1111](../tests/wms-query.spec.ts) |
| OpenLayers-port  | pending | |

#### Q.11 Heterogeneous response types in one aggregated popup

**Priority**: MUST
**Given**: two overlapping `<map-link rel="query">`, one returning
`text/mapml` (or `application/mapml+xml`), the other returning `text/html`
(or `application/geo+json`, or `text/plain`).
**When**: user clicks in the overlap.
**Then**: one popup opens with an aggregated `1/N` counter; each
individual popup entry renders in the shape appropriate to its
originating link's response type (MapML feature → `<h3>` + iframe
srcdoc; HTML → iframe srcdoc; text → escaped `<pre>`; GeoJSON →
iframe carrying the geojson2mapml-generated property table).

**Upstream reference**:
- File: `test/e2e/layers/multipleHeterogeneousQueryExtents.test.js`
- Test name: `"Query multiple overlapping extents which return
  heterogeneous document types (text/mapml, text/html)"`
- Fixture: `test/e2e/layers/multipleHeterogeneousQueryExtents.html`
- **Renderer-agnostic bits**:
  - Popup count assertion via `.mapml-feature-count` (portable class).
  - Iframe-body inspection via `page.evaluate((iframe) =>
    iframe.contentWindow.document.querySelector('body').innerText)`
    (portable — iframe API is DOM-standard).
- **Leaflet-specific bits**: none in the primary popup-shape
  assertion; drag-drop reorder in the LayerControl uses the
  portable `.mapml-layer-item-settings` class chain.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:1111](../tests/wms-query.spec.ts) —
  same test as Q.10 (MapML + GeoJSON pair). The MapML + HTML pair
  variant isn't independently tested but the aggregation
  machinery is CS-agnostic; content-type variety is exercised
  more narrowly by earlier tests
  (`text/mapml response with 3 <map-feature>s …` and
  `application/geo+json response opens a popup …`).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | multipleHeterogeneousQueryExtents.test.js |
| MapML-MapLibre   | covered (aggregation + type-mix separately) | |
| OpenLayers-port  | pending | |

#### Q.12 Reorder queryable extents → aggregated popup order changes

**Priority**: SHOULD
**Given**: two queryable extents in DOM order [A, B] both returning
features.
**When**: author reorders them to [B, A] via the LayerControl's
drag-drop or by direct DOM manipulation, then user clicks.
**Then**: popup entries appear in the new DOM order (B's features
first, then A's).

**Upstream reference**:
- File: `test/e2e/layers/multipleHeterogeneousQueryExtents.test.js`
- Test name: `"Re-order queryable extents, verify response order
  changes accordingly"`
- **Renderer-agnostic bits**: click assertions on
  `.mapml-feature-count` + iframe content are portable. The
  drag-drop steps use `.mapml-layer-item-settings > fieldset > fieldset`
  which is our portable LayerControl structure.
- **Leaflet-specific bits**: control-panel hover uses
  `.leaflet-top.leaflet-right` — needs to be swapped for the
  portable `.mapml-layer-control-container` or an equivalent hook
  (or accept per-renderer selector variation for control container
  reveal).

**MapML-MapLibre implementation**:
- **Not yet covered.** Our aggregation test walks a fixed DOM order.
  A follow-on test would reorder via `document.querySelector(...)`
  DOM manipulation (skipping the LayerControl drag-drop) and re-click.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | multipleHeterogeneousQueryExtents.test.js |
| MapML-MapLibre   | pending | small follow-on test wanted |
| OpenLayers-port  | pending | |

#### Q.13 Turning the layer off then on restores queryability

**Priority**: SHOULD
**Given**: a `<map-layer>` with one or more queryable extents.
**When**: user toggles the layer's `checked` state off then back on.
**Then**: after re-enable, clicks fire queries as before; the popup
count is the same as the original.

**Upstream reference**:
- File: `test/e2e/layers/multipleQueryExtents.test.js`
- Test name: `"Turning layer off then on restores query links"`
- **Renderer-agnostic bits**: layer toggle via
  `page.click("text='Multiple Query Extents'")` (uses the layer's
  label). Popup count via `.mapml-feature-count`. Portable.

**MapML-MapLibre implementation**:
- **Not yet covered** as a dedicated test. The extent's disabled-
  cascade is exercised by [tests/disabled-out-of-view.spec.ts](../tests/disabled-out-of-view.spec.ts),
  but query-link re-registration through checkbox toggling isn't
  independently pinned.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | multipleQueryExtents.test.js |
| MapML-MapLibre   | pending | follow-on test wanted |
| OpenLayers-port  | pending | |

#### Q.14 Hidden layer or hidden extent is not queryable

**Priority**: MUST
**Given**: a `<map-layer hidden>` or a `<map-extent hidden>`.
**When**: user clicks the map.
**Then**: no query fires for links inside the hidden ancestor; the
popup either doesn't open or opens only with results from other
queryable non-hidden links.

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: `"hidden layer is not queryable, hidden map-extent
  doesn't matter"`
- **Renderer-agnostic bits**: attribute-manipulation via
  `page.evaluate`, then click, then request-snoop or popup absence.

**MapML-MapLibre implementation**:
- **Not yet covered** as a dedicated test. Our aggregation
  coordinator gates on `link.isVisible()` which returns `false` when
  `link.disabled` is true or the parent extent isn't rendering — so
  the behaviour is present, just not pinned by a test.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | present but untested | follow-on test wanted |
| OpenLayers-port  | pending | |

#### Q.15 Empty response body → no popup

**Priority**: MUST
**Given**: any Content-Type; response body is empty (`""` or
whitespace).
**When**: user clicks.
**Then**: no popup opens (silent no-op).

**Upstream reference**:
- Implicit in every fixture where the server responds successfully
  with no features. MapML.js guards on
  `if (layer._mapmlFeatures.length > 0) displayFeaturesPopup(…)`.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:698](../tests/wms-query.spec.ts) —
  *"empty response body suppresses the popup entirely"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | via `_mapmlFeatures.length > 0` |
| MapML-MapLibre   | covered | [tests/wms-query.spec.ts:698](../tests/wms-query.spec.ts) |
| OpenLayers-port  | pending | |

#### Q.16 Recognised-but-empty envelope → no popup

**Priority**: MUST
**Given**: response body is a well-formed but empty GeoJSON
`FeatureCollection` (`{"type":"FeatureCollection", "features":[]}`)
or an empty MapML doc (`<mapml-></mapml->`).
**When**: user clicks.
**Then**: no popup opens — the recognised-empty envelope is treated
as "zero features" not as "raw JSON to show as text".

**Upstream reference**:
- Implicit in the `_mapmlFeatures.length > 0` guard.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:723](../tests/wms-query.spec.ts) —
  *"empty GeoJSON FeatureCollection suppresses the popup (does not
  render raw JSON as text)"*
- Vitest: [src/core/queryResponse.test.ts](../src/core/queryResponse.test.ts) —
  *"empty GeoJSON FeatureCollection → [] (no popup) rather than
  raw-JSON plain-text"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.17 Unrecognisable body → plain-text popup

**Priority**: SHOULD
**Given**: response body is valid JSON but not GeoJSON-shaped
(e.g. `{"error":"bad request","code":400}`), or malformed XML that
was declared `text/mapml`, or `application/octet-stream`.
**When**: user clicks.
**Then**: popup opens with a `.mapml-query-response-text > <pre>`
containing the HTML-escaped body (so authors see what the server
sent). No sandboxed iframe (safer to render as text than assume
it's HTML).

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Behaviour is implicit in QueryHandler's `catch(err)` block that
  falls through to the "wrap in `<map-feature>` with `<map-properties>`
  containing raw text" path.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:770](../tests/wms-query.spec.ts) —
  *"non-GeoJSON JSON response still falls through to a plain-text
  popup"*
- Vitest: [src/core/queryResponse.test.ts](../src/core/queryResponse.test.ts) —
  malformed-JSON + unknown-Content-Type cases.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.18 GeoJSON response defaults to CRS:84 / GCRS

**Priority**: MUST
**Given**: GeoJSON response with no top-level `crs` member and
coordinates in the WGS84 range (`|lng| ≤ 180`, `|lat| ≤ 90`).
**When**: user clicks and popup opens.
**Then**: coordinates are interpreted as WGS84 lng/lat; the
"Zoom to here" fragment (see Q.20) carries those degrees.

**Upstream reference**:
- File: `test/e2e/layers/queryGeoJSON.test.js`
- Test name: `"Standard CRS:84 GeoJSON feature has cs meta set to gcrs"`
- **Renderer-agnostic bits**: assertions target the produced
  `<map-feature>`'s `map-meta[name=cs]` attribute — same DOM
  regardless of renderer.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:882](../tests/wms-query.spec.ts) —
  *"GeoJSON response derives a centroid → 'Zoom to here' link is
  present and jumps to the feature"* (asserts click-through jumps
  to the WGS84 lng/lat from the input).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryGeoJSON.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.19 GeoJSON with explicit `crs` member → projected CRS

**Priority**: MUST — this is the second silent bug the user found.
**Given**: GeoJSON response with a top-level `crs` member (e.g.
`{"type":"name","properties":{"name":"urn:ogc:def:crs:EPSG::3857"}}`)
whose coordinates are in projected units (Web Mercator meters).
**When**: user clicks and popup opens.
**Then**: coordinates are interpreted as PCRS (not WGS84); the
"Zoom to here" fragment carries the correctly re-projected WGS84
lng/lat.

**Upstream reference**:
- File: `test/e2e/layers/queryGeoJSON.test.js`
- Test name: `"GeoJSON with explicit crs member has cs meta set to pcrs"`
- **Renderer-agnostic bits**: `map-feature .meta` inspection is
  DOM-shape-based; portable.
- Implementation reference: `QueryHandler._hasProjectedCoordinates`
  in `src/mapml/handlers/QueryHandler.js`.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:994](../tests/wms-query.spec.ts) —
  *"projected GeoJSON (crs=EPSG:3857) → zoom-link jumps to the
  correct GCRS lng/lat, not garbage"*
- Vitest: [src/core/queryResponse.test.ts](../src/core/queryResponse.test.ts)
  — the `hasProjectedCoordinates` describe block covers the same
  detection heuristic.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryGeoJSON.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.20 GeoJSON with projected coordinates but no `crs` member — magnitude heuristic

**Priority**: MUST
**Given**: GeoJSON response with no `crs` member but coordinate
values exceeding WGS84 range (`|x| > 180` or `|y| > 90`).
**When**: user clicks.
**Then**: coordinates are inferred as projected (PCRS) via the
same magnitude heuristic MapML.js uses; the zoom-link fragment
carries correctly re-projected WGS84 values.

**Upstream reference**:
- File: `test/e2e/layers/queryGeoJSON.test.js`
- Test name: `"GeoJSON with projected coordinates but no crs member
  has cs meta set to pcrs via magnitude heuristic"`

**MapML-MapLibre implementation**:
- Vitest: [src/core/queryResponse.test.ts](../src/core/queryResponse.test.ts) —
  *"returns true when the first coordinate exceeds WGS84 lng range
  even without a `crs` member"* + *"returns true when the first
  coordinate exceeds WGS84 lat range"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryGeoJSON.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.21 GeoJSON feature with null geometry → synthesized point at click

**Priority**: SHOULD
**Given**: GeoJSON response where a feature's `geometry` is `null`
(common WMS GetFeatureInfo shape — attributes without geometry).
**When**: user clicks.
**Then**: the feature is still surfaced in the popup with a
synthesized Point geometry at the click location, so the entry
has a valid "Zoom to here" target.

**Upstream reference**:
- File: `test/e2e/layers/queryGeoJSON.test.js`
- Test name: `"GeoJSON with null geometry is processed via
  geojson2mapml with synthesized click-point geometry"`

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:547](../tests/wms-query.spec.ts) —
  *"application/geo+json response opens a popup with one entry per
  feature and cycling nav"* (fixture includes a null-geometry
  feature).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryGeoJSON.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.22 Non-standard Content-Type `application/geojson` → treated as GeoJSON

**Priority**: SHOULD
**Given**: GeoJSON response served with the non-standard
`application/geojson` media type (some servers still emit it
alongside the standardised `application/geo+json`).
**When**: user clicks.
**Then**: response is routed through the GeoJSON parse path, same
as `application/geo+json`.

**Upstream reference**:
- File: `test/e2e/layers/queryGeoJSON.test.js`
- Test name: `"GeoJSON served with erroneous application/geojson
  media type is handled as GeoJSON"`

**MapML-MapLibre implementation**:
- Vitest: [src/core/queryResponse.test.ts](../src/core/queryResponse.test.ts) —
  Content-Type sniff recognises `application/geojson` alongside
  `application/geo+json` and `application/json`.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryGeoJSON.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.23 Popup "Zoom to here" link jumps to the feature's centroid

**Priority**: MUST
**Given**: a query response feature whose `<map-geometry>` yields a
non-empty PCRS bbox.
**When**: user clicks the `.mapml-zoom-link` in the popup.
**Then**: the map jumps to the feature's centroid (bbox centre in
GCRS) at the target zoom (`<map-feature zoom>` if declared, else
current view zoom). Popup closes.

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Test name: `"'Zoom to here' link test"`
- **Renderer-agnostic bits**: click on `.mapml-zoom-link` (portable
  class); assert map's centre / zoom via `viewer.zoomTo` API or
  equivalent state readback.

**MapML-MapLibre implementation**:
- Tests:
  - [tests/wms-query.spec.ts:813](../tests/wms-query.spec.ts) —
    *"MapML response with geometry produces a 'Zoom to here' link
    that pans the map to the feature centroid"*
  - [tests/wms-query.spec.ts:882](../tests/wms-query.spec.ts) —
    *"GeoJSON response derives a centroid → 'Zoom to here' link is
    present and jumps to the feature"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.24 No zoom-link when the response carries no geometry

**Priority**: MUST
**Given**: response is `text/html` or `text/plain` (no geometry
possible), or a MapML feature without a `<map-geometry>` child.
**When**: popup opens for that feature.
**Then**: no `.mapml-zoom-link` element is present in the popup.
(MapML.js parity: `attachZoomLink` returns early when the feature
has no `<map-geometry>`.)

**Upstream reference**:
- Behaviour is defined by the early-return in
  `MapLayer._attachSkipButtons`'s `attachZoomLink` closure.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:954](../tests/wms-query.spec.ts) —
  *"HTML / plain-text responses do NOT render a zoom-link (no
  geometry to zoom to)"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.25 `<map-feature zoom="N">` attribute wins over current zoom

**Priority**: SHOULD
**Given**: a query response `<map-feature>` with a `zoom="N"`
attribute.
**When**: user clicks the popup's `.mapml-zoom-link`.
**Then**: the target zoom is N (from the attribute), not the
current viewer zoom.

**Upstream reference**:
- File: `test/e2e/layers/queryLink.test.js`
- Behaviour is defined by MapML.js's `<map-feature>.getZoomToZoom()`
  method priority (feature attr > extent zoom-max).

**MapML-MapLibre implementation**:
- Not yet covered as a dedicated Playwright test. Implementation
  behaviour is in `mapFeatureElementToQueryProperties` in
  [src/core/queryResponse.ts](../src/core/queryResponse.ts) —
  reads `feature.getAttribute('zoom')` and falls through to
  `currentZoom`. Follow-on test wanted.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryLink.test.js |
| MapML-MapLibre   | present but untested | follow-on test wanted |
| OpenLayers-port  | pending | |

#### Q.26 Popup nav bar shape: `|< < N/total > >|` with keyboard access

**Priority**: MUST
**Given**: a popup has opened (from any source — feature click or
query response).
**When**: popup renders.
**Then**: it contains a `<nav class="mapml-focus-buttons">` with
exactly five children in this order:
  1. Focus-map button (`|<`, title = locale.`kbdFocusMap`)
  2. Previous button (`<`, title = locale.`kbdPrevFeature`)
  3. Counter `<p class="mapml-feature-count">` displaying `N/total`
  4. Next button (`>`, title = locale.`kbdNextFeature`)
  5. Focus-controls button (`>|`, title = locale.`kbdFocusControls`)

All five buttons are always enabled. MapML.js parity: prev / next
never carry the `disabled` attribute — at index 0 the prev button
is a no-op and at the last index the next button is a no-op; the
clamp lives in the handler, not the DOM. Keeping the buttons
focusable means keyboard users can press Prev/Next repeatedly with
focus retained on the same element across successive presses
(the popup rebuild refocuses the same-direction button; at the
endpoint the click is a no-op so focus never has to move).

Initial focus on popup open is the `.mapml-popup-content` wrapper
(a `tabindex="-1"` div with `role="document"`) so screen readers
announce the heading before the nav-bar controls. The user Tabs
forward from the wrapper into the properties body, then the zoom-
link, then the nav bar.

**Upstream reference**:
- File: `src/mapml/layers/MapLayer.js` — `_attachSkipButtons` closure.
- Test coverage: implicit in queryLink.test.js's nav-cycling tests.

**MapML-MapLibre implementation**:
- Tests:
  - [tests/wms-query.spec.ts:341](../tests/wms-query.spec.ts) —
    *"text/mapml response with 3 `<map-feature>`s opens a popup with
    `1/3` and cycling nav"* (asserts button count, per-step
    disabled-state).
  - [tests/wms-query.spec.ts:649](../tests/wms-query.spec.ts) —
    *"single-feature response still renders as `1/1` with prev/next
    disabled (feature-click parity)"*
  - [tests/map-feature.spec.ts](../tests/map-feature.spec.ts) —
    static-feature popup keyboard tests (14 cases).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.27 One link fetch failure → other links' features still shown

**Priority**: MUST
**Given**: two overlapping queryable links, one returns HTTP 5xx or
a network error, the other returns N features.
**When**: user clicks.
**Then**: popup opens with `1/N` from the surviving link. The
failure is logged (console.warn) but doesn't abort the popup.

**Upstream reference**:
- Behaviour is implicit in QueryHandler's `Promise.allSettled` +
  `if (f.status === 'fulfilled')` filter.

**MapML-MapLibre implementation**:
- Test: [tests/wms-query.spec.ts:1278](../tests/wms-query.spec.ts) —
  *"aggregation survives one link failing: the other link's
  features still show"*

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | Promise.allSettled |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

#### Q.28 Crosshair reticle + keyboard-triggered query at map centre

This is a compound behaviour — a keyboard-accessibility affordance
for querying without a pointing device. A visual reticle appears at
the map centre when the map canvas has keyboard focus AND there's
at least one actively-queryable link; Space or Enter then fires a
synthetic click at that reticle.

**Global priority**: MUST — MapML's keyboard accessibility story
depends on it.

**Upstream reference (top-level)**:
- Implementation: `src/mapml/layers/Crosshair.js` + `QueryHandler._queryTopLayerAtMapCenter`
  in `src/mapml/handlers/QueryHandler.js`.
- Test file: `test/e2e/core/reticle.test.js` (4 test cases).
- Fixture: `test/e2e/core/reticle.html`.

**MapML-MapLibre implementation (top-level)**:
- Reticle DOM + CSS: [src/controls/crosshair.css.ts](../src/controls/crosshair.css.ts).
- Install + event wiring: `#installCrosshair` / `#uninstallCrosshair`
  + `#onCanvasKeyDown` / `#onCanvasMouseDown` / `#onCanvasBlur` +
  `#updateCrosshairVisibility` + `#anyQueryLinkActive` +
  `#triggerKeyboardQuery` in
  [src/elements/mapml-viewer.ts](../src/elements/mapml-viewer.ts).
- Attribute mutation observer (`#queryableAttrObserver`) for
  `checked` / `disabled` / `hidden` changes so the reticle reacts
  to author-driven state toggles.
- Test file: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts)
  (13 test cases).

---

##### Q.28.1 Reticle mounted in the map container, hidden by default

**Priority**: MUST
**Given**: `<mapml-viewer>` has connected; renderer is ready.
**When**: no user interaction yet.
**Then**: a `.mapml-crosshair` element exists inside the map
container, contains the SVG glyph, has `aria-hidden="true"`, and
has the `hidden` attribute set (not visible).

**Upstream reference**:
- Test: `reticle.test.js` → `"Crosshair hidden onload, shows on focus"`
  (first half — asserts `display: none` before Tab).
- **Renderer-agnostic bits**: element presence + hidden state
  assertion via the portable `.mapml-crosshair` class.
- **Leaflet-specific bits**: none — the class name is the shared
  contract.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"reticle is mounted inside the map container with the canvas"*
  + *"reticle is hidden by default (no keyboard focus)"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | reticle.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.2 Reticle shows when canvas gains keyboard focus (and queryable exists)

**Priority**: MUST
**Given**: `<mapml-viewer>` with at least one
`<map-link rel="query">` whose parent extent + layer are `checked`
and not `disabled`.
**When**: user Tabs to the map canvas (or programmatically focuses
it) and then triggers a `keydown` (arrow key, etc.).
**Then**: reticle's `hidden` attribute is removed; visible SVG
crosshair renders at map centre.

*Note*: MapML.js's semantic — matched here — is that keyboard focus
is what triggers the reticle, not merely DOM focus. A `keydown` on
the canvas is the flip signal; pure DOM focus (via `focus()` API
without keyboard nav) doesn't show the reticle. This distinguishes
keyboard nav from mouse-click focus (which also lands focus on the
canvas but shouldn't show the reticle).

**Upstream reference**:
- Test: `reticle.test.js` → `"Crosshair hidden onload, shows on focus"`
  (second half — after Tab press).
- Implementation: `Crosshair._isMapFocused` — sets `isFocused=true`
  on `keyup`/`keydown`, `false` on `mousedown`.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"reticle shows on keydown when a queryable layer is present"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | reticle.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.3 Reticle stays visible during map pan via arrow keys

**Priority**: MUST
**Given**: reticle is visible (per Q.28.2).
**When**: user presses arrow keys (which the map canvas natively
handles as pan).
**Then**: the reticle stays visible across the pan animation — it's
pinned to the *centre of the viewport*, not to a fixed
geographic point.

**Upstream reference**:
- Test: `reticle.test.js` → `"Crosshair remains on map move with
  arrow keys"`.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"reticle stays visible across arrow-key map moves"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | reticle.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.4 Reticle hides on canvas mousedown

**Priority**: MUST
**Given**: reticle is visible.
**When**: user mousedowns anywhere on the map canvas.
**Then**: reticle hides. Mouse users don't need the reticle — they
can just click where they want. Matches MapML.js's `isFocused=false`
on mousedown.

**Upstream reference**:
- Implementation: `Crosshair._isMapFocused` (mousedown branch).
- No dedicated e2e test in upstream; covered by manual QA.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"reticle hides on mousedown even when the canvas keeps focus"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.5 Reticle hides when the canvas loses focus (blur / Tab-out)

**Priority**: MUST
**Given**: reticle is visible.
**When**: user Tab-outs of the map canvas, or the canvas otherwise
loses focus.
**Then**: reticle hides.

**Upstream reference**:
- Test: `reticle.test.js` → `"Crosshair shows on esc but hidden on
  tab out"`.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"reticle hides when the canvas loses focus (blur)"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | reticle.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.6 Reticle hides when the last queryable layer is un-checked; shows on re-check

**Priority**: MUST
**Given**: reticle is visible (canvas keyboard-focused + queryable
exists).
**When**: user un-checks the queryable `<map-layer>` or `<map-extent>`
via the LayerControl or via a `removeAttribute('checked')`.
**Then**: reticle hides (no queryable target left). Re-checking
brings it back.

**Upstream reference**:
- Test: `reticle.test.js` → `"Crosshair hidden when queryable layer
  is unselected, shows on reselect"`.

**MapML-MapLibre implementation**:
- Tests: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"reticle hides when the last queryable layer is un-checked"*,
  *"reticle re-appears when the queryable layer is re-checked"*,
  *"reticle hides when the parent `<map-layer>` is un-checked
  (checked cascades)"*.
- Implementation detail: viewer runs a targeted `MutationObserver`
  on `checked` / `disabled` / `hidden` attributes so the reticle
  reacts even when the change doesn't fire `mapml:layerschanged`
  (which the `<map-extent[checked]>` toggle path deliberately
  skips to avoid a LayerControl rebuild loop).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | reticle.test.js |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.7 Space at map centre fires a query

**Priority**: MUST
**Given**: reticle is visible.
**When**: user presses Space with the canvas focused.
**Then**: same behaviour as if the user had mouse-clicked at the map
centre — a synthetic click flows through the query-click
coordinator, all visible queryable links fetch in parallel, popup
opens with aggregated features.

**Upstream reference**:
- Implementation: `QueryHandler._queryTopLayerAtMapCenter` —
  synthesises a `click` event with `latlng=map.getCenter()` on
  Space or Enter.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"Space at the map centre fires a query and opens a popup"*
  (asserts the outbound URL carries the fixture centre lng/lat,
  and the popup opens with the response feature).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.8 Enter at map centre also fires a query

**Priority**: MUST
**Given**: reticle is visible.
**When**: user presses Enter.
**Then**: same as Q.28.7.

**Upstream reference**:
- Implementation: same `_queryTopLayerAtMapCenter` (`keyCode === 13`
  branch).

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"Enter at the map centre also fires a query"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.9 Space/Enter fires no query when the reticle is hidden

**Priority**: MUST
**Given**: reticle is hidden (no queryable layer, or canvas not
keyboard-focused).
**When**: user presses Space or Enter.
**Then**: no fetch fires. The keyboard-query trigger is *gated by
reticle visibility*, not merely by the presence of `<map-link
rel="query">`.

**Upstream reference**:
- Implementation: `_queryTopLayerAtMapCenter` returns early when
  `!map.isFocused` or when `_getTopQueryableLayer()` returns
  nothing.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"Space fires no query when the crosshair is hidden (no
  queryable layer)"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | |
| MapML-MapLibre   | covered | |
| OpenLayers-port  | pending | |

##### Q.28.10 Space calls preventDefault so the host page doesn't scroll

**Priority**: MUST
**Given**: reticle is visible; the host page has scrollable
content below the viewer.
**When**: user presses Space.
**Then**: the query fires; the host page does *not* scroll (which
Space would otherwise do by default when nothing intercepts it).

**Upstream reference**:
- Implementation: implicit in MapML.js's handler; Leaflet's own
  key handler already stops browser default keys.

**MapML-MapLibre implementation**:
- Test: [tests/crosshair.spec.ts](../tests/crosshair.spec.ts) —
  *"Space preventDefault: does not scroll the host page"*.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered (behavioural) | via Leaflet's key handling |
| MapML-MapLibre   | covered | explicit `e.preventDefault()` |
| OpenLayers-port  | pending | |

#### Q.29 Remote queryable layer via `<map-layer src="…">`

**Priority**: MUST
**Given**: `<map-layer src="url-to-mapml.mapml">` where the remote
document declares one or more queryable `<map-extent>`s, each
possibly with its own `<map-meta name="cs">` for CS-fallback of
response features.
**When**: user clicks in bounds.
**Then**: queries fire against the remote-document's tref templates
(resolved relative to the remote doc's URL, not the host page);
response CS falls back through the remote extent's `<map-meta name="cs">`
when the response doesn't declare its own.

**Upstream reference**:
- File: `test/e2e/layers/queryFeatureCSFallback.test.js`
- Test name: `"Query remote MapML document with multiple extents
  with map-meta[name=cs]"`

**MapML-MapLibre implementation**:
- **Not yet implemented.** Blocked on `<map-layer src="…">` remote-
  content support (next major slice).

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | queryFeatureCSFallback.test.js |
| MapML-MapLibre   | **not implemented** | blocked on remote content |
| OpenLayers-port  | pending | |

#### Q.30 Feature geometry rendered as visible highlight during popup

**Priority**: SHOULD
**Given**: a query response feature with `<map-geometry>`.
**When**: popup opens for that feature.
**Then**: the geometry renders as a transient visible highlight on
the map (matching MapML.js's `MapFeatureLayer` attached-during-popup
behaviour). Highlight disappears when the popup closes.

**Upstream reference**:
- File: `test/e2e/layers/multipleQueryExtents.test.js`
- Test name: `"Querying overlapping extents, user is able to
  navigate into second set of query results using popup controls"`
- **Renderer-specific bits**: MapML.js asserts against the Leaflet
  SVG path (`.mapml-vector-container > svg > g > g > path`) — this
  assertion doesn't port. A renderer-agnostic version would inspect
  the returned geometry via a portable API (e.g. an
  `viewer.getQueryHighlight()` method not yet spec'd) or via visual
  regression.

**MapML-MapLibre implementation**:
- **Not yet implemented.** Popup surfaces the feature properties
  but doesn't render the geometry on the map. Tracked in
  [TODO.md](../TODO.md) under `rel="query"` remaining gaps.

**Status**:
| Implementation | Coverage | Notes |
|---|---|---|
| MapML.js         | covered | multipleQueryExtents.test.js |
| MapML-MapLibre   | **not implemented** | |
| OpenLayers-port  | pending | |

---

## Other feature areas — TBD

The Q.* section above is the seeded worked example. The pattern
should be applied to the other feature families as we sweep through
them for the "slice-completeness gate" methodology:

| Prefix | Feature area | Status |
|---|---|---|
| A. | Attribution control | TBD |
| C. | ContextMenu (map + layer + extent) | TBD |
| Cap. | `<map-caption>` → viewer aria-label | TBD |
| Ctl. | `controls` / `controlslist` attribute | TBD |
| E. | `<map-extent>` / `<map-input>` templating (non-query rels) | TBD |
| F. | `<map-feature>` static rendering + popups + keyboard focus | TBD |
| Fs. | FeatureIndexOverlay (visual "1..7" numbered nav) | not implemented |
| G. | GeoJSON API (`geojson2mapml` / `mapml2geojson`) | TBD |
| H. | History (reload / back / forward) | TBD |
| I. | `<map-link rel="image">` (WMS-style overlays) | TBD |
| I18n. | Localisation | TBD |
| L. | LayerControl DOM shape + drag-reorder | TBD |
| M. | `<map-meta>` (extent / zoom / projection / cs) | TBD |
| P. | Projection defaults + `rel="alternate"` negotiation | TBD |
| Q. | `<map-link rel="query">` | **seeded above** |
| R. | Reload / navigation history | TBD |
| Rm. | Remote content (`<map-layer src="…">`) | not implemented |
| S. | Scale control | TBD |
| Sc. | Scroll / gesture handling | TBD |
| T. | `<map-link rel="tile">` (templated raster tiles) | TBD |
| V. | `<mapml-viewer>` element API + attributes | TBD |
| W. | Web-map compatibility (`<map is="web-map">`) | out of scope for MapML-MapLibre |

Adding a section: create a new prefix, follow the Q.* pattern, seed
from the corresponding upstream test files, and enumerate each
observed behaviour with Given/When/Then + upstream refs + status
per implementation.

## Contributing

When you fix a bug that isn't already catalogued here:

1. Add the behaviour as a new numbered entry in the appropriate
   section (or start a new section with a new prefix).
2. Link the fixing commit / test in the "MapML-MapLibre
   implementation" row.
3. Update `tests-migration.md` to reflect the new coverage.

When you port to a new renderer:

1. Duplicate the status column with the new implementation's name.
2. For each `MUST`, either verify natural coverage, port the test,
   or note as blocked.
3. For each `SHOULD` and `MAY`, decide whether the port ships with
   or without.
