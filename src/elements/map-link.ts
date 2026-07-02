import {
  formatPcrsExtent,
  gcrsCornersToPcrsBounds,
  pcrsBoundsOverlap,
  projectionMaxZoom,
  projectionPcrsBounds,
  type MapmlExtent
} from '../core/crs';
import { inputsToPcrsBounds, inputsToZoomRange } from '../core/inputBounds';
import { evaluateTileTemplate, trefTokens } from '../core/template';
import type { MapExtent } from './map-extent';
import type { MapLayer } from './map-layer';
import type { MapmlViewer } from './mapml-viewer';

let nextLinkId = 0;

// Any `image/*` subtype is acceptable — MapLibre downloads the tile via
// the browser's image loader, so anything the browser can decode as an
// image works. The default when no `type` attribute is present is
// `image/*`, matching MapML.js's `get type()` in `src/map-link.js`
// ("return this.getAttribute('type') || 'image/*'").
const IMAGE_TYPE = /^image\//i;

/**
 * `<map-link>` — minimal skeleton.
 *
 * Initial scope: `rel="tile" type="image/*"` inside a `<map-extent>` whose
 * sibling `<map-input>` elements declare the variables referenced by `tref`.
 * The URL template engine rewrites the author-chosen variable names to
 * MapLibre-native `{x}/{y}/{z}` tokens for the OSMTILE / Web Mercator case.
 *
 * Other `rel` values (`features`, `image`, `query`, `style`, `alternate`,
 * `self`, `license`, `stylesheet`, …) are recognised but currently no-ops.
 */
export class MapLink extends HTMLElement {
  static readonly observedAttributes = ['rel', 'tref', 'type', 'tms', 'disabled'] as const;

  #registeredId: string | undefined;
  #connected = false;
  /**
   * Captured at connect-time. By the time `disconnectedCallback` runs the
   * link is already detached from its ancestor chain, so `closest()` would
   * return `null` and we'd leak the renderer layer.
   */
  #owningViewer: MapmlViewer | null = null;
  #owningExtent: MapExtent | null = null;

  get rel(): string {
    return (this.getAttribute('rel') ?? '').toLowerCase();
  }

  get tref(): string {
    return this.getAttribute('tref') ?? '';
  }

  get type(): string {
    // Default to `image/*` when the attribute is absent, matching
    // MapML.js. Non-image tile types (text/mapml, application/pmtiles)
    // must be declared explicitly.
    return this.getAttribute('type') || 'image/*';
  }

  get tms(): boolean {
    return this.hasAttribute('tms');
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }

  get viewer(): MapmlViewer | null {
    return this.#owningViewer ?? (this.closest('mapml-viewer') as MapmlViewer | null);
  }

  get parentExtent(): MapExtent | null {
    return this.#owningExtent ?? (this.closest('map-extent') as MapExtent | null);
  }

  get parentLayer(): MapLayer | null {
    return this.closest('map-layer') as MapLayer | null;
  }

  /**
   * The multi-CRS extent envelope for this link's `tref` (matches the
   * shape of `<map-extent>.extent` / `<map-layer>.extent`). Returns
   * `null` for links that don't carry a URL template (`rel="license"`,
   * `rel="self"`, `rel="style"`, `rel="stylesheet"`, `rel="alternate"`
   * without a tref, \u2026) and for links that aren't inside a
   * `<map-extent>` (\u2014 there's no CRS context in which to compute
   * the envelope).
   *
   * Derivation mirrors MapML.js's `<map-link>.getBounds()` +
   * `_getZoomBounds`:
   *
   *   - Only the `<map-input>` elements *referenced by this tref*
   *     contribute to the link's bounds and zoom range \u2014 so a link
   *     can be more specific than its enclosing extent (e.g. a WMS
   *     `rel="image"` link whose tref binds four location inputs to
   *     `bbox={w},{s},{e},{n}` inherits their min/max even when the
   *     extent's other inputs have none).
   *   - **bounds** fallback: referenced `<map-input type="location">`
   *     pair \u2192 parent `<map-extent>`'s `<map-meta name="extent">`
   *     \u2192 parent `<map-layer>`'s `<map-meta name="extent">` \u2192
   *     projection whole extent.
   *   - **zoom** fallback: parent extent's `<map-meta name="zoom">`
   *     \u2192 parent layer's `<map-meta name="zoom">` \u2192 referenced
   *     `<map-input type="zoom">` min/max \u2192 projection native
   *     range (0..24 for OSMTILE).
   */
  get extent(): MapmlExtent | null {
    if (!this.hasAttribute('tref')) return null;
    const extent = this.parentExtent;
    if (extent === null) return null;
    const projection = extent.units;
    const layer = this.parentLayer;

    const allInputs = extent.getInputs();
    const tokens = trefTokens(this.tref);
    const referenced =
      tokens.length === 0 ? allInputs : allInputs.filter((i) => tokens.includes(i.name));

    let pcrs = inputsToPcrsBounds(referenced, projection);
    if (pcrs === null) {
      const em = extent.extentMeta;
      if (em !== null) {
        pcrs = gcrsCornersToPcrsBounds(em.southWest, em.northEast);
      } else {
        const lm = layer?.extentMeta ?? null;
        if (lm !== null) {
          pcrs = gcrsCornersToPcrsBounds(lm.southWest, lm.northEast);
        } else {
          pcrs = projectionPcrsBounds(projection);
        }
      }
    }

    const extentZm = extent.zoomMeta;
    const layerZm = layer?.zoomMeta ?? null;
    const inputZ = inputsToZoomRange(referenced);
    const zoom =
      extentZm !== null
        ? { minZoom: extentZm.min, maxZoom: extentZm.max }
        : layerZm !== null
          ? { minZoom: layerZm.min, maxZoom: layerZm.max }
          : inputZ !== null
            ? inputZ
            : { minZoom: 0, maxZoom: projectionMaxZoom(projection) };

    return formatPcrsExtent(pcrs, projection, zoom);
  }

  /**
   * True when this link would render at the map's current view: it
   * has a `tref`, isn't `disabled`, its `.extent.zoom` covers the
   * current zoom, and its `.extent` PCRS bounds overlap the viewer's
   * PCRS bounds. Returns `false` for tref-less links (they render
   * nothing to check).
   *
   * Ports MapML.js's `<map-link>.isVisible()` +
   * `TemplatedTileLayer.isVisible()`. Consumed by
   * {@link MapExtent#validateDisabled} to decide whether an extent
   * has anything to draw at the current view \u2014 an extent with no
   * visible template becomes `disabled` even when its projection
   * matches the viewer's.
   */
  isVisible(): boolean {
    if (this.disabled) return false;
    if (!this.hasAttribute('tref')) return false;
    const linkExt = this.extent;
    if (linkExt === null) return false;
    const viewer = this.viewer;
    const viewerExt = viewer?.extent;
    if (viewerExt === null || viewerExt === undefined) return false;
    const map = viewer!.renderer.map;
    if (!map) return false;
    const z = map.getZoom();
    if (z < linkExt.zoom.minZoom || z > linkExt.zoom.maxZoom) return false;
    const linkPcrs = {
      min: [
        linkExt.topLeft.pcrs.horizontal,
        linkExt.bottomRight.pcrs.vertical
      ] as [number, number],
      max: [
        linkExt.bottomRight.pcrs.horizontal,
        linkExt.topLeft.pcrs.vertical
      ] as [number, number]
    };
    const viewPcrs = {
      min: [
        viewerExt.topLeft.pcrs.horizontal,
        viewerExt.bottomRight.pcrs.vertical
      ] as [number, number],
      max: [
        viewerExt.bottomRight.pcrs.horizontal,
        viewerExt.topLeft.pcrs.vertical
      ] as [number, number]
    };
    return pcrsBoundsOverlap(linkPcrs, viewPcrs);
  }

  /**
   * Pan + zoom the viewer to this link's bounds. No-op when the link
   * has no `tref` (there's no CRS context in which to compute the
   * envelope) or isn't inside a `<map-extent>`.
   *
   * Uses the same `fitBounds` + zoom-range clamp pattern as
   * {@link MapExtent.zoomTo} / {@link MapLayer.zoomTo}: MapLibre picks
   * the natural zoom that fits the bbox, capped at
   * `.extent.zoom.maxZoom`, then bumped up to `.zoom.minZoom` if it
   * lands below. Mirrors MapML.js's `<map-link>.zoomTo()` via
   * `Util.getMaxZoom(bounds, map, minZoom, maxZoom)`.
   */
  zoomTo(): void {
    const map = this.viewer?.renderer.map;
    if (!map) return;
    const ext = this.extent;
    if (ext === null) return;
    const west = ext.topLeft.gcrs.horizontal;
    const north = ext.topLeft.gcrs.vertical;
    const east = ext.bottomRight.gcrs.horizontal;
    const south = ext.bottomRight.gcrs.vertical;
    map.fitBounds(
      [
        [west, south],
        [east, north]
      ],
      {
        animate: false,
        padding: 0,
        maxZoom: ext.zoom.maxZoom
      }
    );
    if (map.getZoom() < ext.zoom.minZoom) {
      map.setZoom(ext.zoom.minZoom);
    }
  }

  connectedCallback(): void {
    // `data-moving` on an ancestor `<map-layer>` / `<map-extent>`
    // signals that the parent is being re-parented as part of the
    // layer-control drag-to-reorder shuffle. Skip apply so the
    // renderer layer we already registered stays attached across the
    // DOM move — matches MapML.js's `data-moving` contract in
    // `src/map-link.js`.
    if (this.closest('[data-moving]')) return;
    this.#owningViewer = this.closest('mapml-viewer') as MapmlViewer | null;
    this.#owningExtent = this.closest('map-extent') as MapExtent | null;
    this.#connected = true;
    void this.#apply();
  }

  disconnectedCallback(): void {
    // See connectedCallback: skip teardown when this link is only
    // being re-parented as part of a drag-to-reorder DOM shuffle.
    if (this.closest('[data-moving]')) return;
    this.#connected = false;
    this.#teardown();
    this.#owningViewer = null;
    this.#owningExtent = null;
  }

  attributeChangedCallback(): void {
    if (!this.#connected) return;
    // Simplest correct strategy: tear down and re-register.
    this.#teardown();
    void this.#apply();
  }

  async #apply(): Promise<void> {
    if (this.disabled) return;
    const viewer = this.viewer;
    if (!viewer) return;

    if (this.rel !== 'tile') {
      // Other rel values are not yet supported by this renderer skeleton.
      return;
    }

    if (!IMAGE_TYPE.test(this.type)) {
      console.warn(
        `<map-link rel="tile">: unsupported type ${JSON.stringify(this.type)}; ` +
          'only image/* tile types are implemented so far. Omit the ' +
          '`type` attribute to accept the image/* default.'
      );
      return;
    }

    const tref = this.tref;
    if (!tref) {
      console.warn('<map-link rel="tile"> missing `tref` attribute; ignoring.');
      return;
    }

    const extent = this.parentExtent;
    if (!extent) {
      console.warn(
        '<map-link rel="tile"> must be inside a <map-extent> with matching <map-input> children. Ignoring.'
      );
      return;
    }

    const result = evaluateTileTemplate(tref, extent.getInputs(), extent.units);
    if (result.kind === 'error') {
      console.warn(`<map-link rel="tile">: ${result.reason}`);
      return;
    }

    await viewer.whenReady();
    if (!this.#connected) return;

    const id = `map-link-${++nextLinkId}`;
    const attribution = this.#extractAttribution();
    const zoomMeta = this.parentLayer?.zoomMeta;
    viewer.renderer.addRasterTileLayer({
      id,
      tiles: [result.url],
      scheme: this.tms ? 'tms' : 'xyz',
      visible: extent.effectivelyVisible,
      ...(attribution !== undefined ? { attribution } : {}),
      ...(zoomMeta !== null && zoomMeta !== undefined
        ? { minzoom: zoomMeta.min, maxzoom: zoomMeta.max }
        : {})
    });

    this.#registeredId = id;
    extent.registerChildLayer(id);

    // Now that this template is registered and would answer
    // `isVisible()` truthfully, re-run the parent extent's disabled
    // check. Matches MapML.js's `_enableLink()`, which finishes with
    // `this.getLayerEl()._validateDisabled()` so the extent (and its
    // owning layer) leave the transient `disabled` state they may
    // have been placed in when the extent connected before its links
    // had upgraded (a race common on paste / dynamic insertion).
    extent.validateDisabled();
  }

  #teardown(): void {
    if (!this.#registeredId) return;
    const id = this.#registeredId;
    this.#registeredId = undefined;
    this.viewer?.renderer.removeLayer(id);
    const extent = this.parentExtent;
    extent?.unregisterChildLayer(id);
    // Mirror of the `#apply()` revalidation \u2014 removing the last
    // visible template on an extent should flip it (and its owning
    // layer) back to disabled without waiting for the next `moveend`.
    extent?.validateDisabled();
  }

  /**
   * Build attribution HTML from the owning layer's `<map-link rel="license">`
   * children. MapML conveys attribution through license links (per the
   * `<map-link>` spec — "the hyperlink is presented in the attribution
   * control") rather than an `attribution=` attribute. Multiple license
   * links are joined with `; ` for parity with MapLibre's own multi-source
   * attribution joiner.
   */
  #extractAttribution(): string | undefined {
    const layer = this.parentLayer;
    if (!layer) return undefined;
    const parts: string[] = [];
    for (const child of layer.children) {
      if (child.tagName.toLowerCase() !== 'map-link') continue;
      const rel = (child.getAttribute('rel') ?? '').toLowerCase();
      if (rel !== 'license') continue;
      const title = child.getAttribute('title') ?? '';
      const href = child.getAttribute('href') ?? '';
      if (!title && !href) continue;
      parts.push(formatLicenseLink(title, href));
    }
    return parts.length > 0 ? parts.join('; ') : undefined;
  }
}

function formatLicenseLink(title: string, href: string): string {
  const text = escapeHtml(title || href);
  if (!href) return text;
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${text}</a>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
