import type { MapmlProjection } from '../core/projection';
import type { Locale } from '../i18n/locale';
import type { FeatureFocusItem } from './FeatureFocusIndex';
import type { TileCorner } from '../core/template';
import type { PaintOverrides } from '../core/paintExpressions';
import type { LayerGroup, RendererLayer } from '../core/LayerGroup';
import type {
  FeatureRendererLayer,
  ImageRendererLayer
} from '../core/RendererHandles';

export type { FeatureFocusItem } from './FeatureFocusIndex';

export interface RendererInitOptions {
  container: HTMLElement;
  projection: MapmlProjection;
  /** [longitude, latitude] */
  center: [number, number];
  zoom: number;
  /** Optional lower zoom bound; defaults to MapLibre's own minimum. */
  minZoom?: number;
  /** Optional upper zoom bound; defaults to MapLibre's own maximum. */
  maxZoom?: number;
  controls?: boolean;
  /**
   * Localized UI strings for renderer-owned controls (zoom, fullscreen,
   * attribution, geolocate). Keys use the renderer's own namespace —
   * for MapLibre that's `NavigationControl.ZoomIn`, `FullscreenControl.Enter`,
   * etc. — because we can't retroactively change MapLibre's stock
   * button labels without hijacking its constructor.
   *
   * Set once at map creation; changing the viewer's locale later won't
   * relabel these buttons, matching MapML.js which also picks locale
   * once per install.
   */
  locale?: Record<string, string>;
  /**
   * MapML {@link Locale} bundle. Used by renderer-owned surfaces that
   * MapLibre doesn't localise for us — currently the feature-popup
   * pipeline ("Zoom to here" link + `dfFeatureCaption` heading
   * fallback). Read once at init; subsequent viewer-locale changes
   * don't relabel already-open popups (matches MapML.js's
   * once-per-install policy).
   */
  mapmlLocale?: Locale;
  /**
   * Callback fired when the user activates a `<map-a>`-wrapped
   * feature via mouse click or keyboard Enter/Space. Reciever is
   * responsible for dispatching the link (see
   * `../core/featureLinks.ts#handleFeatureLink` for the MapML.js
   * `Util._handleLink` port). Optional — when absent, feature-link
   * activation is a no-op and the popup pipeline continues to
   * handle `<map-properties>` as before.
   *
   * Kept as an init-time hook (rather than an event on the map) so
   * the renderer doesn't have to know about `<mapml-viewer>` — the
   * viewer wires the callback with a bound `this`.
   */
  onFeatureLinkActivate?: (item: FeatureFocusItem) => void;
}

export interface RasterTileLayerOptions {
  /** Stable id assigned by the caller; used by `removeLayer`. */
  id: string;
  /** Fully-substituted tile URL templates (MapLibre interpolates `{z}/{x}/{y}`). */
  tiles: string[];
  /** Tile pixel size; defaults to 256. */
  tileSize?: number;
  /** `xyz` (default) or `tms` (y-flipped). */
  scheme?: 'xyz' | 'tms';
  /** Optional attribution HTML. */
  attribution?: string;
  minzoom?: number;
  maxzoom?: number;
  /** When false, the layer is added with `visibility: none`. */
  visible?: boolean;
}

/**
 * Options for a WMS-style raster tile layer driven by a
 * `<map-link rel="tile">` tref whose variables include four
 * viewport-corner location inputs (`{txmin},{tymin},{txmax},{tymax}`
 * with `position="…"`). The renderer wraps `templateUrl` behind a
 * `mapmlwmstile://` protocol handler that computes each tile's PCRS
 * (or GCRS) bbox from MapLibre's `z/x/y` and substitutes the corner
 * tokens per request.
 *
 * Every non-corner variable is already substituted into `templateUrl`
 * by the template engine before the caller reaches this method;
 * only `cornerMap`'s keys remain unresolved (plus MapLibre-native
 * `{z}`/`{x}`/`{y}` tokens if the tref referenced them).
 *
 * `unitsForCorners` picks which CS the corner tokens are substituted
 * in — `'pcrs'` (Web Mercator metres, EPSG:3857) or `'gcrs'` (WGS84
 * degrees, EPSG:4326). Matches the `units` attribute on the
 * `<map-input>`s that produced the tokens.
 */
export interface WmsTileLayerOptions {
  /** Stable id assigned by the caller; used by `removeLayer`. */
  id: string;
  /**
   * Tref with every non-corner variable already substituted. The
   * remaining `{name}` tokens are all keys of {@link cornerMap}. May
   * also contain MapLibre-native `{z}`/`{x}`/`{y}` tokens that the
   * outer tile URL template expands before the protocol handler runs.
   */
  templateUrl: string;
  /** Token name → which of the tile's four cardinal edges it resolves to. */
  cornerMap: Record<string, TileCorner>;
  /**
   * CS the corner tokens are substituted in. `'pcrs'` for Web Mercator
   * metres (WMS `CRS=EPSG:3857`), `'gcrs'` for WGS84 degrees
   * (`CRS=EPSG:4326`).
   */
  unitsForCorners: 'pcrs' | 'gcrs';
  /** Tile pixel size; defaults to 256. */
  tileSize?: number;
  /** `xyz` (default) or `tms` (y-flipped). */
  scheme?: 'xyz' | 'tms';
  /** Optional attribution HTML. */
  attribution?: string;
  minzoom?: number;
  maxzoom?: number;
  /** When false, the layer is added with `visibility: none`. */
  visible?: boolean;
}

/**
 * Options for a per-`<map-layer>` aggregated GeoJSON feature collection.
 *
 * The renderer maintains a single source per `id` and three "sub-layer"
 * ids derived from it — one each for polygon fill, polyline / polygon
 * stroke, and point — so a mixed feature collection renders in a single
 * pass without the author having to manage stack order. The composite
 * `id` is what the caller passes to {@link MapRenderer.setLayerVisibility}
 * / {@link MapRenderer.setLayerOpacity} / {@link MapRenderer.moveLayer};
 * the renderer fans the operation out across the sub-layers internally.
 */
export interface FeatureCollectionLayerOptions {
  /** Stable id assigned by the caller. */
  id: string;
  /** GeoJSON FeatureCollection to render. */
  data: GeoJSON.FeatureCollection;
  /** When false, the composite layer is added with `visibility: none`. */
  visible?: boolean;
  /** Optional attribution HTML (concatenated onto MapLibre's popover). */
  attribution?: string;
}

/**
 * Options for a WMS-style single-image overlay driven by a
 * `<map-link rel="image">` template.
 *
 * MapLibre's `type: "image"` source takes a URL + four corner
 * coordinates and stretches the image to fit. The corners are
 * `[lon, lat]` pairs in top-left, top-right, bottom-right, bottom-left
 * order — matches MapLibre's `ImageSourceSpecification.coordinates`
 * shape verbatim. Callers regenerate `url` and `coordinates` for the
 * current viewport on each `moveend` and pass them through
 * {@link MapRenderer.updateImageLayer}.
 */
export interface ImageLayerOptions {
  /** Stable id assigned by the caller; used by `updateImageLayer` / `removeLayer`. */
  id: string;
  /** Fully-substituted request URL. */
  url: string;
  /** Corner coordinates: `[top-left, top-right, bottom-right, bottom-left]` in `[lon, lat]`. */
  coordinates: [
    [number, number],
    [number, number],
    [number, number],
    [number, number]
  ];
  /** When false, the layer is added with `visibility: none`. */
  visible?: boolean;
  /** Optional attribution HTML. */
  attribution?: string;
}

/**
 * Just the mutable slice of {@link ImageLayerOptions} — everything a
 * per-`moveend` refresh cycle changes. Called from the `<map-link>`
 * moveend listener each time the viewport shifts.
 */
export interface ImageLayerUpdate {
  url: string;
  coordinates: [
    [number, number],
    [number, number],
    [number, number],
    [number, number]
  ];
}

/**
 * Renderer-agnostic contract that the MapML custom elements depend on.
 *
 * The MapLibre implementation lives in `./MapLibreRenderer.ts`. A future
 * Leaflet implementation could conform to the same interface so both renderers
 * can be exercised by the same MapML element layer.
 *
 * The interface will grow as porting work proceeds (image layers, feature
 * layers, control registration, event subscription, point/feature querying).
 */
export interface MapRenderer {
  init(options: RendererInitOptions): void | Promise<void>;
  setView(center: [number, number], zoom: number): void;
  destroy(): void;

  /** Resolves once the underlying map is ready to accept sources/layers. */
  whenReady(): Promise<void>;

  /**
   * Root of the renderer's `LayerGroup` tree. `<map-layer>` /
   * `<map-extent>` groups attach here (Stages 6–8); the id-keyed
   * `addXxxLayer` methods below are transitional adapters that
   * bookkeep handles in a side-map until element migration is
   * complete.
   */
  readonly root: LayerGroup;

  // ── factory API (Stages 6+ callers) ─────────────────────────────
  /**
   * Create a raster tile layer and return its handle. The handle
   * owns its MapLibre source + layer; callers add it to a
   * `LayerGroup` (which retains the reference) and call methods on
   * the handle directly instead of routing through id-keyed
   * renderer methods.
   */
  createRasterTileLayer(options: RasterTileLayerOptions): RendererLayer;
  createWmsTileLayer(options: WmsTileLayerOptions): RendererLayer;
  createImageLayer(options: ImageLayerOptions): ImageRendererLayer;
  createFeatureCollectionLayer(
    options: FeatureCollectionLayerOptions
  ): FeatureRendererLayer;

  /**
   * Look up the handle previously stored by an id-keyed `add…Layer`
   * adapter. Used by transitional element shims (`<map-extent>.registerChildLayer`
   * etc.) to forward id-based inputs into the handle-based `LayerGroup`
   * API. Deleted in Stage 9 alongside the id-keyed adapters.
   */
  getHandle(id: string): RendererLayer | undefined;

  // ── legacy id-keyed API (element-side callers, Stages 0–7) ──────
  //
  // Kept during element migration so `<map-link>` / `<map-layer>` /
  // `<map-extent>` code can migrate one at a time. These are
  // implemented as thin adapters on top of the factory API in
  // MapLibreRenderer.ts. Stage 9 deletes them entirely.

  addRasterTileLayer(options: RasterTileLayerOptions): void;
  /**
   * Register a `<map-link rel="tile">` layer whose tref requires
   * per-tile bbox substitution (WMS `GetMap`-per-tile shape). See
   * {@link WmsTileLayerOptions} for the payload shape.
   *
   * The renderer registers a `mapmlwmstile://` protocol handler on
   * first use; subsequent calls reuse the same handler. `removeLayer(id)`
   * unregisters the per-id template so the protocol handler stops
   * receiving requests for the removed layer.
   */
  addWmsTileLayer(options: WmsTileLayerOptions): void;
  /**
   * Register (or update) a composite GeoJSON feature layer. Passing an
   * existing `id` replaces the underlying source data without tearing
   * down the sub-layers, so subsequent `<map-feature>` insertions /
   * mutations don't blink the map.
   */
  addOrUpdateFeatureCollection(options: FeatureCollectionLayerOptions): void;
  /**
   * Register a WMS-style single-image overlay. Backed by MapLibre's
   * native `type: "image"` source; the raster layer produced by this
   * call is torn down (source and all) by {@link removeLayer}. Passing
   * an existing `id` is a no-op — callers use {@link updateImageLayer}
   * to swap the URL + coordinates on subsequent `moveend`s.
   */
  addImageLayer(options: ImageLayerOptions): void;
  /**
   * Refresh the URL + corner coordinates of an image layer previously
   * registered via {@link addImageLayer}. No-op when the id isn't
   * registered. Called from the `<map-link rel="image">` moveend
   * listener.
   */
  updateImageLayer(id: string, update: ImageLayerUpdate): void;
  removeLayer(id: string): void;
  /**
   * Move the layer with `id` so it renders above the layer with
   * `beforeId`, or to the top of the stack when `beforeId` is omitted.
   * No-op when `id` isn't registered. Used to keep the renderer's z-order
   * in sync with `<map-layer>` / `<map-extent>` DOM order after
   * drag-to-reorder in the layer control.
   */
  moveLayer(id: string, beforeId?: string): void;
  setLayerVisibility(id: string, visible: boolean): void;
  /** Opacity in [0..1]. For raster layers this maps to `raster-opacity`. */
  setLayerOpacity(id: string, opacity: number): void;

  /**
   * Publish the feature-focus set for `sourceId` — the composite
   * GeoJSON source's `<map-feature>` descriptors used by the
   * keyboard-focus proxy pipeline. Passing an empty array clears
   * the set (matches `removeLayer` semantics for feature composites).
   *
   * The renderer maintains one focus proxy `<button>` per item,
   * anchored to each feature's centroid inside the map container.
   * Ordering / sorting / tabindex-juggling is renderer-internal;
   * callers only ever describe the *set* of items eligible for
   * keyboard focus. See {@link FeatureFocusItem} for the item shape.
   *
   * Not part of the initial renderer contract (Leaflet already
   * exposes SVG-path focus targets natively) — added when the
   * MapLibre canvas port needed to fabricate the missing DOM. Any
   * future renderer that inherits per-feature DOM focus from its
   * geometry backing may safely no-op this method.
   */
  setFeatureFocusItems(sourceId: string, items: readonly FeatureFocusItem[]): void;

  /**
   * Apply a bundle of paint-property overrides to the fill / line /
   * circle sub-layers of a composite feature source. Callers pass the
   * output of
   * {@link ../core/paintExpressions.compilePaintOverrides}; the
   * renderer forwards each entry to `map.setPaintProperty(subId,
   * prop, expr)`. Properties absent from the bundle are reset to the
   * renderer's baseline defaults (kept in sync with
   * `DEFAULT_FEATURE_PAINT` in
   * `../core/paintExpressions.ts`), so removing a `<map-style>` block
   * restores the pre-style look without teardown.
   *
   * No-op when `sourceId` has no registered feature sub-layers
   * (matches `setLayerOpacity` / `setLayerVisibility` semantics for
   * an unknown id). Registered layers acquired *after* this call
   * inherit the last-applied overrides via the same wiring.
   *
   * Not part of the initial renderer contract — added when
   * `<map-style>` landed. Non-MapLibre renderers can no-op this
   * method if their feature painting is driven by a different
   * mechanism (e.g. SVG-CSS in a hypothetical Leaflet port).
   */
  setFeatureStyle(sourceId: string, overrides: PaintOverrides): void;

  /**
   * Open a content popup at `lngLat` with a sequence of feature-shaped
   * property bags. Same shape used by `<map-feature>` click popups:
   * `caption` + `propertiesHtml` + optional `centerLng` / `centerLat` /
   * `zoom` for the "Zoom to here" link. Consumed by
   * `<map-link rel="query">` to surface server-returned identify
   * responses without the caller having to know MapLibre's popup API.
   *
   * When `features.length > 1` the popup's nav bar renders the
   * `1/N` counter with enabled prev/next buttons that cycle through
   * the array. Single-entry arrays render as `1/1` with prev/next
   * disabled (matching the static feature-click popup shape).
   *
   * `index` (defaults to 0) is the entry displayed on open. Callers
   * typically pass 0; MapML.js's `rel="query"` opener starts at 0
   * too. Values are clamped to `[0, features.length - 1]`.
   *
   * Passing an empty `features` array is a no-op \u2014 the caller
   * should suppress the popup when the server returned nothing
   * interpretable.
   */
  openContentPopup(options: {
    lngLat: [number, number];
    features: ReadonlyArray<Record<string, unknown>>;
    index?: number;
  }): void;
}
