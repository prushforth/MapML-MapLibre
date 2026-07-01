import { evaluateTileTemplate } from '../core/template';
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

  connectedCallback(): void {
    this.#owningViewer = this.closest('mapml-viewer') as MapmlViewer | null;
    this.#owningExtent = this.closest('map-extent') as MapExtent | null;
    this.#connected = true;
    void this.#apply();
  }

  disconnectedCallback(): void {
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
  }

  #teardown(): void {
    if (!this.#registeredId) return;
    const id = this.#registeredId;
    this.#registeredId = undefined;
    this.viewer?.renderer.removeLayer(id);
    this.parentExtent?.unregisterChildLayer(id);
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
