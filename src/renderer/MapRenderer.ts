import type { MapmlProjection } from '../core/projection';
import type { Locale } from '../i18n/locale';
import type { FeatureFocusItem } from './FeatureFocusIndex';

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

  addRasterTileLayer(options: RasterTileLayerOptions): void;
  /**
   * Register (or update) a composite GeoJSON feature layer. Passing an
   * existing `id` replaces the underlying source data without tearing
   * down the sub-layers, so subsequent `<map-feature>` insertions /
   * mutations don't blink the map.
   */
  addOrUpdateFeatureCollection(options: FeatureCollectionLayerOptions): void;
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
}
