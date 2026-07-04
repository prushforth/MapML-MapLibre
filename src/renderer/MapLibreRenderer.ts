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
  /**
   * Shared popup for `<map-featurecaption>` hover / focus tooltips.
   * One popup is reused across every composite feature layer — MapML.js
   * gets the same shape from Leaflet's per-geometry
   * `bindTooltip(title, { interactive: true, sticky: true })` in
   * `MapFeatureLayer._geometryToLayer`, which lazily mounts one
   * tooltip element per feature. We collapse to a single instance
   * here because MapLibre's event model is layer-scoped, not
   * feature-scoped, and a single hover surface is all we ever
   * expose to the user at a time.
   */
  #featurePopup: maplibregl.Popup | undefined;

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
    this.#featurePopup?.remove();
    this.#featurePopup = undefined;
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
    // Every filter accepts BOTH the singular geometry type and its
    // `Multi*` sibling, because `['geometry-type']` on a GeoJSON
    // source returns the exact author-emitted type (e.g. `MultiPolygon`
    // stays `MultiPolygon`; MapLibre does not collapse it to `Polygon`
    // the way Mapbox Vector Tiles historically did). Omitting the
    // `Multi*` case would leave MultiPolygon features unfilled + un-
    // stroked, MultiLineString unstroked, and MultiPoint uncircled.
    if (!map.getLayer(fill)) {
      map.addLayer({
        id: fill,
        source: id,
        type: 'fill',
        filter: featureZoomFilter([
          'in',
          ['geometry-type'],
          ['literal', ['Polygon', 'MultiPolygon']]
        ]),
        paint: { 'fill-color': '#3388ff', 'fill-opacity': 0.2 },
        layout: visLayout
      });
      this.#bindFeatureHoverHandlers(fill);
    }
    if (!map.getLayer(line)) {
      map.addLayer({
        id: line,
        source: id,
        type: 'line',
        filter: featureZoomFilter([
          'in',
          ['geometry-type'],
          ['literal', ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']]
        ]),
        paint: { 'line-color': '#3388ff', 'line-width': 3, 'line-opacity': 1 },
        layout: { ...visLayout, 'line-join': 'round', 'line-cap': 'round' }
      });
      this.#bindFeatureHoverHandlers(line);
    }
    if (!map.getLayer(circle)) {
      map.addLayer({
        id: circle,
        source: id,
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
      this.#bindFeatureHoverHandlers(circle);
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
        this.#unbindFeatureHoverHandlers(sub);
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
    // Nothing sub-layered survives to fire mouseleave — retract the
    // caption popup so it doesn't linger over an empty map when the
    // last hovered composite goes away.
    if (!map.getStyle().layers.some((l) => /:(fill|line|circle)$/.test(l.id))) {
      this.#featurePopup?.remove();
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

  /**
   * Attach the reusable caption-tooltip handlers to a freshly-created
   * feature sub-layer. Called once per sub-layer at creation time in
   * `addOrUpdateFeatureCollection` — MapLibre re-fires `mouseenter` /
   * `mousemove` / `mouseleave` per layer even when the underlying
   * feature is the same, so a single set of handlers works across
   * fill / line / circle without deduplication.
   */
  #bindFeatureHoverHandlers(sub: string): void {
    const map = this.#map;
    if (!map) return;
    map.on('mouseenter', sub, this.#onFeatureEnter);
    map.on('mousemove', sub, this.#onFeatureMove);
    map.on('mouseleave', sub, this.#onFeatureLeave);
  }

  /**
   * Detach the caption-tooltip handlers before dropping a sub-layer.
   * MapLibre keys listeners by (event, layerId, handler); calling
   * `off` with the same triple removes exactly the binding we set in
   * {@link #bindFeatureHoverHandlers}.
   */
  #unbindFeatureHoverHandlers(sub: string): void {
    const map = this.#map;
    if (!map) return;
    map.off('mouseenter', sub, this.#onFeatureEnter);
    map.off('mousemove', sub, this.#onFeatureMove);
    map.off('mouseleave', sub, this.#onFeatureLeave);
  }

  #onFeatureEnter = (e: maplibregl.MapLayerMouseEvent): void => {
    const map = this.#map;
    if (!map) return;
    map.getCanvas().style.cursor = 'pointer';
    // Defer to the shared painter-order pick so the topmost feature
    // wins when concentric layers overlap (e.g. a point on top of a
    // polygon fill — MapLibre fires `mouseenter` per layer with no
    // ordering guarantee, so we can't just use `e.features[0]`).
    this.#updateFeaturePopupFromCursor(e);
  };

  #onFeatureMove = (e: maplibregl.MapLayerMouseEvent): void => {
    this.#updateFeaturePopupFromCursor(e);
  };

  #onFeatureLeave = (e: maplibregl.MapLayerMouseEvent): void => {
    const map = this.#map;
    if (!map) return;
    // The pointer may still be inside a lower-stacked feature layer
    // (e.g. leaving a Point but still hovering the underlying Polygon
    // fill). Re-query and keep the popup up on that feature's caption
    // rather than blindly retracting.
    const picked = this.#pickTopFeatureAtCursor(e);
    if (picked !== null) {
      this.#featurePopup?.setLngLat(e.lngLat).setText(picked);
      return;
    }
    map.getCanvas().style.cursor = '';
    this.#featurePopup?.remove();
  };

  /**
   * Update (or open) the feature-caption popup with whatever the
   * topmost captioned feature under the cursor is. No-op when nothing
   * under the cursor carries a caption — MapLibre's own mouseleave
   * will retract the popup once the pointer clears every feature
   * layer.
   */
  #updateFeaturePopupFromCursor(e: maplibregl.MapLayerMouseEvent): void {
    const map = this.#map;
    if (!map) return;
    const caption = this.#pickTopFeatureAtCursor(e);
    if (caption === null) return;
    this.#ensureFeaturePopup().setLngLat(e.lngLat).setText(caption).addTo(map);
  }

  /**
   * Query every registered feature sub-layer at the cursor and return
   * the topmost feature's caption. Preference order is
   * point (circle) → linestring (line) → polygon (fill), matching
   * MapML.js's Leaflet behaviour where marker DOM sits above vector
   * SVG and so wins the tooltip race even when a background polygon
   * covers the same pixel. Within each geometry role, painter order
   * still applies (later-added layer on top). Returns `null` when
   * nothing under the cursor carries a caption.
   */
  #pickTopFeatureAtCursor(e: maplibregl.MapLayerMouseEvent): string | null {
    const map = this.#map;
    if (!map) return null;
    // Bucket sub-layers by geometry role so the query pass can walk
    // circles first, then lines, then fills — a small hit target
    // should never be masked by a large polygon underneath it.
    const roles: { circle: string[]; line: string[]; fill: string[] } = {
      circle: [],
      line: [],
      fill: []
    };
    for (const l of map.getStyle().layers) {
      const m = /:(fill|line|circle)$/.exec(l.id);
      if (!m) continue;
      roles[m[1] as 'fill' | 'line' | 'circle'].push(l.id);
    }
    for (const bucket of [roles.circle, roles.line, roles.fill]) {
      if (bucket.length === 0) continue;
      const hits = map.queryRenderedFeatures(e.point, { layers: bucket });
      for (const hit of hits) {
        const caption = hit.properties?.caption;
        if (typeof caption === 'string' && caption !== '') return caption;
      }
    }
    return null;
  }

  #ensureFeaturePopup(): maplibregl.Popup {
    if (!this.#featurePopup) {
      this.#featurePopup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        className: 'mapml-feature-caption-popup',
        // Nudge the anchor up a hair so a point's tooltip doesn't
        // sit directly on the cursor and steal `mouseleave`. Matches
        // Leaflet's default tooltip offset for the top anchor.
        offset: 8
      });
    }
    return this.#featurePopup;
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

/**
 * Wrap a geometry-role filter with per-feature zoom gating. Each
 * `<map-feature>` bakes its resolved `min` / `max` (from the element's
 * attributes, its `<map-layer>`'s `<map-meta name="zoom">`, or the
 * projection defaults) into its GeoJSON `properties`, so a data-driven
 * filter reproduces MapML.js's per-feature `_checkRender` gate. MapLibre
 * re-evaluates filters that reference `["zoom"]` at every integer zoom
 * crossing, matching Leaflet's `_validateRendering` cadence for
 * user-visible pop-in / pop-out. The bare `["zoom"]` must be the first
 * argument of its comparison (MapLibre inherits Mapbox's restriction).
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
