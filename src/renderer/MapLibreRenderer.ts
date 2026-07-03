import maplibregl, { type Map as MapLibreMap, type IControl, type ControlPosition } from 'maplibre-gl';

import type {
  FeatureCollectionLayerOptions,
  MapRenderer,
  RasterTileLayerOptions,
  RendererInitOptions
} from './MapRenderer';

const EMPTY_STYLE = {
  version: 8 as const,
  sources: {},
  layers: []
};

export class MapLibreRenderer implements MapRenderer {
  #map: MapLibreMap | undefined;
  #ready: Promise<void> | undefined;

  init({ container, projection, center, zoom, minZoom, maxZoom, controls, locale }: RendererInitOptions): void {
    const opts: maplibregl.MapOptions = {
      container,
      style: EMPTY_STYLE,
      center,
      zoom,
      attributionControl: false
    };
    if (minZoom !== undefined) opts.minZoom = minZoom;
    if (maxZoom !== undefined) opts.maxZoom = maxZoom;
    // MapLibre-native locale map. Keys use MapLibre's internal
    // namespace (`NavigationControl.ZoomIn` etc.); values are the
    // MapML locale strings the viewer resolved for us. Passing this at
    // Map creation is the only supported hook — subsequent locale
    // changes don't propagate to already-mounted stock controls.
    if (locale) opts.locale = locale;
    const map = new maplibregl.Map(opts);

    if (projection === 'GLOBE') {
      map.setProjection({ type: 'globe' });
    }

    this.#map = map;
    this.#ready = new Promise<void>((resolve) => {
      if (map.loaded()) {
        resolve();
      } else {
        map.once('load', () => resolve());
      }
    });

    // Controls are installed by the viewer once the renderer is ready,
    // so that custom controls (LayerControl, ReloadButton) get a stable
    // handle. The bare `controls` flag is left here as a no-op marker
    // for parity with the previous behaviour.
    void controls;
  }

  addControl(control: IControl, position?: ControlPosition): void {
    this.#requireMap().addControl(control, position);
  }

  removeControl(control: IControl): void {
    if (this.#map?.hasControl(control)) {
      this.#map.removeControl(control);
    }
  }

  setView(center: [number, number], zoom: number): void {
    this.#map?.jumpTo({ center, zoom });
  }

  destroy(): void {
    this.#map?.remove();
    this.#map = undefined;
    this.#ready = undefined;
  }

  whenReady(): Promise<void> {
    return this.#ready ?? Promise.reject(new Error('Renderer not initialised'));
  }

  addRasterTileLayer(options: RasterTileLayerOptions): void {
    const map = this.#requireMap();
    const {
      id,
      tiles,
      tileSize = 256,
      scheme = 'xyz',
      attribution,
      minzoom,
      maxzoom,
      visible = true
    } = options;

    if (map.getLayer(id)) {
      // Already registered; nothing to do.
      return;
    }

    const source: maplibregl.RasterSourceSpecification = {
      type: 'raster',
      tiles,
      tileSize,
      scheme,
      ...(attribution !== undefined ? { attribution } : {}),
      ...(minzoom !== undefined ? { minzoom } : {}),
      ...(maxzoom !== undefined ? { maxzoom } : {})
    };

    if (!map.getSource(id)) {
      map.addSource(id, source);
    }

    map.addLayer({
      id,
      type: 'raster',
      source: id,
      layout: { visibility: visible ? 'visible' : 'none' }
    });
  }

  addOrUpdateFeatureCollection(options: FeatureCollectionLayerOptions): void {
    const map = this.#requireMap();
    const { id, data, visible = true, attribution } = options;

    // Existing source → hot-swap its data, keep sub-layers intact.
    const existing = map.getSource(id);
    if (existing !== undefined) {
      if ((existing as maplibregl.GeoJSONSource).setData) {
        (existing as maplibregl.GeoJSONSource).setData(data);
      }
    } else {
      const source: maplibregl.GeoJSONSourceSpecification = {
        type: 'geojson',
        data,
        ...(attribution !== undefined ? { attribution } : {})
      };
      map.addSource(id, source);
    }

    const visLayout = { visibility: visible ? ('visible' as const) : ('none' as const) };
    const { fill, line, circle } = featureSubLayerIds(id);
    // Painter-order: fills at the bottom, then strokes, then points on top.
    if (!map.getLayer(fill)) {
      map.addLayer({
        id: fill,
        source: id,
        type: 'fill',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': '#3388ff', 'fill-opacity': 0.2 },
        layout: visLayout
      });
    }
    if (!map.getLayer(line)) {
      map.addLayer({
        id: line,
        source: id,
        type: 'line',
        filter: ['in', ['geometry-type'], ['literal', ['LineString', 'Polygon']]],
        paint: { 'line-color': '#3388ff', 'line-width': 3, 'line-opacity': 1 },
        layout: { ...visLayout, 'line-join': 'round', 'line-cap': 'round' }
      });
    }
    if (!map.getLayer(circle)) {
      map.addLayer({
        id: circle,
        source: id,
        type: 'circle',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-color': '#3388ff',
          'circle-radius': 5,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2
        },
        layout: visLayout
      });
    }
  }

  removeLayer(id: string): void {
    const map = this.#map;
    if (!map) return;
    // Composite feature layers register three MapLibre sub-layers
    // sharing a single source. Tear them all down when the composite
    // is removed; raster layers use `id` directly.
    const { fill, line, circle } = featureSubLayerIds(id);
    let removedComposite = false;
    for (const sub of [fill, line, circle]) {
      if (map.getLayer(sub)) {
        map.removeLayer(sub);
        removedComposite = true;
      }
    }
    if (!removedComposite && map.getLayer(id)) {
      map.removeLayer(id);
    }
    if (map.getSource(id)) {
      map.removeSource(id);
    }
  }

  moveLayer(id: string, beforeId?: string): void {
    const map = this.#map;
    if (!map) return;
    const ids = this.#compositeIds(id);
    if (ids.length === 0) return;
    let target: string | undefined;
    if (beforeId !== undefined) {
      // Move-before uses the composite's bottom-most sub-layer so
      // `id`'s stack lands strictly below `beforeId`.
      const beforeIds = this.#compositeIds(beforeId);
      target = beforeIds[0];
    }
    for (const sub of ids) {
      if (target !== undefined && map.getLayer(target)) {
        map.moveLayer(sub, target);
      } else {
        map.moveLayer(sub);
      }
    }
  }

  setLayerVisibility(id: string, visible: boolean): void {
    const map = this.#map;
    if (!map) return;
    for (const sub of this.#compositeIds(id)) {
      map.setLayoutProperty(sub, 'visibility', visible ? 'visible' : 'none');
    }
  }

  setLayerOpacity(id: string, opacity: number): void {
    const map = this.#map;
    if (!map) return;
    const clamped = Math.max(0, Math.min(1, opacity));
    // Single-layer path (raster) — keep the historical behaviour.
    const single = map.getLayer(id);
    if (single) {
      if (single.type === 'raster') {
        map.setPaintProperty(id, 'raster-opacity', clamped);
        return;
      }
    }
    // Composite feature-collection path — fan out to each sub-layer's
    // matching opacity paint property. Polygon fills keep their
    // baseline 20% translucency and scale down with the requested
    // opacity, so authors setting `opacity="0.5"` on a `<map-layer>`
    // end up with 10% polygon fill (matching MapML.js's default
    // FeatureLayer style).
    const { fill, line, circle } = featureSubLayerIds(id);
    if (map.getLayer(fill)) map.setPaintProperty(fill, 'fill-opacity', clamped * 0.2);
    if (map.getLayer(line)) map.setPaintProperty(line, 'line-opacity', clamped);
    if (map.getLayer(circle)) {
      map.setPaintProperty(circle, 'circle-opacity', clamped);
      map.setPaintProperty(circle, 'circle-stroke-opacity', clamped);
    }
  }

  /**
   * Return the concrete MapLibre layer ids backing a caller-supplied
   * composite `id`. For a raster layer this is `[id]`; for a feature
   * composite it's the fill/line/circle triple that exists on the map
   * (each may be missing until `addOrUpdateFeatureCollection` runs).
   */
  #compositeIds(id: string): string[] {
    const map = this.#map;
    if (!map) return [];
    if (map.getLayer(id)) return [id];
    const { fill, line, circle } = featureSubLayerIds(id);
    return [fill, line, circle].filter((sub) => map.getLayer(sub));
  }

  /** Escape hatch for early development; will be replaced by typed APIs. */
  get map(): MapLibreMap | undefined {
    return this.#map;
  }

  #requireMap(): MapLibreMap {
    if (!this.#map) {
      throw new Error('MapLibreRenderer.init() has not been called');
    }
    return this.#map;
  }
}

/**
 * Sub-layer ids derived from a composite feature-collection `id`. Each
 * concrete MapLibre layer suffixes its geometry role (`:fill`, `:line`,
 * `:circle`) so the composite `id` alone identifies the source and the
 * whole stack; the caller never needs to know the sub-layer names.
 */
function featureSubLayerIds(id: string): { fill: string; line: string; circle: string } {
  return {
    fill: `${id}:fill`,
    line: `${id}:line`,
    circle: `${id}:circle`
  };
}
