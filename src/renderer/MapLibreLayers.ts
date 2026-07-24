import type maplibregl from 'maplibre-gl';

import type { RendererLayer } from '../core/LayerGroup';
import type { ImageRendererLayer } from '../core/RendererHandles';
import type { MapLibreMapLike } from './mapLibreMap';
import {
  ensureMapmlWmsTileProtocol,
  MAPML_WMS_TILE_PROTOCOL,
  mapmlWmsTileRegistry
} from './mapLibreWmsProtocol';
import type {
  ImageLayerOptions,
  ImageLayerUpdate,
  RasterTileLayerOptions,
  WmsTileLayerOptions
} from './MapRenderer';

// Re-export the WMS registry so tests + adapter code can inspect it
// without importing the protocol module directly.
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
