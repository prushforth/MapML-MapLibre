import type maplibregl from 'maplibre-gl';

import type { RendererLayer } from '../core/LayerGroup';
import type {
  FeatureRendererLayer,
  FocusItemDraft,
  ImageRendererLayer
} from '../core/RendererHandles';
import {
  DEFAULT_FEATURE_PAINT,
  type PaintOverrides
} from '../core/paintExpressions';
import type { MapLibreMapLike } from './mapLibreMap';
import {
  ensureMapmlWmsTileProtocol,
  MAPML_WMS_TILE_PROTOCOL,
  mapmlWmsTileRegistry
} from './mapLibreWmsProtocol';
import type {
  FeatureCollectionLayerOptions,
  ImageLayerOptions,
  ImageLayerUpdate,
  RasterTileLayerOptions,
  WmsTileLayerOptions
} from './MapRenderer';

// Re-export for tests + adapter code that would otherwise reach into
// the internal helpers.
export { mapmlWmsTileRegistry } from './mapLibreWmsProtocol';

/**
 * Compute MapLibre's `beforeId` argument for the semantic "place
 * `movingId` immediately above `belowId`". MapLibre's `moveLayer`
 * signature is "move `id` to be *before* `beforeId`" — where "before"
 * means "beneath" in z-order. So to end up **above** `belowId`, we
 * need to pass the id of the layer currently sitting just above
 * `belowId` as `beforeId`. If nothing sits above `belowId`, we're
 * moving to the top, which is expressed as `beforeId === undefined`.
 *
 * Skips over `movingId` itself when walking the stack — the caller
 * may already be positioned above `belowId`, in which case the next
 * layer above `belowId` is the one currently above the caller.
 */
function beforeIdForMoveAbove(
  map: MapLibreMapLike,
  movingId: string,
  belowStackingId: string
): string | undefined {
  const layers = map.getStyle().layers;
  const belowIdx = layers.findIndex((l) => l.id === belowStackingId);
  if (belowIdx < 0) return undefined;
  for (let i = belowIdx + 1; i < layers.length; i++) {
    const candidate = layers[i]!.id;
    if (candidate !== movingId) return candidate;
  }
  return undefined;
}

/**
 * Handle-class family that owns per-layer MapLibre state. Extracted
 * from `MapLibreRenderer`'s id-keyed methods so the tree-owning code
 * in `<map-extent>` / `<map-layer>` (Stages 6–8) can retain a handle
 * instead of a string id + parallel renderer method call.
 *
 * Every handle:
 *   - constructs its MapLibre source + layer in the constructor,
 *   - implements `setVisible` / `setOpacity` / `moveAbove` / `remove`
 *     against the same `MapLibreMapLike` reference,
 *   - is safe to `remove()` more than once (idempotent teardown).
 *
 * The FeatureCollection handle lives in a follow-up commit (its
 * composite fill/line/circle sub-layer semantics warrant a dedicated
 * red→green cycle).
 */

/**
 * `<map-link rel="tile">` \u2192 one raster source + one raster layer.
 * The simplest handle: no per-instance state beyond `id` + the map
 * reference; every op is a one-line MapLibre call.
 */
export class MapLibreRasterTileHandle implements RendererLayer {
  readonly id: string;
  readonly kind = 'raster-tile' as const;
  readonly topStackingId: string;
  #map: MapLibreMapLike;

  constructor(map: MapLibreMapLike, options: RasterTileLayerOptions) {
    this.#map = map;
    this.id = options.id;
    this.topStackingId = options.id;
    const {
      tiles,
      tileSize = 256,
      scheme = 'xyz',
      attribution,
      minzoom,
      maxzoom,
      visible = true
    } = options;

    const source: maplibregl.RasterSourceSpecification = {
      type: 'raster',
      tiles,
      tileSize,
      scheme,
      ...(attribution !== undefined ? { attribution } : {}),
      ...(minzoom !== undefined ? { minzoom } : {}),
      ...(maxzoom !== undefined ? { maxzoom } : {})
    };
    map.addSource(this.id, source);

    map.addLayer({
      id: this.id,
      type: 'raster',
      source: this.id,
      layout: { visibility: visible ? 'visible' : 'none' }
    });
  }

  setVisible(visible: boolean): void {
    if (!this.#map.getLayer(this.id)) return;
    this.#map.setLayoutProperty(
      this.id,
      'visibility',
      visible ? 'visible' : 'none'
    );
  }

  setOpacity(opacity: number): void {
    if (!this.#map.getLayer(this.id)) return;
    this.#map.setPaintProperty(this.id, 'raster-opacity', opacity);
  }

  moveAbove(below?: RendererLayer): void {
    if (!this.#map.getLayer(this.id)) return;
    const beforeId =
      below === undefined
        ? undefined
        : beforeIdForMoveAbove(this.#map, this.id, below.topStackingId);
    this.#map.moveLayer(this.id, beforeId);
  }

  remove(): void {
    if (this.#map.getLayer(this.id)) this.#map.removeLayer(this.id);
    if (this.#map.getSource(this.id)) this.#map.removeSource(this.id);
  }
}

/**
 * `<map-link rel="tile">` WMS-per-tile variant. Shares the raster
 * handle's shape but additionally registers a per-id entry in the
 * module-global {@link mapmlWmsTileRegistry} so the shared
 * `mapmlwmstile://` protocol handler can resolve tile requests.
 */
export class MapLibreWmsTileHandle implements RendererLayer {
  readonly id: string;
  readonly kind = 'wms-tile' as const;
  readonly topStackingId: string;
  #map: MapLibreMapLike;

  constructor(map: MapLibreMapLike, options: WmsTileLayerOptions) {
    this.#map = map;
    this.id = options.id;
    this.topStackingId = options.id;
    const {
      templateUrl,
      cornerMap,
      unitsForCorners,
      tileSize = 256,
      scheme = 'xyz',
      attribution,
      minzoom,
      maxzoom,
      visible = true
    } = options;

    ensureMapmlWmsTileProtocol();
    mapmlWmsTileRegistry.set(this.id, {
      templateUrl,
      cornerMap,
      unitsForCorners,
      scheme,
      tileSize
    });

    // MapLibre expands `{z}/{x}/{y}` (and `{-y}` for tms schemes) in
    // the outer wrapper URL before calling the protocol handler, so
    // the handler receives the concrete numeric coordinates in the
    // URL path.
    const wrappedTiles = [
      `${MAPML_WMS_TILE_PROTOCOL}://${encodeURIComponent(this.id)}/{z}/{x}/{y}`
    ];

    const source: maplibregl.RasterSourceSpecification = {
      type: 'raster',
      tiles: wrappedTiles,
      tileSize,
      scheme,
      ...(attribution !== undefined ? { attribution } : {}),
      ...(minzoom !== undefined ? { minzoom } : {}),
      ...(maxzoom !== undefined ? { maxzoom } : {})
    };
    map.addSource(this.id, source);

    map.addLayer({
      id: this.id,
      type: 'raster',
      source: this.id,
      layout: { visibility: visible ? 'visible' : 'none' }
    });
  }

  setVisible(visible: boolean): void {
    if (!this.#map.getLayer(this.id)) return;
    this.#map.setLayoutProperty(
      this.id,
      'visibility',
      visible ? 'visible' : 'none'
    );
  }

  setOpacity(opacity: number): void {
    if (!this.#map.getLayer(this.id)) return;
    this.#map.setPaintProperty(this.id, 'raster-opacity', opacity);
  }

  moveAbove(below?: RendererLayer): void {
    if (!this.#map.getLayer(this.id)) return;
    const beforeId =
      below === undefined
        ? undefined
        : beforeIdForMoveAbove(this.#map, this.id, below.topStackingId);
    this.#map.moveLayer(this.id, beforeId);
  }

  remove(): void {
    if (this.#map.getLayer(this.id)) this.#map.removeLayer(this.id);
    if (this.#map.getSource(this.id)) this.#map.removeSource(this.id);
    mapmlWmsTileRegistry.delete(this.id);
  }
}

/**
 * `<map-link rel="image">` \u2192 one MapLibre `image` source + one
 * raster layer with `raster-fade-duration: 0`. `update()` refreshes
 * the source's URL + corner coordinates on the per-`moveend` cadence
 * driven by `<map-link>`'s move listener.
 *
 * Attribution routes through the *layer* metadata rather than the
 * source spec because `ImageSourceSpecification` doesn't declare an
 * `attribution` field \u2014 our `MapmlAttributionControl` walks raster
 * layers looking for a `mapml:attribution` metadata key.
 */
export class MapLibreImageHandle implements ImageRendererLayer {
  readonly id: string;
  readonly kind = 'image' as const;
  readonly topStackingId: string;
  #map: MapLibreMapLike;

  constructor(map: MapLibreMapLike, options: ImageLayerOptions) {
    this.#map = map;
    this.id = options.id;
    this.topStackingId = options.id;
    const { url, coordinates, visible = true, attribution } = options;

    const source: maplibregl.ImageSourceSpecification = {
      type: 'image',
      url,
      coordinates
    };
    map.addSource(this.id, source);

    const layerSpec: maplibregl.RasterLayerSpecification = {
      id: this.id,
      type: 'raster',
      source: this.id,
      layout: { visibility: visible ? 'visible' : 'none' },
      paint: { 'raster-fade-duration': 0 }
    };
    if (attribution !== undefined) {
      layerSpec.metadata = { 'mapml:attribution': attribution };
    }
    map.addLayer(layerSpec);
  }

  setVisible(visible: boolean): void {
    if (!this.#map.getLayer(this.id)) return;
    this.#map.setLayoutProperty(
      this.id,
      'visibility',
      visible ? 'visible' : 'none'
    );
  }

  setOpacity(opacity: number): void {
    if (!this.#map.getLayer(this.id)) return;
    this.#map.setPaintProperty(this.id, 'raster-opacity', opacity);
  }

  moveAbove(below?: RendererLayer): void {
    if (!this.#map.getLayer(this.id)) return;
    const beforeId =
      below === undefined
        ? undefined
        : beforeIdForMoveAbove(this.#map, this.id, below.topStackingId);
    this.#map.moveLayer(this.id, beforeId);
  }

  update(payload: ImageLayerUpdate): void {
    const source = this.#map.getSource(this.id);
    if (!source) return;
    const imageSource = source as maplibregl.ImageSource;
    // `updateImage` accepts either `{ url }`, `{ coordinates }`, or
    // both. Passing both in a single call skips the intermediate
    // fetch-with-stale-coords state.
    imageSource.updateImage({
      url: payload.url,
      coordinates: payload.coordinates
    });
  }

  remove(): void {
    if (this.#map.getLayer(this.id)) this.#map.removeLayer(this.id);
    if (this.#map.getSource(this.id)) this.#map.removeSource(this.id);
  }
}

// ─── Feature composite (fill / line / circle sub-layers) ──────────

/**
 * Sub-layer ids derived from a composite feature-collection `id`. Each
 * concrete MapLibre layer suffixes its geometry role (`:fill`, `:line`,
 * `:circle`) so the composite `id` alone identifies the source and the
 * whole stack; the caller never needs to know the sub-layer names.
 */
export function featureSubLayerIds(
  id: string
): { fill: string; line: string; circle: string } {
  return {
    fill: `${id}:fill`,
    line: `${id}:line`,
    circle: `${id}:circle`
  };
}

/**
 * Wrap a geometry-role filter with per-feature zoom gating. Each
 * `<map-feature>` bakes its resolved `min` / `max` into its GeoJSON
 * `properties`, so a data-driven filter reproduces MapML.js's
 * per-feature `_checkRender` gate. MapLibre re-evaluates filters that
 * reference `["zoom"]` at every integer zoom crossing.
 */
function featureZoomFilter(
  geomFilter: maplibregl.ExpressionSpecification
): maplibregl.ExpressionSpecification {
  return [
    'all',
    geomFilter,
    ['>=', ['zoom'], ['get', 'min']],
    ['<=', ['zoom'], ['get', 'max']]
  ];
}

const EMPTY_OVERRIDES: PaintOverrides = { fill: {}, line: {}, circle: {} };

/**
 * Environment passed into every `MapLibreFeatureHandle` so it can
 * delegate cross-cutting concerns (hover / click event handling,
 * keyboard-focus publication, "last composite gone" cleanup) back to
 * the owning renderer without importing it.
 */
export interface FeatureHandleEnvironment {
  onFeatureEnter: (e: maplibregl.MapLayerMouseEvent) => void;
  onFeatureMove: (e: maplibregl.MapLayerMouseEvent) => void;
  onFeatureLeave: (e: maplibregl.MapLayerMouseEvent) => void;
  onFeatureClick: (e: maplibregl.MapLayerMouseEvent) => void;
  /**
   * Publisher for keyboard-focus items. Called with `(sourceId,
   * items)` on every `setFocusItems` and with `(sourceId, [])` on
   * `remove` so proxies drop out of the tab order. Optional so
   * unit tests that don't exercise focus can skip it.
   */
  publishFocusItems?: (
    sourceId: string,
    items: readonly FocusItemDraft[]
  ) => void;
  /**
   * Fired after `remove()` if the map no longer carries any composite
   * feature sub-layer (`*:fill|:line|:circle`). Renderers use this to
   * retract shared hover / content popups that would otherwise linger
   * over an empty map.
   */
  onLastCompositeRemoved?: () => void;
}

function clampOpacity(o: number): number {
  if (!Number.isFinite(o)) return 1;
  if (o < 0) return 0;
  if (o > 1) return 1;
  return o;
}

/**
 * `<map-layer>`'s aggregated GeoJSON composite. One geojson source
 * shared by three sub-layers (fill / line / circle), each with its
 * own geometry-role + zoom-range filter and its own hover / click
 * bindings.
 *
 * `topStackingId` is the circle sub-layer id — circle is drawn on
 * top of line, which is drawn on top of fill (painter order).
 */
export class MapLibreFeatureHandle implements FeatureRendererLayer {
  readonly id: string;
  readonly kind = 'feature-collection' as const;
  readonly topStackingId: string;
  #map: MapLibreMapLike;
  #env: FeatureHandleEnvironment;
  #sub: { fill: string; line: string; circle: string };
  #cachedStyle: PaintOverrides = EMPTY_OVERRIDES;
  /** Track binding tuples so `off()` can pass the exact-same handler reference. */
  #bindings: Array<{
    type: string;
    layerId: string;
    listener: (e: maplibregl.MapLayerMouseEvent) => void;
  }> = [];

  constructor(
    map: MapLibreMapLike,
    env: FeatureHandleEnvironment,
    options: FeatureCollectionLayerOptions
  ) {
    this.#map = map;
    this.#env = env;
    this.id = options.id;
    this.#sub = featureSubLayerIds(this.id);
    this.topStackingId = this.#sub.circle;

    const { data, visible = true, attribution } = options;
    const source: maplibregl.GeoJSONSourceSpecification = {
      type: 'geojson',
      data,
      ...(attribution !== undefined ? { attribution } : {})
    };
    map.addSource(this.id, source);

    const visLayout = {
      visibility: (visible ? 'visible' : 'none') as 'visible' | 'none'
    };
    // Painter-order: fills at the bottom, then strokes, then points on
    // top. Every filter accepts BOTH the singular geometry type and its
    // `Multi*` sibling (a GeoJSON source's `['geometry-type']` returns
    // the exact author-emitted type — no Multi* collapse).
    map.addLayer({
      id: this.#sub.fill,
      source: this.id,
      type: 'fill',
      filter: featureZoomFilter([
        'in',
        ['geometry-type'],
        ['literal', ['Polygon', 'MultiPolygon']]
      ]),
      paint: { 'fill-color': '#3388ff', 'fill-opacity': 0.2 },
      layout: visLayout
    });
    map.addLayer({
      id: this.#sub.line,
      source: this.id,
      type: 'line',
      filter: featureZoomFilter([
        'in',
        ['geometry-type'],
        ['literal', ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']]
      ]),
      paint: { 'line-color': '#3388ff', 'line-width': 3, 'line-opacity': 1 },
      layout: { ...visLayout, 'line-join': 'round', 'line-cap': 'round' }
    });
    map.addLayer({
      id: this.#sub.circle,
      source: this.id,
      type: 'circle',
      filter: featureZoomFilter([
        'in',
        ['geometry-type'],
        ['literal', ['Point', 'MultiPoint']]
      ]),
      paint: {
        'circle-color': '#3388ff',
        'circle-radius': 5,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2
      },
      layout: visLayout
    });

    // Bind hover / click handlers to every sub-layer. MapLibre keys
    // listeners by (event, layerId, handler) so we track the exact
    // handler triple to allow precise `off()` on remove.
    for (const layerId of [this.#sub.fill, this.#sub.line, this.#sub.circle]) {
      this.#bind('mouseenter', layerId, env.onFeatureEnter);
      this.#bind('mousemove', layerId, env.onFeatureMove);
      this.#bind('mouseleave', layerId, env.onFeatureLeave);
      this.#bind('click', layerId, env.onFeatureClick);
    }
  }

  setData(data: GeoJSON.FeatureCollection): void {
    const source = this.#map.getSource(this.id);
    if (!source) return;
    const geojson = source as maplibregl.GeoJSONSource;
    geojson.setData(data);
    // Re-apply cached style so a mid-cycle setData doesn't leave the
    // sub-layers on their defaults. MapLibre preserves paint through
    // setData in practice, but a future refactor that tears down +
    // re-adds sub-layers on data change would silently revert; the
    // re-apply is cheap insurance.
    this.setStyle(this.#cachedStyle);
  }

  setStyle(overrides: PaintOverrides): void {
    this.#cachedStyle = overrides;
    const { fill, line, circle } = this.#sub;
    const map = this.#map;

    if (map.getLayer(fill)) {
      map.setPaintProperty(
        fill,
        'fill-color',
        overrides.fill['fill-color'] ?? DEFAULT_FEATURE_PAINT['fill-color']
      );
      map.setPaintProperty(
        fill,
        'fill-opacity',
        overrides.fill['fill-opacity'] ?? DEFAULT_FEATURE_PAINT['fill-opacity']
      );
    }
    if (map.getLayer(line)) {
      map.setPaintProperty(
        line,
        'line-color',
        overrides.line['line-color'] ?? DEFAULT_FEATURE_PAINT['line-color']
      );
      map.setPaintProperty(
        line,
        'line-opacity',
        overrides.line['line-opacity'] ?? DEFAULT_FEATURE_PAINT['line-opacity']
      );
      map.setPaintProperty(
        line,
        'line-width',
        overrides.line['line-width'] ?? DEFAULT_FEATURE_PAINT['line-width']
      );
      // `line-dasharray` has no meaningful baseline (undefined → solid).
      // Only push when the override provides a value — otherwise let
      // MapLibre keep its own default.
      if (overrides.line['line-dasharray'] !== undefined) {
        map.setPaintProperty(
          line,
          'line-dasharray',
          overrides.line['line-dasharray']
        );
      }
    }
    if (map.getLayer(circle)) {
      map.setPaintProperty(
        circle,
        'circle-color',
        overrides.circle['circle-color'] ?? DEFAULT_FEATURE_PAINT['circle-color']
      );
      map.setPaintProperty(
        circle,
        'circle-radius',
        overrides.circle['circle-radius'] ?? DEFAULT_FEATURE_PAINT['circle-radius']
      );
      map.setPaintProperty(
        circle,
        'circle-stroke-color',
        overrides.circle['circle-stroke-color'] ??
          DEFAULT_FEATURE_PAINT['circle-stroke-color']
      );
      map.setPaintProperty(
        circle,
        'circle-stroke-width',
        overrides.circle['circle-stroke-width'] ??
          DEFAULT_FEATURE_PAINT['circle-stroke-width']
      );
      map.setPaintProperty(
        circle,
        'circle-stroke-opacity',
        overrides.circle['circle-stroke-opacity'] ??
          DEFAULT_FEATURE_PAINT['circle-stroke-opacity']
      );
    }
  }

  setFocusItems(items: readonly FocusItemDraft[]): void {
    this.#env.publishFocusItems?.(this.id, items);
  }

  setAttribution(_attribution: string | undefined): void {
    // MapLibre doesn't expose a stable live-update API for source
    // attribution; the initial value from `options.attribution` is
    // baked into the source spec at construction. Callers should pass
    // attribution in `FeatureCollectionLayerOptions` at construction
    // whenever possible.
    void _attribution;
  }

  setVisible(visible: boolean): void {
    const value = visible ? 'visible' : 'none';
    for (const sub of [this.#sub.fill, this.#sub.line, this.#sub.circle]) {
      if (this.#map.getLayer(sub)) {
        this.#map.setLayoutProperty(sub, 'visibility', value);
      }
    }
  }

  setOpacity(opacity: number): void {
    const clamped = clampOpacity(opacity);
    const { fill, line, circle } = this.#sub;
    const map = this.#map;
    // Polygon fills keep their baseline 20% translucency and scale
    // down with the requested opacity, so authors setting
    // `opacity="0.5"` on a `<map-layer>` end up with 10% polygon
    // fill (matches MapML.js's default FeatureLayer style).
    if (map.getLayer(fill)) {
      map.setPaintProperty(fill, 'fill-opacity', clamped * 0.2);
    }
    if (map.getLayer(line)) {
      map.setPaintProperty(line, 'line-opacity', clamped);
    }
    if (map.getLayer(circle)) {
      map.setPaintProperty(circle, 'circle-opacity', clamped);
      map.setPaintProperty(circle, 'circle-stroke-opacity', clamped);
    }
  }

  moveAbove(below?: RendererLayer): void {
    // Composite move: fill first (positioned above `below`), then
    // line above fill, then circle above line. Result: fill/line/
    // circle sit contiguously above `below`'s top-most sub-layer,
    // preserving painter order.
    const { fill, line, circle } = this.#sub;
    if (!this.#map.getLayer(fill)) return;
    const anchorId =
      below === undefined
        ? undefined
        : beforeIdForMoveAbove(this.#map, fill, below.topStackingId);
    this.#map.moveLayer(fill, anchorId);
    if (this.#map.getLayer(line)) {
      const nextAnchor = beforeIdForMoveAbove(this.#map, line, fill);
      this.#map.moveLayer(line, nextAnchor);
    }
    if (this.#map.getLayer(circle)) {
      const nextAnchor = beforeIdForMoveAbove(this.#map, circle, line);
      this.#map.moveLayer(circle, nextAnchor);
    }
  }

  remove(): void {
    // Unbind hover / click handlers before dropping the layers so
    // MapLibre doesn't fire a stale mouseleave against a removed
    // sub-layer.
    for (const b of this.#bindings) {
      this.#map.off(b.type, b.layerId, b.listener);
    }
    this.#bindings.length = 0;
    for (const sub of [this.#sub.fill, this.#sub.line, this.#sub.circle]) {
      if (this.#map.getLayer(sub)) this.#map.removeLayer(sub);
    }
    if (this.#map.getSource(this.id)) this.#map.removeSource(this.id);
    // Drop keyboard-focus proxies for this composite so Tab doesn't
    // land on a stale entry pointing at a removed feature.
    this.#env.publishFocusItems?.(this.id, []);
    // If the map now carries no composite sub-layers at all, let the
    // renderer retract shared popups / etc.
    if (
      !this.#map.getStyle().layers.some((l) => /:(fill|line|circle)$/.test(l.id))
    ) {
      this.#env.onLastCompositeRemoved?.();
    }
  }

  // ── internals ───────────────────────────────────────────────────

  #bind(
    type: string,
    layerId: string,
    listener: (e: maplibregl.MapLayerMouseEvent) => void
  ): void {
    this.#map.on(type, layerId, listener);
    this.#bindings.push({ type, layerId, listener });
  }
}
