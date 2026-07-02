import maplibregl, { type Map as MapLibreMap, type IControl, type ControlPosition } from 'maplibre-gl';

import type {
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

  removeLayer(id: string): void {
    const map = this.#map;
    if (!map) return;
    if (map.getLayer(id)) {
      map.removeLayer(id);
    }
    if (map.getSource(id)) {
      map.removeSource(id);
    }
  }

  moveLayer(id: string, beforeId?: string): void {
    const map = this.#map;
    if (!map || !map.getLayer(id)) return;
    // MapLibre's own `moveLayer(id)` (without `beforeId`) places the
    // layer at the top of the stack; with `beforeId` it inserts before
    // that layer, matching the JSDoc on the interface.
    if (beforeId !== undefined && !map.getLayer(beforeId)) {
      map.moveLayer(id);
      return;
    }
    map.moveLayer(id, beforeId);
  }

  setLayerVisibility(id: string, visible: boolean): void {
    const map = this.#map;
    if (!map || !map.getLayer(id)) return;
    map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  }

  setLayerOpacity(id: string, opacity: number): void {
    const map = this.#map;
    if (!map) return;
    const layer = map.getLayer(id);
    if (!layer) return;
    const clamped = Math.max(0, Math.min(1, opacity));
    if (layer.type === 'raster') {
      map.setPaintProperty(id, 'raster-opacity', clamped);
    }
    // Other layer types (vector, fill, symbol, …) will be added as the
    // renderer grows past raster tiles.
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
