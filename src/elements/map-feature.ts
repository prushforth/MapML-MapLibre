import {
  formatPcrsExtent,
  projectionMaxZoom,
  type MapmlExtent,
  type PcrsBounds
} from '../core/crs';
import {
  parseGeometryCS,
  shapesFromGeometry,
  shapesToGeoJson,
  shapesToPcrsBounds,
  type FeatureCS,
  type FeatureShape
} from '../core/feature';
import type { MapLayer } from './map-layer';
import type { MapMeta } from './map-meta';
import type { MapmlViewer } from './mapml-viewer';

/**
 * `<map-feature>` — vector map feature.
 *
 * A container for a feature's accessible name (`<map-featurecaption>`),
 * scalar properties (`<map-properties>`), and its geometry
 * (`<map-geometry>` → `<map-point>` / `<map-linestring>` / `<map-polygon>`).
 *
 * Rendering is aggregated: every `<map-feature>` under the same
 * `<map-layer>` contributes to a single per-layer GeoJSON source in the
 * MapLibre renderer (mirrors MapML.js's `MapFeatureLayer`, which is one
 * Leaflet layer per `<map-layer>`). The owning layer rebuilds and
 * re-uploads the FeatureCollection on any structural change (feature
 * add / remove / attribute / subtree mutation), coalesced onto the
 * next microtask.
 *
 * v1 slice — inline features under `<map-layer>` only. Not yet
 * supported: `<map-feature>` under `<map-link rel="features">` (remote
 * / templated feature docs), `<map-properties>` popups, and the
 * focus-proxy a11y overlay. Per-feature `min` / `max` zoom filtering
 * *is* live: each feature's resolved range is baked into its GeoJSON
 * `properties` and gated by a data-driven filter on the renderer's
 * fill/line/circle sub-layers (see `featureZoomFilter` in
 * `../renderer/MapLibreRenderer.ts`), matching MapML.js's
 * per-feature `_checkRender` gate.
 */
export class MapFeature extends HTMLElement {
  static readonly observedAttributes = ['zoom', 'min', 'max'] as const;

  #owningViewer: MapmlViewer | null = null;
  #owningLayer: MapLayer | null = null;
  #connected = false;
  /**
   * Watches this feature's own subtree for changes to `<map-geometry>`,
   * `<map-coordinates>`, and `<map-featurecaption>`. Any change nudges
   * the owning layer to rebuild its aggregated FeatureCollection.
   * MapML.js does the equivalent via a per-feature `MutationObserver`
   * installed in `connectedCallback` (`src/map-feature.js`).
   */
  #observer: MutationObserver | null = null;

  get viewer(): MapmlViewer | null {
    return this.#owningViewer ?? (this.closest('mapml-viewer') as MapmlViewer | null);
  }

  get parentLayer(): MapLayer | null {
    return this.#owningLayer ?? (this.closest('map-layer') as MapLayer | null);
  }

  /**
   * Native render zoom. Attribute takes precedence; otherwise falls
   * back to the layer's `<map-meta name="zoom">` `value` field (not
   * yet parsed — MapML.js's `_metaContentToObject` recognises `value=`
   * but our port only reads `min` / `max` today) and finally to the
   * viewer's current zoom, matching MapML.js's static-feature fallback
   * (`this._initialZoom`).
   */
  get zoom(): number {
    const attr = this.getAttribute('zoom');
    if (attr !== null) {
      const n = Number(attr);
      if (Number.isFinite(n)) return n;
    }
    const map = this.viewer?.renderer.map;
    return map ? map.getZoom() : 0;
  }

  set zoom(value: number) {
    const n = Number(value);
    if (Number.isFinite(n)) this.setAttribute('zoom', String(n));
  }

  /**
   * Minimum render zoom. Attribute takes precedence; otherwise falls
   * back to the parent layer's `<map-meta name="zoom">` `min`, then to
   * the projection's minimum zoom (`0` for OSMTILE). Matches MapML.js's
   * static-feature `get min()` cascade.
   */
  get min(): number {
    const attr = this.getAttribute('min');
    if (attr !== null) {
      const n = Number(attr);
      if (Number.isFinite(n)) return n;
    }
    const zm = this.parentLayer?.zoomMeta;
    if (zm !== null && zm !== undefined) return zm.min;
    return 0;
  }

  set min(value: number) {
    const n = Number(value);
    if (Number.isFinite(n)) this.setAttribute('min', String(n));
  }

  /**
   * Maximum render zoom. Attribute takes precedence; otherwise falls
   * back to the parent layer's `<map-meta name="zoom">` `max`, then to
   * the projection's maximum zoom (24 for OSMTILE). Matches MapML.js's
   * static-feature `get max()` cascade.
   */
  get max(): number {
    const attr = this.getAttribute('max');
    if (attr !== null) {
      const n = Number(attr);
      if (Number.isFinite(n)) return n;
    }
    const zm = this.parentLayer?.zoomMeta;
    if (zm !== null && zm !== undefined) return zm.max;
    return projectionMaxZoom(this.viewer?.projection ?? 'OSMTILE');
  }

  set max(value: number) {
    const n = Number(value);
    if (Number.isFinite(n)) this.setAttribute('max', String(n));
  }

  /** The (first) direct-child `<map-geometry>` element, or `null`. */
  get geometryEl(): Element | null {
    return this.querySelector(':scope > map-geometry');
  }

  /** Accessible name from the direct-child `<map-featurecaption>`, trimmed. */
  get featureCaption(): string {
    const el = this.querySelector(':scope > map-featurecaption');
    return el?.textContent?.trim() ?? '';
  }

  /**
   * Resolved coordinate system for this feature's `<map-geometry>`.
   *
   * Priority (matches MapML.js's `_getFallbackCS`):
   *   1. `<map-geometry cs="…">` attribute (only `gcrs` / `pcrs` are
   *      accepted in v1; unknown values fall through).
   *   2. Parent `<map-layer>`'s direct-child `<map-meta name="cs">`.
   *   3. Ultimate default: `gcrs`.
   */
  get cs(): FeatureCS {
    const geom = this.geometryEl;
    const fromGeom = parseGeometryCS(geom?.getAttribute('cs'));
    if (fromGeom !== null) return fromGeom;
    const layer = this.parentLayer;
    if (layer !== null) {
      const meta = layer.querySelector(
        ':scope > map-meta[name="cs"]'
      ) as MapMeta | null;
      if (meta !== null) {
        const parsed = parseGeometryCS(meta.content);
        if (parsed !== null) return parsed;
      }
    }
    return 'gcrs';
  }

  /** Parsed typed shapes from the `<map-geometry>` subtree. */
  get shapes(): FeatureShape[] {
    const g = this.geometryEl;
    if (g === null) return [];
    return shapesFromGeometry(g);
  }

  /**
   * GeoJSON `Feature`s (in GCRS `[lon, lat]`, ready for MapLibre) that
   * this element contributes to its owning layer's aggregated source.
   * Each shape becomes one `Feature`; caption + min/max/zoom ride along
   * as `properties` so downstream renderers / event handlers can key
   * off them.
   */
  toGeoJsonFeatures(): GeoJSON.Feature[] {
    const shapes = this.shapes;
    if (shapes.length === 0) return [];
    const projection = this.viewer?.projection ?? 'OSMTILE';
    const properties: Record<string, unknown> = {
      // The MapML.js FeatureLayer decorates each rendered feature with
      // its native zoom + range for downstream tooling; expose the
      // same on the GeoJSON so consumers can filter without re-reading
      // the DOM.
      min: this.min,
      max: this.max,
      zoom: this.zoom
    };
    const caption = this.featureCaption;
    if (caption !== '') properties.caption = caption;
    return shapesToGeoJson(shapes, this.cs, projection, properties);
  }

  /**
   * PCRS bounding box that covers every coordinate in this feature.
   * Used by the owning `<map-layer>` to union feature-derived bounds
   * into its own `.extent` — matching MapML.js's
   * `MapFeatureLayer._computeLayerBounds()` behaviour.
   */
  get pcrsBounds(): PcrsBounds | null {
    const shapes = this.shapes;
    if (shapes.length === 0) return null;
    const projection = this.viewer?.projection ?? 'OSMTILE';
    return shapesToPcrsBounds(shapes, this.cs, projection);
  }

  /**
   * The multi-CRS extent envelope for this feature (matches MapML.js's
   * `<map-feature>.extent`). Zoom range uses this feature's own
   * `min`/`max` fallback chain.
   */
  get extent(): MapmlExtent | null {
    if (!this.isConnected) return null;
    const pcrs = this.pcrsBounds;
    if (pcrs === null) return null;
    const projection = this.viewer?.projection ?? 'OSMTILE';
    return formatPcrsExtent(pcrs, projection, {
      minZoom: this.min,
      maxZoom: this.max
    });
  }

  /**
   * MapML.js parity helpers. In upstream these walk the DOM up through
   * the shadow root of a hosting `<map-layer src>` document; in our
   * v1 port they simply return the closest viewer / layer since
   * `<map-layer src>` (remote MapML doc parsing) isn't shipped yet.
   */
  getMapEl(): MapmlViewer | null {
    return this.viewer;
  }
  getLayerEl(): MapLayer | null {
    return this.parentLayer;
  }

  connectedCallback(): void {
    // `data-moving` on an ancestor `<map-layer>` signals a
    // drag-to-reorder DOM shuffle; skip register churn so the layer's
    // aggregated source doesn't re-upload for a no-op reparent.
    // Mirrors the equivalent guard in `<map-link>` /
    // `<map-extent>`.
    if (this.closest('[data-moving]')) return;
    this.#owningViewer = this.closest('mapml-viewer') as MapmlViewer | null;
    this.#owningLayer = this.closest('map-layer') as MapLayer | null;
    this.#connected = true;
    this.#owningLayer?.registerFeature(this);
    if (!this.#observer) {
      this.#observer = new MutationObserver(() => {
        this.#owningLayer?.notifyFeaturesChanged();
      });
      this.#observer.observe(this, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true
      });
    }
  }

  disconnectedCallback(): void {
    if (this.closest('[data-moving]')) return;
    this.#connected = false;
    this.#observer?.disconnect();
    this.#observer = null;
    const layer = this.#owningLayer;
    this.#owningLayer = null;
    this.#owningViewer = null;
    layer?.unregisterFeature(this);
  }

  attributeChangedCallback(): void {
    if (!this.#connected) return;
    // `zoom` / `min` / `max` change the properties baked into the
    // aggregated GeoJSON. Rebuild via the layer's coalescer so
    // batched attribute writes fold into a single source update.
    this.#owningLayer?.notifyFeaturesChanged();
  }
}
