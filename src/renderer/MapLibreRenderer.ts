import maplibregl, { type Map as MapLibreMap, type IControl, type ControlPosition } from 'maplibre-gl';

import type {
  FeatureCollectionLayerOptions,
  MapRenderer,
  RasterTileLayerOptions,
  RendererInitOptions
} from './MapRenderer';
import { FeatureFocusIndex, type FeatureFocusItem } from './FeatureFocusIndex';
import type { Locale } from '../i18n/locale';
import { defaultLocale } from '../i18n/locale';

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
        this.#openFeatureContentPopupAt(lngLat, item.properties, {
          sourceProxy,
          sourceItem: item
        });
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
    // Drop any focus proxies that belonged to this composite so
    // Tab doesn't land on a stale entry pointing at a removed
    // `<map-feature>`. Safe to call even for raster layers — the
    // index simply no-ops when the id has no entries.
    this.#featureFocusIndex?.setFeatureFocusItems(id, []);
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
    this.#openFeatureContentPopupAt(e.lngLat, feature.properties ?? {}, null);
  };

  /**
   * Open a single-entry content-popup for the clicked feature. Nav
   * bar renders with a `1/1` counter and disabled prev/next — matches
   * MapML.js's static-feature behaviour. The `<map-link rel="identify">`
   * server-response path (which returns N features per click and
   * enables the prev/next cycle) is a future addition and will land
   * its own multi-entry popup opener alongside the identify handler.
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
    properties: Record<string, unknown>,
    source: { sourceProxy: HTMLElement; sourceItem: FeatureFocusItem } | null
  ): void {
    const map = this.#map;
    if (!map) return;
    // Retract the hover popup so it doesn't sit on top of the
    // content popup for the same feature.
    this.#featurePopup?.remove();
    this.#popupSourceProxy = source?.sourceProxy ?? null;
    this.#popupSourceItem = source?.sourceItem ?? null;
    const content = this.#buildFeatureContentDom(properties, 0, 1);
    this.#ensureFeatureContentPopup()
      .setLngLat(lngLat)
      .setDOMContent(content)
      .addTo(map);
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
    const canCycle = safeTotal >= 2;

    const makeButton = (
      label: string,
      title: string,
      onClick: () => void,
      disabled = false
    ): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mapml-popup-button';
      btn.title = title;
      btn.setAttribute('aria-label', title);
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
      makeButton('|&#10094;', this.#mapmlLocale.kbdFocusMap, () => {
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

    // Prev / next click handlers are unwired for static features
    // today — MapML.js's `_previousFeature` / `_nextFeature` are only
    // meaningful when the popup was opened by a `rel="identify"`
    // response. Disabling the buttons matches that behaviour and
    // keeps them from being a no-op keyboard trap.
    nav.appendChild(
      makeButton(
        '&#10094;',
        this.#mapmlLocale.kbdPrevFeature,
        () => {
          /* wired by the future rel="identify" opener */
        },
        !canCycle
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
        () => {
          /* wired by the future rel="identify" opener */
        },
        !canCycle
      )
    );

    nav.appendChild(
      makeButton('&#10095;|', this.#mapmlLocale.kbdFocusControls, () => {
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
        // announce the heading first and the close button is
        // reachable via Shift+Tab. Override that here to match.
        const content = el.querySelector<HTMLElement>('.mapml-popup-content');
        content?.focus();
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
