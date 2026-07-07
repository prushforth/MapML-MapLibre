import maplibregl, { type Map as MapLibreMap, type IControl, type ControlPosition } from 'maplibre-gl';

import type {
  FeatureCollectionLayerOptions,
  ImageLayerOptions,
  ImageLayerUpdate,
  MapRenderer,
  RasterTileLayerOptions,
  RendererInitOptions,
  WmsTileLayerOptions
} from './MapRenderer';
import { FeatureFocusIndex, type FeatureFocusItem } from './FeatureFocusIndex';
import type { Locale } from '../i18n/locale';
import { defaultLocale } from '../i18n/locale';
import { osmtilePcrsToGcrs, osmtileTilematrixToPcrs } from '../core/crs';
import type { TileCorner } from '../core/template';
import {
  DEFAULT_FEATURE_PAINT,
  type PaintOverrides
} from '../core/paintExpressions';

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

  /**
   * Click-scoped popup for `<map-properties>` content. A separate
   * instance from {@link #featurePopup} so hover-caption + click-open
   * can coexist without stomping each other (MapLibre's `Popup` is
   * single-shot: `addTo` on one anchor point retracts a previous
   * anchor). Reused across clicks so a second feature-click replaces
   * the first popup rather than stacking.
   */
  #featureContentPopup: maplibregl.Popup | undefined;

  /**
   * Keyboard-focus index for `<map-feature>`s. Owns the invisible
   * proxy-button DOM that gives canvas-drawn features a place in the
   * tab order — the same role Leaflet's SVG paths play for MapML.js.
   * Instantiated on {@link init} and torn down in {@link destroy}.
   */
  #featureFocusIndex: FeatureFocusIndex | undefined;

  /**
   * Cached per-source paint overrides published by
   * {@link setFeatureStyle}. Retained so
   * {@link addOrUpdateFeatureCollection} can re-apply them on the
   * fill / line / circle sub-layers whenever the source is
   * (re-)registered — otherwise a `<map-feature>` mutation that
   * happens *after* the style was published would silently revert
   * the paint.
   */
  #featureStyleOverrides = new Map<string, PaintOverrides>();

  /**
   * The proxy element (if any) that opened the currently-visible
   * content popup. Cleared on popup close. When Escape / Tab-out
   * dismisses the popup this is the element we send focus back to
   * (matches MapML.js's `group.focus()` in `_attachSkipButtons`).
   * `null` when the popup was opened by mouse click — we return
   * focus to the map canvas instead.
   */
  #popupSourceProxy: HTMLElement | null = null;

  /**
   * The focus item paired with {@link #popupSourceProxy}. Retained so
   * we can re-focus the proxy through the index (which may have
   * re-mounted the proxy under a different sort position by the
   * time the popup closes). `null` when the popup was mouse-opened.
   */
  #popupSourceItem: FeatureFocusItem | null = null;

  /**
   * The full array of feature-property bags currently displayed by
   * the content popup. Length \u2265 2 when a `<map-link rel="query">`
   * response yielded multiple features and the nav bar's prev/next
   * buttons cycle through them. Length 1 for the ordinary static
   * `<map-feature>` click path. Empty between popups.
   */
  #popupFeatures: ReadonlyArray<Record<string, unknown>> = [];

  /**
   * Index into {@link #popupFeatures} currently shown in the popup.
   * The nav bar's `<` / `>` buttons decrement / increment this
   * (clamped at the array boundaries \u2014 no wrap-around, matching
   * MapML.js's disabled-at-endpoints prev/next behaviour).
   */
  #popupIndex = 0;

  /**
   * MapML {@link Locale} bundle. Consumed by the click-popup pipeline
   * for the "Zoom to here" link label and the fallback heading when
   * a `<map-feature>` has no `<map-featurecaption>`. Set once in
   * {@link init}; changing the viewer's locale later doesn't relabel
   * already-open popups (matches MapML.js's once-per-install policy).
   */
  #mapmlLocale: Locale = defaultLocale;

  init({ container, projection, center, zoom, minZoom, maxZoom, controls, locale, mapmlLocale }: RendererInitOptions): void {
    if (mapmlLocale) this.#mapmlLocale = mapmlLocale;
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

    // Disable MapLibre's stock keyboard handler so we can install a
    // MapML.js-parity replacement in the viewer. MapLibre's default
    // binds Shift+Arrow to pitch/bearing (rotate + tilt) and does
    // nothing on Ctrl+Arrow; MapML.js uses Shift+Arrow as a 3× pan
    // and Ctrl+Arrow as a 1/5 pan. The viewer's `#onCanvasKeyDown`
    // reimplements arrow-pan + `+`/`-` zoom on top of the stock
    // Space/Enter query trigger so all keyboard bindings live in
    // one place.
    map.keyboard.disable();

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

    // Stand up the keyboard-focus index alongside the map. The index
    // installs its DOM container immediately (between the canvas
    // container and the control container) so the tab order is set
    // correctly even before any `<map-feature>`s upload their
    // aggregated source.
    this.#featureFocusIndex = new FeatureFocusIndex(
      map,
      this.#mapmlLocale,
      (item, sourceProxy, lngLat) => {
        this.#openFeatureContentPopupAt(lngLat, [item.properties], 0, {
          sourceProxy,
          sourceItem: item
        });
      },
      // Caption tooltip on keyboard focus: mirror the mouse-hover
      // behaviour so sighted keyboard users see the same
      // `<map-featurecaption>` overlay screen-reader users get via
      // the proxy's `aria-label`. Renderer-side suppresses the
      // tooltip while the content popup is open (parity with the
      // hover path in `#updateFeaturePopupFromCursor`).
      (item, lngLat) => {
        if (item === null || lngLat === null) {
          this.#featurePopup?.remove();
          return;
        }
        if (this.#featureContentPopup?.isOpen()) return;
        if (item.caption === '') return;
        const currentMap = this.#map;
        if (!currentMap) return;
        this.#ensureFeaturePopup()
          .setLngLat(lngLat)
          .setText(item.caption)
          .addTo(currentMap);
      }
    );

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
    this.#featureContentPopup?.remove();
    this.#featureContentPopup = undefined;
    this.#featureFocusIndex?.destroy();
    this.#featureFocusIndex = undefined;
    this.#popupSourceProxy = null;
    this.#popupSourceItem = null;
    this.#popupFeatures = [];
    this.#popupIndex = 0;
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

  addWmsTileLayer(options: WmsTileLayerOptions): void {
    const map = this.#requireMap();
    const {
      id,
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

    if (map.getLayer(id)) {
      // Already registered; nothing to do.
      return;
    }

    ensureMapmlWmsTileProtocol();
    mapmlWmsTileRegistry.set(id, {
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
      `${MAPML_WMS_TILE_PROTOCOL}://${encodeURIComponent(id)}/{z}/{x}/{y}`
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

  addImageLayer(options: ImageLayerOptions): void {
    const map = this.#requireMap();
    const { id, url, coordinates, visible = true, attribution } = options;

    if (map.getLayer(id)) {
      // Already registered; the caller should use `updateImageLayer` for
      // per-moveend refreshes.
      return;
    }

    // MapLibre's `ImageSourceSpecification` doesn't declare an
    // `attribution` field (unlike raster / vector / geojson sources),
    // so passing it here would fail style validation with
    // "unknown property attribution". Route the attribution through
    // the *layer* metadata instead \u2014 `LayerSpecification.metadata`
    // is typed as `unknown` and accepts arbitrary values. Our
    // `MapmlAttributionControl` walks raster layers looking for a
    // `mapml:attribution` metadata key and surfaces those alongside
    // the tile-source attributions. Removing the layer discards the
    // metadata automatically.
    const source: maplibregl.ImageSourceSpecification = {
      type: 'image',
      url,
      coordinates
    };

    if (!map.getSource(id)) {
      map.addSource(id, source);
    }

    // `raster-fade-duration: 0` avoids a cross-fade flash on
    // subsequent `updateImage()` calls \u2014 the previous frame is
    // replaced instantly rather than crossfaded, matching the
    // MapML.js `TemplatedImageLayer` behaviour where the new `<img>`
    // simply replaces the old one on `load`.
    const layerSpec: maplibregl.RasterLayerSpecification = {
      id,
      type: 'raster',
      source: id,
      layout: { visibility: visible ? 'visible' : 'none' },
      paint: { 'raster-fade-duration': 0 }
    };
    if (attribution !== undefined) {
      layerSpec.metadata = { 'mapml:attribution': attribution };
    }
    map.addLayer(layerSpec);
  }

  updateImageLayer(id: string, update: ImageLayerUpdate): void {
    const map = this.#map;
    if (!map) return;
    const source = map.getSource(id);
    if (!source) return;
    const imageSource = source as maplibregl.ImageSource;
    // `updateImage` accepts either `{ url }`, `{ coordinates }`, or
    // both. Passing both in a single call skips the intermediate
    // fetch-with-stale-coords state.
    imageSource.updateImage({
      url: update.url,
      coordinates: update.coordinates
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
    // Re-apply any cached `<map-style>` overrides so a source that
    // was torn down + re-registered (e.g. because the layer went
    // empty and then a new `<map-feature>` was pasted in) picks up
    // the styles the author already declared. No-op when the source
    // has no pending overrides.
    const cachedOverrides = this.#featureStyleOverrides.get(id);
    if (cachedOverrides) this.#applyFeatureStyle(id, cachedOverrides);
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
    // `<map-link rel="tile">` WMS-per-tile layers register a
    // per-id template entry that the shared `mapmlwmstile://`
    // protocol handler reads on every tile request. Drop it so
    // pending tile requests bail out rather than continuing to
    // fetch against a removed layer.
    mapmlWmsTileRegistry.delete(id);
    // Drop any focus proxies that belonged to this composite so
    // Tab doesn't land on a stale entry pointing at a removed
    // `<map-feature>`. Safe to call even for raster layers — the
    // index simply no-ops when the id has no entries.
    this.#featureFocusIndex?.setFeatureFocusItems(id, []);
    // Drop any cached paint overrides so a later `<map-layer>` that
    // happens to reuse the same id doesn't inherit stale styles
    // (composite ids are monotonic per renderer instance so the
    // collision is theoretical, but the cache growing unbounded
    // isn't).
    this.#featureStyleOverrides.delete(id);
    // Nothing sub-layered survives to fire mouseleave — retract the
    // caption popup + any open content popup so they don't linger
    // over an empty map when the last hovered composite goes away.
    if (!map.getStyle().layers.some((l) => /:(fill|line|circle)$/.test(l.id))) {
      this.#featurePopup?.remove();
      this.#featureContentPopup?.remove();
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

  setFeatureFocusItems(
    sourceId: string,
    items: readonly FeatureFocusItem[]
  ): void {
    // `#featureFocusIndex` is stood up in `init` and torn down in
    // `destroy`; callers can safely invoke this before either without
    // getting a runtime error.
    this.#featureFocusIndex?.setFeatureFocusItems(sourceId, items);
  }

  setFeatureStyle(sourceId: string, overrides: PaintOverrides): void {
    // Cache the overrides regardless of whether the source is
    // currently registered — a subsequent
    // `addOrUpdateFeatureCollection` will re-apply from the cache.
    // Empty bundles collapse to a removal from the cache so the
    // fall-back to `DEFAULT_FEATURE_PAINT` becomes permanent (the
    // author dropped their `<map-style>` block, no need to keep a
    // stale entry alive).
    const isEmpty =
      Object.keys(overrides.fill).length === 0 &&
      Object.keys(overrides.line).length === 0 &&
      Object.keys(overrides.circle).length === 0;
    if (isEmpty) {
      this.#featureStyleOverrides.delete(sourceId);
    } else {
      this.#featureStyleOverrides.set(sourceId, overrides);
    }
    this.#applyFeatureStyle(sourceId, overrides);
  }

  /**
   * Push each override in `overrides` to the matching sub-layer, and
   * reset any *un-overridden* paint property back to its baseline
   * default. Called both by {@link setFeatureStyle} and by
   * {@link addOrUpdateFeatureCollection} after freshly-registering a
   * source's sub-layers.
   */
  #applyFeatureStyle(sourceId: string, overrides: PaintOverrides): void {
    const map = this.#map;
    if (!map) return;
    const { fill, line, circle } = featureSubLayerIds(sourceId);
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
      // `line-dasharray` has no meaningful baseline (undefined → solid
      // line). Skip the reset when neither side provides a value so
      // MapLibre keeps its own default.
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

  openContentPopup({
    lngLat,
    features,
    index = 0
  }: {
    lngLat: [number, number];
    features: ReadonlyArray<Record<string, unknown>>;
    index?: number;
  }): void {
    if (features.length === 0) return;
    const clamped = Math.min(Math.max(index, 0), features.length - 1);
    // Route through the same private opener the feature-click
    // handler uses. `source = null` gives it the "mouse-opened"
    // treatment \u2014 Escape / Tab-out returns focus to the map
    // canvas, not to a feature-focus proxy (there is no source
    // proxy for a query response).
    this.#openFeatureContentPopupAt(lngLat, features, clamped, null);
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
   * fill / line / circle without deduplication. Also binds the
   * click handler that opens the `<map-properties>` popup for
   * features that carry one.
   */
  #bindFeatureHoverHandlers(sub: string): void {
    const map = this.#map;
    if (!map) return;
    map.on('mouseenter', sub, this.#onFeatureEnter);
    map.on('mousemove', sub, this.#onFeatureMove);
    map.on('mouseleave', sub, this.#onFeatureLeave);
    map.on('click', sub, this.#onFeatureClick);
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
    map.off('click', sub, this.#onFeatureClick);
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
    // While the content popup is open the hover popup is suppressed
    // (see `#updateFeaturePopupFromCursor`); nothing to swap onto.
    // Reset the cursor + retract state so a subsequent close of the
    // content popup lands us in a clean baseline.
    if (this.#featureContentPopup?.isOpen()) {
      map.getCanvas().style.cursor = '';
      return;
    }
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
   * Click handler for feature sub-layers. Opens a
   * `<map-properties>` popup for the topmost feature under the cursor
   * that carries one; when the top hit has no `<map-properties>`, no
   * popup is shown (matches MapML.js's `MapFeatureLayer.createGeometry`
   * where popup binding is gated on `feature.querySelector('map-properties')`).
   *
   * Static-feature clicks always yield a single-entry popup (`1/1`
   * counter, disabled prev/next). Matches MapML.js, where prev/next
   * are only meaningful for a `<map-link rel="identify">` server
   * response that returns multiple features for a single click —
   * static inline features in the DOM are addressed one-at-a-time.
   * The nav infrastructure (prev/next buttons, counter) is still
   * rendered so `|<` / `>|` remain reachable and the DOM shape stays
   * stable across the future `rel="identify"` port.
   *
   * MapLibre re-fires `click` per layer, but a single click over
   * three sub-layers only surfaces at most three events — the pick
   * pass in {@link #pickTopFeature} normalises them to the top hit,
   * so the popup opens exactly once regardless of geometry-role
   * overlap.
   */
  #onFeatureClick = (e: maplibregl.MapLayerMouseEvent): void => {
    const map = this.#map;
    if (!map) return;
    const feature = this.#pickTopFeature(e, 'propertiesHtml');
    if (feature === null) return;
    this.#openFeatureContentPopupAt(
      e.lngLat,
      [feature.properties ?? {}],
      0,
      null
    );
  };

  /**
   * Open the content-popup at `lngLat`, displaying entry `index`
   * from `features`. When `features.length > 1` the nav bar's
   * prev/next buttons cycle through the array; single-entry arrays
   * render as `1/1` with prev/next disabled \u2014 matches
   * MapML.js's static-feature behaviour for the ordinary
   * `<map-feature>` click path and its multi-feature behaviour for
   * `<map-link rel="query">` server responses.
   *
   * `source` is `null` for mouse-opens (Escape returns focus to the
   * canvas) or a `{ sourceProxy, sourceItem }` pair for keyboard-opens
   * (Escape / Tab-out returns focus to the source proxy element via
   * the feature-focus index). Matches MapML.js's
   * `_attachSkipButtons` behaviour: mouse clicks land back at
   * `map._container`; keyboard opens land back at the source `<g>`.
   */
  #openFeatureContentPopupAt(
    lngLat: maplibregl.LngLatLike,
    features: ReadonlyArray<Record<string, unknown>>,
    index: number,
    source: { sourceProxy: HTMLElement; sourceItem: FeatureFocusItem } | null
  ): void {
    const map = this.#map;
    if (!map) return;
    if (features.length === 0) return;
    // Retract the hover popup so it doesn't sit on top of the
    // content popup for the same feature.
    this.#featurePopup?.remove();
    this.#popupSourceProxy = source?.sourceProxy ?? null;
    this.#popupSourceItem = source?.sourceItem ?? null;
    this.#popupFeatures = features;
    this.#popupIndex = Math.min(Math.max(index, 0), features.length - 1);
    const content = this.#buildFeatureContentDom(
      features[this.#popupIndex]!,
      this.#popupIndex,
      features.length
    );
    this.#ensureFeatureContentPopup()
      .setLngLat(lngLat)
      .setDOMContent(content)
      .addTo(map);
  }

  /**
   * Advance the popup to a new entry within {@link #popupFeatures}
   * by `delta` (typically \u00b11). Rebuilds the popup content in
   * place; the same popup instance stays anchored to the click point
   * across navigation. Clamped to the array boundaries so the
   * disabled state of the prev/next buttons is meaningful
   * (`<` disabled at index 0, `>` disabled at the last entry).
   *
   * Called from the nav bar's `<` / `>` button click handlers built
   * by {@link #buildFeatureNavBar}. Focus returns to the
   * `.mapml-popup-content` wrapper after each navigation so a screen
   * reader re-announces the new heading + properties.
   */
  #navigateFeaturePopup(delta: number): void {
    const total = this.#popupFeatures.length;
    if (total < 2) return;
    const next = this.#popupIndex + delta;
    if (next < 0 || next >= total) return;
    this.#popupIndex = next;
    const popup = this.#featureContentPopup;
    if (!popup || !popup.isOpen()) return;
    const content = this.#buildFeatureContentDom(
      this.#popupFeatures[next]!,
      next,
      total
    );
    popup.setDOMContent(content);
    // Re-focus the same-direction nav button so keyboard users can
    // rapidly advance / retreat through the aggregated set without
    // having to Tab back to the nav bar each time. If that button
    // becomes disabled at the endpoint, fall through to the
    // opposite-direction button so focus stays inside the nav bar.
    const el = popup.getElement();
    el?.setAttribute('role', 'dialog');
    this.#focusPopupNavButton(el, delta > 0 ? 'next' : 'prev');
  }

  /**
   * Focus the same-direction nav button (`prev` or `next`) inside
   * the popup after {@link #navigateFeaturePopup} rebuilds the DOM.
   * MapML.js parity: the Prev/Next buttons are always enabled, so
   * focus can stay on the same button across successive Enter
   * presses; even at the endpoint the button remains focusable (the
   * click just no-ops via {@link #navigateFeaturePopup}'s bounds
   * check). No fallback needed since neither button ever becomes
   * disabled.
   */
  #focusPopupNavButton(
    el: HTMLElement | null | undefined,
    role: 'prev' | 'next'
  ): void {
    if (!el) return;
    el.querySelector<HTMLButtonElement>(
      `nav.mapml-focus-buttons button.mapml-popup-button[data-nav-role="${role}"]`
    )?.focus();
  }

  /**
   * Build the DOM tree used inside the feature content-popup. Shape
   * mirrors MapML.js's `MapLayer._attachSkipButtons` output:
   *
   *   <div class="mapml-popup-content" role="document" tabindex="-1">
   *     <h3>{caption or dfFeatureCaption}</h3>
   *     {propertiesHtml — verbatim from <map-properties>}
   *     <a class="mapml-zoom-link">Zoom to here</a>
   *     <hr class="mapml-popup-divider">
   *     <nav class="mapml-focus-buttons">
   *       <button>|&#10094;</button>   <!-- focus map -->
   *       <button>&#10094;</button>    <!-- previous feature -->
   *       <p>n/total</p>
   *       <button>&#10095;</button>    <!-- next feature -->
   *       <button>&#10095;|</button>   <!-- focus controls -->
   *     </nav>
   *   </div>
   *
   * The zoom-link is wired directly to `map.jumpTo` using the
   * per-feature `centerLng` / `centerLat` / `zoom` properties baked
   * in by {@link MapFeature.toGeoJsonFeatures}, so the popup pipeline
   * doesn't need to reach back into the DOM for a `<map-feature>`
   * element.
   *
   * `index` (0-based) + `total` drive the `n/total` counter. Prev /
   * next are always disabled today — MapML.js's parity behaviour is
   * that static inline features are addressed one-at-a-time, so
   * clicking a `<map-feature>` always yields `1/1`. Multi-feature
   * cycling is reserved for the future `<map-link rel="identify">`
   * response path where a single click legitimately produces N hits.
   */
  #buildFeatureContentDom(
    properties: Record<string, unknown>,
    index: number,
    total: number
  ): HTMLElement {
    const map = this.#requireMap();
    const wrapper = document.createElement('div');
    wrapper.className = 'mapml-popup-content';
    wrapper.setAttribute('role', 'document');
    wrapper.tabIndex = -1;

    // Heading = caption when present, else the locale's
    // dfFeatureCaption fallback (matches MapML.js's
    // `_geometryToLayer`'s `title` derivation).
    const caption = properties.caption;
    const heading = document.createElement('h3');
    heading.textContent =
      typeof caption === 'string' && caption !== ''
        ? caption
        : this.#mapmlLocale.dfFeatureCaption;
    wrapper.appendChild(heading);

    // Properties HTML — insertAdjacentHTML matches MapML.js's
    // `options.properties.insertAdjacentHTML('afterbegin', ...)`.
    // The HTML is author-controlled inline markup; no sanitizer is
    // applied (same trust model as MapML.js).
    const html = properties.propertiesHtml;
    if (typeof html === 'string' && html !== '') {
      const props = document.createElement('div');
      props.className = 'mapml-popup-properties';
      props.insertAdjacentHTML('afterbegin', html);
      wrapper.appendChild(props);
    }

    // Zoom-to-here link. Anchor `href` is a placeholder — clicks are
    // intercepted so the browser doesn't navigate.
    const centerLng = properties.centerLng;
    const centerLat = properties.centerLat;
    const zoom = properties.zoom;
    if (
      typeof centerLng === 'number' &&
      typeof centerLat === 'number' &&
      typeof zoom === 'number' &&
      Number.isFinite(centerLng) &&
      Number.isFinite(centerLat) &&
      Number.isFinite(zoom)
    ) {
      const zoomLink = document.createElement('a');
      zoomLink.className = 'mapml-zoom-link';
      zoomLink.href = `#${zoom},${centerLng},${centerLat}`;
      zoomLink.textContent = this.#mapmlLocale.popupZoom;
      const jump = (ev: Event): void => {
        ev.preventDefault();
        map.jumpTo({ center: [centerLng, centerLat], zoom });
        // Clear the source-proxy focus target so the popup's `close`
        // handler falls through to `map.getCanvas().focus()` instead
        // of returning focus to the feature that opened the popup.
        // After a jump the user's context is the new view, not the
        // original feature — and (for keyboard flow) the canvas
        // focus reveals the crosshair via the viewer's canvas
        // `focus` listener, matching the request in BEHAVIOURS.md
        // Q.23 that "when the user activates the zoom to here link
        // with the keyboard, the focus should remain on the map
        // with the crosshair displayed".
        this.#popupSourceProxy = null;
        this.#popupSourceItem = null;
        this.#featureContentPopup?.remove();
      };
      zoomLink.addEventListener('click', jump);
      zoomLink.addEventListener('keydown', (ev) => {
        if ((ev as KeyboardEvent).key === 'Enter') jump(ev);
      });
      wrapper.appendChild(zoomLink);
    }

    // Nav bar. Rendered even for a single-feature popup so the
    // "focus map" / "focus controls" affordances are always
    // reachable. Prev / next are disabled when total <= 1.
    const divider = document.createElement('hr');
    divider.className = 'mapml-popup-divider';
    wrapper.appendChild(divider);
    wrapper.appendChild(this.#buildFeatureNavBar(index, total));

    return wrapper;
  }

  /**
   * Build the `<nav class="mapml-focus-buttons">` element that sits at
   * the bottom of the feature-popup. Shape mirrors MapML.js's
   * `_attachSkipButtons`:
   *
   *   |<   <   n/total   >   >|
   *
   * `|<` closes the popup and focuses the map canvas.
   * `<` / `>` are disabled for static-feature popups (total === 1) —
   * MapML.js only enables cycling when a `<map-link rel="identify">`
   * response returns multiple features for a single click. Rendering
   * them (rather than omitting) keeps the popup DOM shape and layout
   * stable regardless of the popup source.
   * `>|` closes the popup and focuses the first control button.
   */
  #buildFeatureNavBar(index: number, total: number): HTMLElement {
    const map = this.#requireMap();
    const nav = document.createElement('nav');
    nav.className = 'mapml-focus-buttons';
    const safeTotal = total < 1 ? 1 : total;
    const current = Math.min(Math.max(index + 1, 1), safeTotal);

    const makeButton = (
      label: string,
      title: string,
      role: 'focus-map' | 'prev' | 'next' | 'focus-controls',
      onClick: () => void,
      disabled = false
    ): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mapml-popup-button';
      btn.title = title;
      btn.setAttribute('aria-label', title);
      // `data-nav-role` is a portable hook for the popup 'open' focus
      // handler and {@link #navigateFeaturePopup} to re-focus the
      // correct nav button across DOM rebuilds without depending on
      // localised titles or DOM ordinal.
      btn.dataset.navRole = role;
      btn.disabled = disabled;
      const inner = document.createElement('span');
      inner.setAttribute('aria-hidden', 'true');
      inner.innerHTML = label;
      btn.appendChild(inner);
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        onClick();
      });
      return btn;
    };

    nav.appendChild(
      makeButton('|&#10094;', this.#mapmlLocale.kbdFocusMap, 'focus-map', () => {
        // Opt out of the popup-close focus-restore (so the source
        // proxy isn't re-focused underneath us) and put focus on
        // the canvas.
        this.#popupSourceProxy = null;
        this.#popupSourceItem = null;
        this.#featureContentPopup?.remove();
        // MapLibre puts `tabindex="0"` on the canvas element (not its
        // container div), so that's the focusable target that restores
        // keyboard control to the map after popup interaction.
        map.getCanvas().focus();
      })
    );

    // Prev / next click handlers cycle through {@link #popupFeatures}.
    // MapML.js parity: the buttons are never `disabled`, at either
    // endpoint or when there's only one feature to view — the
    // clamping in {@link #navigateFeaturePopup} handles out-of-range
    // deltas as a no-op. Keeping the buttons focusable means a
    // keyboard user can hold Enter to walk to the endpoint and
    // focus stays on the same button when subsequent presses
    // become no-ops. See BEHAVIOURS.md Q.26.
    nav.appendChild(
      makeButton(
        '&#10094;',
        this.#mapmlLocale.kbdPrevFeature,
        'prev',
        () => this.#navigateFeaturePopup(-1)
      )
    );

    const counter = document.createElement('p');
    counter.className = 'mapml-feature-count';
    counter.textContent = `${current}/${safeTotal}`;
    nav.appendChild(counter);

    nav.appendChild(
      makeButton(
        '&#10095;',
        this.#mapmlLocale.kbdNextFeature,
        'next',
        () => this.#navigateFeaturePopup(1)
      )
    );

    nav.appendChild(
      makeButton('&#10095;|', this.#mapmlLocale.kbdFocusControls, 'focus-controls', () => {
        // Opt out of the popup-close focus-restore so the source
        // proxy isn't re-focused underneath us.
        this.#popupSourceProxy = null;
        this.#popupSourceItem = null;
        this.#featureContentPopup?.remove();
        // First-focusable-control fallback. MapML.js uses
        // `map._controlContainer.querySelector('A:not([hidden])')`,
        // which relies on Leaflet's `<a>`-based control buttons.
        // MapLibre uses `<button>`s, so query for the first
        // enabled control button and focus it.
        const firstControlBtn = map
          .getContainer()
          .querySelector<HTMLElement>(
            '.maplibregl-ctrl button:not([disabled])'
          );
        firstControlBtn?.focus();
      })
    );

    return nav;
  }

  #ensureFeatureContentPopup(): maplibregl.Popup {
    if (!this.#featureContentPopup) {
      this.#featureContentPopup = new maplibregl.Popup({
        closeButton: true,
        // MapML.js's popups close on Escape but stay open on a
        // map click that misses the feature; the closest MapLibre
        // opt-in is `closeOnClick: false` (author dismisses via the
        // close button or a subsequent feature click).
        closeOnClick: false,
        className: 'mapml-feature-content-popup',
        // Nudge the anchor up so a Point popup doesn't sit directly
        // on the cursor.
        offset: 12,
        // Cap popup width so a wide `<map-properties>` table (or a
        // WMS GetFeatureInfo iframe) can't push the popup past the
        // map bounds. MapLibre's stock default is 240px which is
        // too narrow to be readable; 340px matches MapML.js's
        // `map.getSize().x * 0.7` heuristic on a typical viewport.
        // The vertical bound is handled in featurePopup.css.ts so
        // the popup body scrolls internally, keeping the zoom-link
        // + nav bar always visible at the bottom.
        maxWidth: '340px',
        // Focus the popup on open so keyboard users don't have to
        // pan through the tab order to reach it. MapLibre focuses
        // the popup content wrapper (or the close button if that's
        // the first focusable), matching MapML.js's
        // `_attachSkipButtons` which calls `content.focus()`.
        focusAfterOpen: true
      });
      // The maplibregl popup container renders outside the shadow
      // root; role="dialog" on that container gives screen readers
      // the same landmark MapML.js sets in `_attachSkipButtons`.
      this.#featureContentPopup.on('open', () => {
        const el = this.#featureContentPopup?.getElement();
        if (!el) return;
        el.setAttribute('role', 'dialog');
        // MapLibre's `focusAfterOpen: true` picks the first focusable
        // descendant, which — with `closeButton: true` — is the close
        // button. MapML.js instead focuses the popup *content
        // wrapper* (a tabindex="-1" `<div>`) so screen readers
        // announce the heading first and the user can then Tab
        // forward to the properties table / zoom-link / nav bar.
        // Match MapML.js: initial focus always lands on the wrapper,
        // even for multi-feature aggregated popups — the user then
        // Tabs to the nav bar and Enters on Next / Prev to cycle,
        // at which point {@link #navigateFeaturePopup} keeps focus
        // on the same-direction button for fast repeat traversal.
        el.querySelector<HTMLElement>('.mapml-popup-content')?.focus();
        // Attach popup-scoped keyboard handling. Escape / Shift+Tab
        // out of the content wrapper / Tab out of the close button
        // all dismiss the popup and return focus to whoever opened
        // it (proxy for keyboard opens, canvas for mouse opens).
        // Matches MapML.js's `focusFeature` handler in
        // `_attachSkipButtons`.
        el.addEventListener('keydown', this.#onPopupKeyDown);
      });
      this.#featureContentPopup.on('close', () => {
        // Only steal focus back to the source when the popup was
        // dismissed while our proxy/canvas still expects it. If
        // focus has already moved elsewhere (e.g. the |< or >|
        // button ran its own `focus()` call), respect that
        // decision — the button handlers clear `#popupSourceProxy`
        // to opt out of the automatic restore.
        this.#returnPopupFocus();
        this.#popupSourceProxy = null;
        this.#popupSourceItem = null;
        this.#popupFeatures = [];
        this.#popupIndex = 0;
      });
    }
    return this.#featureContentPopup;
  }

  /**
   * Send focus back to whoever opened the popup. Keyboard opens go
   * to the source proxy (via the feature-focus index, so the sort
   * order can have shifted underneath us); mouse opens fall through
   * to the map canvas. No-op when neither is available (e.g. the
   * popup was dismissed programmatically after the map was destroyed).
   */
  #returnPopupFocus(): void {
    const map = this.#map;
    if (!map) return;
    const proxy = this.#popupSourceProxy;
    const item = this.#popupSourceItem;
    if (proxy !== null && item !== null && this.#featureFocusIndex) {
      const ok = this.#featureFocusIndex.focusProxyForItem(
        item.sourceId,
        item.featureId
      );
      if (ok) return;
      // Fallback: proxy no longer inbound after a pan/zoom while the
      // popup was open. Focus the canvas so the tab order keeps
      // ticking rather than dropping to `<body>`.
    }
    map.getCanvas().focus();
  }

  /**
   * Popup-scoped keydown handler. Wires the MapML.js-parity keyboard
   * dismiss semantics onto the MapLibre popup DOM:
   *
   *   - Escape          → close popup, return focus to opener.
   *   - Shift+Tab from  → close popup, return focus to opener (so
   *     the popup content   Shift+Tab out of the popup lands back at
   *     wrapper              the map/proxy, not at whatever precedes
   *                          the map in tab order).
   *   - Tab from the    → close popup, return focus to opener.
   *     close button       Matches MapML.js's `focusFeature` handler.
   *   - Enter on the    → close popup, return focus to opener (parity
   *     close button       with MapML.js).
   *
   * Any keys landing on internal focusable descendants (buttons,
   * zoom link) inside the popup are left alone — they need to
   * trigger their native activation (Enter fires click on buttons,
   * Space toggles buttons). The nav bar's `|<` / `>|` buttons
   * clear `#popupSourceProxy` themselves before running `focus()`
   * so the popup-close handler doesn't fight them for control.
   */
  #onPopupKeyDown = (ev: KeyboardEvent): void => {
    const key = ev.key;
    const target = ev.target;
    // Escape from anywhere inside the popup closes.
    if (key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      this.#featureContentPopup?.remove();
      return;
    }
    if (!(target instanceof HTMLElement)) return;
    const isCloseButton = target.classList.contains('maplibregl-popup-close-button');
    // Shift+Tab out of the content wrapper leaves the popup — match
    // MapML.js which closes the popup and returns to the source.
    if (
      key === 'Tab' &&
      ev.shiftKey &&
      target.classList.contains('mapml-popup-content')
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      this.#featureContentPopup?.remove();
      return;
    }
    // Tab off the close button (forward) is the other side of the
    // popup boundary — same treatment.
    if (isCloseButton && key === 'Tab' && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopPropagation();
      this.#featureContentPopup?.remove();
      return;
    }
    // Enter on close button is parity with MapML.js (which
    // conditions on keycode 13 + close-button target).
    if (isCloseButton && key === 'Enter') {
      ev.preventDefault();
      ev.stopPropagation();
      this.#featureContentPopup?.remove();
      return;
    }
  };

  /**
   * Update (or open) the feature-caption popup with whatever the
   * topmost captioned feature under the cursor is. No-op when nothing
   * under the cursor carries a caption — MapLibre's own mouseleave
   * will retract the popup once the pointer clears every feature
   * layer.
   *
   * Suppressed entirely while the content popup is open, so the
   * hover tooltip doesn't paint over the click-popup's text (the
   * caption is already the popup's `<h3>` heading — a second copy
   * over the top would just obscure the properties body).
   */
  #updateFeaturePopupFromCursor(e: maplibregl.MapLayerMouseEvent): void {
    const map = this.#map;
    if (!map) return;
    if (this.#featureContentPopup?.isOpen()) {
      // Belt and braces — the content popup should have retracted
      // this one on open, but a stale mousemove could re-open it
      // between the click and the popup mounting into the DOM.
      this.#featurePopup?.remove();
      return;
    }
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
    const feature = this.#pickTopFeature(e, 'caption');
    const caption = feature?.properties?.caption;
    return typeof caption === 'string' && caption !== '' ? caption : null;
  }

  /**
   * Painter-order-aware feature pick at the given cursor point. Returns
   * the topmost hit whose `properties[requireProperty]` is a non-empty
   * string, or (when `requireProperty` is omitted) the first hit
   * regardless of properties. Preference order between geometry roles
   * is point (circle) → linestring (line) → polygon (fill), so a
   * small hit target isn't masked by a large polygon underneath it.
   */
  #pickTopFeature(
    e: maplibregl.MapLayerMouseEvent,
    requireProperty?: 'caption' | 'propertiesHtml'
  ): maplibregl.MapGeoJSONFeature | null {
    const map = this.#map;
    if (!map) return null;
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
        if (requireProperty === undefined) return hit;
        const val = hit.properties?.[requireProperty];
        if (typeof val === 'string' && val !== '') return hit;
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

/**
 * Scheme name for the `<map-link rel="tile">` WMS-per-tile protocol
 * handler. Chosen to be unambiguously ours (matches nothing a real
 * MapML author would ever encode) so we can safely register it on
 * the shared `maplibregl.addProtocol` table.
 */
const MAPML_WMS_TILE_PROTOCOL = 'mapmlwmstile';

/**
 * Per-layer template registry keyed by the renderer-assigned layer id.
 * The shared `mapmlwmstile://` protocol handler reads this on every
 * tile request to look up the tref + corner map for the calling layer.
 *
 * Module-scoped rather than instance-scoped so multiple renderers on
 * the same page (`<mapml-viewer>` × 2) share the single protocol
 * registration; keys stay unique because layer ids are generated from
 * a monotonic counter in `<map-link>` land.
 */
interface WmsTileRegistryEntry {
  templateUrl: string;
  cornerMap: Record<string, TileCorner>;
  unitsForCorners: 'pcrs' | 'gcrs';
  scheme: 'xyz' | 'tms';
  tileSize: number;
}
const mapmlWmsTileRegistry = new Map<string, WmsTileRegistryEntry>();

/**
 * Whether {@link ensureMapmlWmsTileProtocol} has already registered
 * the shared `mapmlwmstile://` handler with MapLibre. `addProtocol`
 * throws on double-register, so gate on this flag rather than trying
 * to look up the handler after the fact.
 */
let mapmlWmsTileProtocolRegistered = false;

/**
 * Register the shared `mapmlwmstile://` protocol handler on first
 * use. Idempotent — subsequent calls short-circuit. The handler
 * parses `mapmlwmstile://<encoded-layer-id>/<z>/<x>/<y>` URLs
 * (MapLibre substitutes `{z}`/`{x}`/`{y}` for us before invoking
 * the handler), looks up the registered template, computes the
 * tile's PCRS/GCRS bbox, substitutes the corner tokens, and fetches
 * the resulting URL. Returns the response body as an ArrayBuffer
 * so MapLibre's raster tile decoder can consume it directly.
 */
function ensureMapmlWmsTileProtocol(): void {
  if (mapmlWmsTileProtocolRegistered) return;
  mapmlWmsTileProtocolRegistered = true;
  maplibregl.addProtocol(MAPML_WMS_TILE_PROTOCOL, async (params, abortController) => {
    const parsed = parseWmsTileUrl(params.url);
    if (parsed === null) {
      throw new Error(`Malformed ${MAPML_WMS_TILE_PROTOCOL}:// URL: ${params.url}`);
    }
    const entry = mapmlWmsTileRegistry.get(parsed.id);
    if (!entry) {
      // Layer was removed (e.g. layer disabled / extent turned off)
      // between the time MapLibre queued the request and now. Return
      // an empty response so the raster source drops the tile
      // silently rather than reporting a network error.
      return { data: new ArrayBuffer(0) };
    }
    const targetUrl = substituteCornerTokens(parsed, entry);
    const init: RequestInit = { signal: abortController.signal };
    if (params.credentials !== undefined) {
      init.credentials = params.credentials as RequestCredentials;
    }
    const response = await fetch(targetUrl, init);
    if (!response.ok) {
      throw new Error(
        `mapmlwmstile fetch ${response.status} ${response.statusText}: ${targetUrl}`
      );
    }
    const data = await response.arrayBuffer();
    return { data };
  });
}

/**
 * Parse a substituted `mapmlwmstile://<id>/<z>/<x>/<y>` URL back into
 * the four pieces the handler needs. Returns `null` on malformed
 * input (which the caller reports as an error — MapLibre never
 * generates malformed URLs from a well-formed tref, so hitting this
 * branch indicates a bug in the template engine).
 */
function parseWmsTileUrl(
  url: string
): { id: string; z: number; x: number; y: number } | null {
  // Format: mapmlwmstile://<encoded-id>/<z>/<x>/<y>
  const prefix = `${MAPML_WMS_TILE_PROTOCOL}://`;
  if (!url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length);
  const parts = rest.split('/');
  if (parts.length !== 4) return null;
  const [encId, zStr, xStr, yStr] = parts as [string, string, string, string];
  const z = Number(zStr);
  const x = Number(xStr);
  const y = Number(yStr);
  if (!Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { id: decodeURIComponent(encId), z, x, y };
}

/**
 * Substitute the four corner tokens in `entry.templateUrl` with the
 * tile's PCRS or GCRS corner coordinates (per `entry.unitsForCorners`).
 * The tile is identified by `parsed.x`/`parsed.y`/`parsed.z` (OSMTILE
 * tilematrix). Returns the fully-substituted URL ready to fetch.
 *
 * The `tms` scheme flips the Y axis so the caller (MapLibre) hands
 * us the tms-oriented `y`; convert back to xyz-oriented row before
 * computing the tile bbox.
 */
function substituteCornerTokens(
  parsed: { id: string; z: number; x: number; y: number },
  entry: WmsTileRegistryEntry
): string {
  let row = parsed.y;
  if (entry.scheme === 'tms') {
    const n = Math.pow(2, parsed.z);
    row = n - 1 - parsed.y;
  }
  // OSMTILE tile bbox: north-west corner is at (col, row); south-east
  // corner is at (col+1, row+1). Y grows southward in the tilematrix
  // grid so row+1 is the tile's *southern* edge.
  const [westPcrs, northPcrs] = osmtileTilematrixToPcrs(parsed.x, row, parsed.z);
  const [eastPcrs, southPcrs] = osmtileTilematrixToPcrs(parsed.x + 1, row + 1, parsed.z);

  let west: number;
  let east: number;
  let north: number;
  let south: number;
  if (entry.unitsForCorners === 'gcrs') {
    [west, north] = osmtilePcrsToGcrs(westPcrs, northPcrs);
    [east, south] = osmtilePcrsToGcrs(eastPcrs, southPcrs);
  } else {
    west = westPcrs;
    east = eastPcrs;
    north = northPcrs;
    south = southPcrs;
  }

  let url = entry.templateUrl;
  for (const [token, corner] of Object.entries(entry.cornerMap)) {
    const value =
      corner === 'west' ? west
      : corner === 'east' ? east
      : corner === 'north' ? north
      : south;
    url = url.split(`{${token}}`).join(String(value));
  }
  return url;
}

