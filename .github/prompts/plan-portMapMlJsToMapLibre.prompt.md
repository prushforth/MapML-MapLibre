# Plan: Port MapML.js from Leaflet to MapLibre — Feasibility Review

> **Working on this plan? Read this first.**
>
> All durable context lives **in this repository** so the work is
> portable across machines. Read these in order before proposing the
> next step:
>
>   1. [TODO.md](../../TODO.md) — outstanding items, with per-feature
>      gap lists for work that's "done with caveats".
>   2. [tests-migration.md](../../tests-migration.md) — bucketed map of
>      every MapML.js Playwright file (DONE / PORT / DEFER / SKIP),
>      plus the rolling "suggested next slices" list.
>   3. [tests/smoke.spec.ts](../../tests/smoke.spec.ts) — the executable
>      contract for everything currently shipped.
>   4. [src/index.ts](../../src/index.ts) — public API surface.
>
> **To resume in a new chat on any machine**, just say "continue the
> MapML-MapLibre port" and the agent will read the four files above
> before proposing the next step. Do not rely on Copilot's local
> `/memories/` store — it is per-machine and not synced via git.

## Progress so far

- **Phase A (project scaffold)** — done. Vite lib mode + Vitest + Playwright + strict TS.
- **Phase C (renderer + element layer)** — steps 7, 8-raster, and 9 done.
  pmtiles loader (step 8) not started.
- **Controls** — full MapML.js-equivalent suite installed (nav-no-compass,
  reload, fullscreen, layer, scale-metric, attribution-compact, geolocate)
  in their MapML.js positions.
- **LayerControl markup port** — done. Faithful MapML.js fieldset shape
  with opacity slider, settings panel, grouped sub-extents, remove buttons.
- **ReloadButton + viewer history** — done. Bounded ring (cap 64),
  `reload()`/`back()`/`forward()` methods, `mapml:historychanged` event,
  glyph centred/sized via dedicated CSS.
- **Regression hardening** — `checked`/`hidden` no longer trigger rebuilds;
  ancestors are cached at `connectedCallback` for correct disconnect.
- **Tests** — Playwright + Vitest green; typecheck + build clean.
  See [tests-migration.md](../../tests-migration.md) for the current
  count and the bucketed roadmap of remaining MapML.js tests to port.
- **Next work item** — see the "Suggested next slices" section at the
  bottom of [tests-migration.md](../../tests-migration.md).

Phases B (parser hardening), D-H (remaining renderer features, accessibility,
docs, release) not started.

## TL;DR

Porting MapML.js to MapLibre is **feasible but a substantial rewrite**, not a refactor. About 80% of the Leaflet surface used by MapML.js (custom CRSes, SVG/DOM-rendered features, `L.Layer`/`L.Control`/`L.Handler` extension patterns, hierarchical LayerGroups) has no direct equivalent in MapLibre. Recommendation: create a **new sibling project** (e.g. `MapML-maplibre`) that reuses the MapML *model* layer (custom element scaffolding, MapML parser, URL template processor, coordinate-space math) and replaces the *renderer* layer with MapLibre primitives. Scope the v1 to **Mercator + Globe** TCRSes; treat WGS84/CBMTILE/APSTILE as out-of-scope (the existing `rel="alternate"` link mechanism already lets servers redirect non-Mercator layers to a Mercator alternate). The Leaflet-based MapML.js remains the reference implementation.

---

## Findings (Inventory)

### Leaflet dependencies in MapML.js (depth)

Pervasive. ~50 files in `src/mapml/` extend Leaflet base classes:

- **Map plumbing** — `src/mapml-viewer.js` and `src/web-map.js` instantiate `L.Map` with `crs: M[projection]` (proj4leaflet `Proj.CRS`). All custom elements use `this._map` for everything.
- **Custom layers** (~17) — `MapLayer`, `MapExtentLayer`, `MapFeatureLayer`, `MapTileLayer`, `TemplatedTileLayer`, `TemplatedImageLayer`, `TemplatedFeaturesOrTilesLayer`, `TemplatedPMTilesLayer`, `ImageLayer`, `Crosshair`, `FeatureIndexOverlay`, `DebugOverlay/Panel/Grid/Vectors`, `ProjectedExtent`, plus feature `Path`/`Geometry`/`FeatureRenderer` extending `L.Path`/`L.FeatureGroup`/`L.SVG`.
- **Custom controls** (7) — `LayerControl` (extends `L.Control.Layers`, heavily customised), `SearchButton`, `ScaleBar`, `ReloadButton`, `FullscreenButton` (also injects methods into `L.Map`), `GeolocationButton` (wraps `leaflet.locatecontrol`), `AttributionButton`.
- **Custom handlers** (4) — `AnnounceMovement`, `FeatureIndex`, `QueryHandler`, `keyboard.js` (extends `L.Map.Keyboard`).
- **CRS registry** — `src/mapml/GlobalM.js` defines `M.OSMTILE`, `M.WGS84`, `M.CBMTILE`, `M.APSTILE` as `Proj.CRS` instances with full TCRS axis tables (tcrs/gcrs/tile/tilematrix/map per axis).
- **Plugin deps** in `package.json`: `leaflet ^1.9.4`, `proj4leaflet`, `proj4`, `leaflet.locatecontrol`, `protomaps-leaflet`.

### MapLibre capability gaps vs. Leaflet (for MapML's needs)

| Concern | Leaflet (today) | MapLibre | Gap |
|---|---|---|---|
| Arbitrary CRS | Full via proj4leaflet | Mercator, Globe, Vertical‑Perspective only — **no extension point** | **Major.** WGS84/CBMTILE/APSTILE are blocked unless rendered as raster overlays in Mercator only |
| Feature rendering | DOM SVG paths (focusable, CSS‑stylable) | WebGL canvas; GeoJSON sources + fill/line/circle/symbol layers | **Major.** Lose HTML/CSS feature styling and DOM‑based a11y |
| Hierarchical layer groups | `LayerGroup` nesting | Flat array of layers, ordered by `beforeId` | Moderate — must be modeled |
| WMS / `rel="image"` (one image per viewport) | `L.ImageOverlay` per move | No built-in; need custom source updated on `moveend` | Moderate |
| Templated tile fetch returning **MapML feature docs** (`rel="tile" type="text/mapml"`) | Custom `TemplatedFeaturesOrTilesLayer` | No analogue; need a custom source that fetches per tile, parses MapML → GeoJSON, merges to a GeoJSON source | Moderate |
| PMTiles | `protomaps-leaflet` (Canvas) | `pmtiles` lib + `map.addProtocol('pmtiles', ...)` (first‑class) | **Easier** in MapLibre |
| Custom controls | `L.Control.extend()` | `IControl` (`onAdd`/`onRemove`/`getDefaultPosition`) | Direct port; trivial |
| Layer control / legend UI | `L.Control.Layers` customized | **No built-in**; must implement custom `IControl` | Moderate; reuse current LayerControl DOM/CSS, swap event/API plumbing |
| TMS y‑flip, subdomains, retina | Built in | `scheme: 'tms'` yes; subdomains via multiple `tiles` URLs; retina via `tileSize`/sprite `@2x` | Minor |
| Keyboard nav, ARIA live regions | Custom handlers on top of `L.Map.Keyboard` | Built‑in keyboard handler; ARIA layer to be re‑authored | Moderate; **a11y is a key risk** because focusable SVG feature DOM disappears |
| `setView`/`flyTo` | Native | Native (`jumpTo`/`easeTo`/`flyTo`) | Minor |
| Globe TCRS | n/a (Leaflet has no globe) | First‑class globe with mercator↔globe interpolation around zoom 11–12 | **New capability** worth exposing as a new MapML TCRS |

### What we keep regardless of renderer

The "MapML model" is largely renderer‑agnostic and reusable:

- Custom element scaffolding & lifecycle (`mapml-viewer`, `web-map`, `map-layer`, `map-extent`, `map-link`, `map-input`, `map-meta`, `map-feature`, `map-geometry`, `map-properties`, `map-tile`, `map-area`, `map-a`, `map-style`, `map-select`, `map-caption`).
- MapML parser (XHTML + inline HTML) and `map-link` processing pipeline (rel/type/tref/href/media/disabled/projection/tms/hreflang).
- URL template processor and `<map-input>` variable substitution (axis × units × position semantics across tcrs/gcrs/pcrs/tilematrix/tile/map crs).
- Coordinate‑space transforms in `src/mapml/utils/Util.js` (pcrs↔tcrs↔tilematrix↔gcrs).
- map media queries (`@media (projection: ...) and (map-zoom: ...)`).
- `rel="alternate"` projection negotiation — already a clean escape hatch for unsupported projections.
- Search/suggestions UI, attribution rules, fullscreen API integration, geolocate UI.

---

## Recommended Path Forward (high level)

**Strategy: new sibling project, reuse the model layer.**

1. **New repo** (`MapML-maplibre` or similar). Aim for the same external API: `<mapml-viewer>`, `<map-layer>` etc. produce identical observable behaviour for Mercator/Globe layers, with `rel="alternate"` redirection making non‑Mercator authors degrade gracefully (fetch the Mercator alternate).
2. **Extract a "MapML core" package** from current MapML.js containing: custom‑element class skeletons that don't touch Leaflet, MapML parser, `map-link` template engine, `<map-input>` variable evaluator, projection/CRS metadata (axis tables + proj4 strings), and pure coordinate‑math utilities. Both the Leaflet and MapLibre projects depend on this core. This is the highest‑leverage refactor.
3. **Renderer interface** in the core: define an abstract `MapRenderer` contract — methods like `createTileLayer(template, inputs, crsCtx)`, `createImageLayer(...)`, `createFeatureLayer(geojson, styleHints)`, `addControl`, `setView`, `query(point) → Promise<features>`, `on/off`, etc. The existing Leaflet code becomes one impl; MapLibre is a new impl.
4. **Scope v1 of the MapLibre port to Mercator + Globe TCRSes.** Add a new `GLOBE` TCRS entry to the projection registry (it is conceptually a TCRS over the same EPSG:3857 tile pyramid, distinguished by the `projection` setting of the MapLibre map). Document WGS84/CBMTILE/APSTILE as **not supported** in the MapLibre renderer; require authors to provide a Mercator `rel="alternate"`.
5. **Map `rel` values to MapLibre primitives** as follows:
   - `rel="tile" type="image/*"` → `raster` source, `tileSize` 256 by default, `scheme` from `tms` attribute.
   - `rel="tile" type="application/vnd.mapbox-vector-tile"` → `vector` source + style fragments (synthesised default or from `stylesheet` link).
   - `rel="tile" type="application/pmtiles"` → `addProtocol('pmtiles', ...)` then `vector` or `raster` source with `url: 'pmtiles://...'`.
   - `rel="tile" type="text/mapml"` → custom source: fetch each tile as MapML doc → parse `<map-feature>`s → merge into a backing GeoJSON source.
   - `rel="image"` → custom one‑tile raster source listening to `moveend`/`zoomend`, regenerating the URL from `<map-input width|height|location>` and `setData()`‑equivalent (use `addSource`/`removeSource` per move, or implement a custom source class).
   - `rel="features"` → custom source as above but viewport‑driven (no tile grid).
   - `rel="query"` → `map.on('click')` + URL template eval + `Popup`.
   - `rel="stylesheet"` (CSS) — apply as page CSS; not directly translatable to MapLibre paint props for canvas features. **Document as a known regression** for declarative feature styling. Provide a JS API for paint props as escape hatch.
   - `rel="stylesheet" type="application/pmtiles+stylesheet"` — translate to MapLibre style fragments (the format already targets paint rules).
   - `rel="self"/"style"/"alternate"/"license"/"search"/"suggestions"` → unchanged, model‑level.
6. **Reauthor controls** as `IControl` implementations: `LayerControl` (custom DOM/CSS reused, plumbing swapped), `ScaleBar` (or just `ScaleControl`), `ReloadButton`, `FullscreenButton` (or built‑in `FullscreenControl`), `GeolocationButton` (built‑in `GeolocateControl` with MapML styling), `AttributionButton` (built‑in `AttributionControl` + MapML license link injection), `SearchButton`, plus a new `GlobeControl` exposing the projection.
7. **Feature a11y plan.** Because MapLibre renders features to canvas, the current focusable SVG `<path>` per feature disappears. Replace with an overlay layer of invisible/positioned DOM elements (one per visible feature, kept in sync on `render`/`idle`) that proxy focus, ARIA name (`<map-featurecaption>`), and keyboard activation. Reuse the current `FeatureIndex` handler logic for ordering and culling.
8. **Performance gates**: feature counts > a few thousand should be served via vector‑tile pipeline (`rel="tile"` MVT or PMTiles) rather than inline `<map-feature>`s in the MapLibre renderer; document this guidance.

---

## Phased Plan

### Phase A — Decision & Scoping
1. **Confirm scope of v1 projections:** Mercator + Globe only. Decide whether `WGS84` is in or out (recommend out; tile authors can offer Mercator alternates).
2. **Decide repo strategy:** new sibling repo vs. branch of current. (Recommend: new repo for clean dependency tree; share a core package via npm workspace or git submodule.)
3. **Confirm Leaflet edition remains supported.** State its role (reference impl, conformance baseline, only viable engine for WGS84/CBMTILE/APSTILE).

### Phase B — Core extraction (in current MapML.js)
4. Carve out a "core" module: parser, custom‑element bases, URL template engine, `<map-input>` evaluator, CRS metadata (proj4 strings + tile matrix tables), `Util.js` pure math. **No Leaflet imports.** *(Parallel with Phase A.)*
5. Introduce a `MapRenderer` abstract interface plus a `LeafletRenderer` implementing it; refactor `mapml-viewer.js`/`web-map.js` to depend on `MapRenderer` instead of `L.map` directly. Validates the interface design without breaking existing users. *(Depends on 4.)*
6. Add interface tests (Playwright + a small unit harness) exercising the renderer contract.

### Phase C — MapLibre renderer skeleton
7. New repo (or `renderers/maplibre/` in a monorepo). Add a `MapLibreRenderer` implementing `MapRenderer`. Wire up `<mapml-viewer>` (Mercator only) end‑to‑end: container, `Map` instance, set center/zoom, register no‑op layer pipeline. *(Depends on 5.)*
8. Implement raster `rel="tile" image/*` and `rel="tile" application/pmtiles` first (highest demo value, lowest risk).
9. Implement `LayerControl` as an `IControl` reusing existing DOM/CSS. *(Parallel with 8.)*

### Phase D — Features pipeline
10. Implement inline `<map-feature>` → GeoJSON conversion in the core (reproject via proj4 if `cs` is `pcrs`/`tcrs`/`tilematrix` in a non‑target CRS).
11. Implement GeoJSON source + auto‑synthesised default fill/line/circle layers.
12. Implement focus‑proxy DOM overlay for feature a11y, integrating with existing `FeatureIndex` ordering.
13. Implement `<map-properties>` popup wiring via `Popup`.

### Phase E — Templated dynamic sources
14. Implement `rel="features"` viewport‑driven custom source.
15. Implement `rel="tile" type="text/mapml"` per‑tile MapML‑document custom source.
16. Implement `rel="image"` (WMS) one‑image‑per‑viewport custom source.
17. Implement `rel="query"` click → URL → popup pipeline.

### Phase F — Globe TCRS & MapML extensions
18. Register a new `GLOBE` projection entry in the core CRS registry. Wire `<mapml-viewer projection="GLOBE">` to call `map.setProjection({type:'globe'})` (or interpolated). Add `GlobeControl`. *(Parallel with E.)*
19. Spec/doc the new TCRS so it can become part of MapML's vocabulary (coordinate with the W3C Maps for HTML CG).

### Phase G — Remaining controls, polish, parity
20. Port `ReloadButton`, `FullscreenButton`, `GeolocationButton` (favor built‑ins where suitable), `AttributionButton`, `SearchButton`.
21. Reauthor keyboard nav + `AnnounceMovement` against MapLibre's event model.
22. Reauthor `Crosshair` / debug overlays as custom layers (or `IControl`s).
23. CSS theming pass; ensure layer‑control DOM matches Leaflet edition byte‑for‑byte where possible.

### Phase H — Test parity & release
24. Port (or duplicate) the Playwright e2e suite. Where current tests rely on Leaflet internals (DOM classes like `.leaflet-tile-pane`), rewrite to test observable map state and screenshots (matches the existing repo direction).
25. Run both renderers against the same MapML conformance tests; document deltas.
26. Publish 0.x of the MapLibre port. Mark non‑Mercator/Globe projections as unsupported with a clear console warning + auto‑follow of `rel="alternate"`.

---

## Relevant files (current MapML.js)

- [src/mapml-viewer.js](MapML.js/src/mapml-viewer.js), [src/web-map.js](MapML.js/src/web-map.js) — `L.Map` creation and main element lifecycle.
- [src/mapml/GlobalM.js](MapML.js/src/mapml/GlobalM.js) — `M.OSMTILE`/`M.WGS84`/`M.CBMTILE`/`M.APSTILE` `Proj.CRS` definitions and axis tables (the **core CRS metadata** to lift into the shared core).
- [src/mapml/utils/Util.js](MapML.js/src/mapml/utils/Util.js) — coordinate transforms; mostly pure math, candidate for the core.
- [src/map-link.js](MapML.js/src/map-link.js) — `rel`/`type`/`tref` dispatcher and URL template engine; the most reusable non‑Leaflet logic.
- [src/map-input.js](MapML.js/src/map-input.js), [src/map-extent.js](MapML.js/src/map-extent.js), [src/map-meta.js](MapML.js/src/map-meta.js), [src/map-feature.js](MapML.js/src/map-feature.js), [src/map-geometry.js](MapML.js/src/map-geometry.js), [src/map-properties.js](MapML.js/src/map-properties.js) — model elements; mostly renderer‑agnostic if `_map` access is replaced with a renderer handle.
- src/mapml/layers/*.js — every file here is renderer‑bound and gets a sibling MapLibre version.
- src/mapml/control/*.js — likewise; port to `IControl`.
- src/mapml/handlers/*.js — keyboard, AnnounceMovement, FeatureIndex, QueryHandler — rewrite against MapLibre event model.
- src/mapml/features/path.js, geometry.js, featureRenderer.js — replaced wholesale by GeoJSON+style pipeline + a11y overlay.
- package.json — drop `leaflet`, `proj4leaflet`, `leaflet.locatecontrol`, `protomaps-leaflet`; add `maplibre-gl`, `pmtiles`; keep `proj4`.

---

## Verification

1. Stand up a parity test page that loads the *same* MapML document (Mercator) in both editions side‑by‑side; visual diff via Playwright screenshot tests already used in this repo.
2. Run the existing Playwright e2e suite under the MapLibre edition; expect a defined set of skips (non‑Mercator suites, SVG‑DOM probes). Maintain a "skip with reason" log to track regressions deliberately.
3. Add a renderer‑agnostic unit suite for the core (parser + template engine + CRS math). Both renderers must pass it identically.
4. Manual smoke test against `https://maps4html.org/web-map-doc` examples — load OSM tiles, OSM features, WMS image (`rel="image"`), WMTS tiles, MapML features tile, PMTiles, search, query popup.
5. Accessibility audit: keyboard focus traversal of features, screen reader announce, ARIA live region for move/zoom; compare against current Leaflet edition.

---

## Decisions & Assumptions

- **Included in v1 of MapLibre port:** Mercator and Globe TCRSes; all `rel` values now supported on Leaflet; all controls (functionally — DOM may differ); all `<map-input>` types/axes/units (math is renderer‑agnostic).
- **Excluded from v1:** WGS84, CBMTILE, APSTILE, `M.defineCustomProjection`. Document `rel="alternate"` as the migration path.
- **Architectural decision:** new sibling project + shared "MapML core" package, rather than a pluggable renderer inside a single repo. The pluggable renderer is *also* useful and is proposed as **Phase B** because it cleanly separates concerns inside current MapML.js without forcing a single‑repo destiny.
- **A11y regression accepted but mitigated:** features rendered to canvas lose direct DOM focusability; mitigated via an invisible focus‑proxy overlay. This is a known trade‑off, not a permanent loss.
- **CSS‑styled features** (e.g. `<map-style>` rules targeting feature classes) become limited under MapLibre. Provide a JS escape hatch (`setPaintProperty` wrappers) until a CSS‑to‑style‑spec transpiler is feasible.

---

## Further Considerations

1. **Project structure**: monorepo (npm/pnpm workspaces) holding `core`, `leaflet-renderer`, `maplibre-renderer` vs. three separate repos? *Recommend monorepo* for shared release cadence and one test harness. Option B: keep MapML.js as is, new `MapML-maplibre` repo depends on `MapML.js` via a published `@mapml/core` package extracted from it.
2. **Naming**: ship as `MapML.js` 3.x with renderer plug‑ins (silent on which renderer underneath) vs. distinct names (`mapml-leaflet`, `mapml-maplibre`)? Distinct names are clearer; single name is friendlier to documentation.
3. **Globe spec timing**: spec the new `GLOBE` TCRS keyword in MapML before shipping, or ship behind an experimental flag first? *Recommend* shipping behind `<mapml-viewer projection="GLOBE" experimental>` so docs can stay stable while the CG iterates.
4. **PMTiles styling**: keep the existing `application/pmtiles+stylesheet` JS module format vs. switch to MapLibre style fragments wholesale? Carrying the existing format keeps user content portable across renderers.
