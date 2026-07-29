import {
  formatPcrsExtent,
  osmtileGcrsToPcrs,
  osmtilePcrsToTcrs,
  OSMTILE_TILE_SIZE,
  pcrsBoundsOverlap,
  projectionMaxZoom,
  projectionPcrsBounds,
  type MapmlExtent
} from '../core/crs';
import { inputsToPcrsBounds, inputsToZoomRange } from '../core/inputBounds';
import {
  evaluateFeaturesTemplate,
  evaluateImageTemplate,
  evaluateQueryTemplate,
  evaluateTileTemplate,
  trefTokens,
  type ClickSnapshot,
  type ViewSnapshot
} from '../core/template';
import { parseQueryResponse, type QueryFeatureProperties } from '../core/queryResponse';
import { contentRootOf, shadowCrossingClosest, shadowCrossingClosestByTag } from '../core/shadow';
import type { Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl';
import { MapExtent } from './map-extent';
import { MapLayer } from './map-layer';
import type { MapmlViewer } from './mapml-viewer';
import type { RendererLayer } from '../core/LayerGroup';
import type { ImageRendererLayer } from '../core/RendererHandles';

let nextLinkId = 0;

// Any `image/*` subtype is acceptable — MapLibre downloads the tile via
// the browser's image loader, so anything the browser can decode as an
// image works. The default when no `type` attribute is present is
// `image/*`, matching MapML.js's `get type()` in `src/map-link.js`
// ("return this.getAttribute('type') || 'image/*'").
const IMAGE_TYPE = /^image\//i;

/**
 * Absolute-URL matcher for the {@link MapLink.#resolveAgainstBase}
 * fast path. Matches:
 *   - `scheme://…` (e.g. `https://tile.example/…`)
 *   - `//host/…` (protocol-relative)
 *   - `data:…` / `blob:…` (opaque schemes)
 *
 * Anything not matching is treated as a relative reference and gets
 * resolved against the link's base URL.
 */
const ABSOLUTE_URL_RE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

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
  static readonly observedAttributes = ['rel', 'tref', 'type', 'tms', 'disabled', 'href', 'media'] as const;

  /**
   * Renderer-side layer id we registered under. Retained for logging
   * / debugging and for the transitional `#registeredId` field's
   * historical semantics; the primary handle reference lives on
   * {@link #handle}.
   */
  #registeredId: string | undefined;
  /**
   * The `RendererLayer` handle created by the renderer's factory when
   * this link applies a `rel="tile"` / `rel="image"`. Owned by this
   * link; the extent's `LayerGroup` holds a reference too via
   * `extent.group.addLayer(handle)`. On teardown we detach from the
   * group and call `handle.remove()` to tear down the MapLibre state.
   */
  #handle: RendererLayer | undefined;
  #connected = false;
  /**
   * Bound `moveend` listener for `rel="image"` links. Retained so
   * {@link #teardown} can remove the exact function reference we
   * registered — MapLibre keys listeners by identity, so a fresh
   * closure would leak the old one.
   */
  #moveendListener: (() => void) | undefined;
  /**
   * `true` while this link is registered with the viewer's
   * query-click coordinator (see {@link MapmlViewer.registerQueryLink}).
   * Set in `#applyQuery`, cleared in `#teardown`. Guards against
   * double-registrations and against unregistering a link that
   * never registered.
   */
  #registeredAsQueryLink = false;
  /**
   * Monotonic token for the current in-flight `rel="features"` fetch.
   * Every new fetch pass bumps this and captures the value; when the
   * fetch resolves we bail out if the token has since moved (another
   * moveend / tref change kicked off a newer load). Prevents stale
   * grafts when the viewer pans rapidly.
   */
  #featuresFetchToken = 0;
  /**
   * `true` while `rel="features"` is running in remote (tref-driven)
   * mode. Set in `#applyFeatures`, cleared in `#teardown`. Guards the
   * cleanup path so a shadow-root wipe only fires for links that
   * actually installed a graft.
   */
  #featuresRemoteActive = false;

  /**
   * Contributor handle registered with the owning `<map-layer>`'s
   * style aggregator (see
   * {@link ../elements/map-layer.MapLayer.registerStyle}) while
   * this link is running as `rel="stylesheet"`. The `cssText` field
   * is mutated in place on fetch success so the layer sees fresh
   * text without needing a re-register — matches the
   * MutationObserver-driven update path used by `<map-style>`.
   *
   * `null` when the link is not (or no longer) a stylesheet. Set in
   * `#applyStylesheet`, cleared in `#teardown`.
   */
  #stylesheetContributor: { cssText: string; isActive: boolean } | null = null;
  /**
   * The `<map-layer>` we registered the stylesheet contributor with.
   * Captured at register time so `#teardown` can unregister even
   * when the link has since been detached from its ancestor chain.
   */
  #stylesheetOwner: MapLayer | null = null;
  /**
   * Monotonic token for the current in-flight `rel="stylesheet"`
   * fetch. Same pattern as `#featuresFetchToken` — bumped on every
   * new fetch; a resolving fetch that finds the token has moved
   * discards its response rather than overwriting a newer one.
   */
  #stylesheetFetchToken = 0;
  /**
   * The `<div>` returned by {@link getLayerControlOption} for a
   * `rel="style"` / `rel="self style"` / `rel="style self"` link —
   * a radio input + label that the enclosing `<map-layer>`'s
   * {@link MapLayer.getLayerControlHTML} slots into an
   * `.mapml-layer-item-style` `<details>`. Built in
   * {@link #applyStyle}, dropped in {@link #teardown}. Radios in
   * the same group share a `name` derived from the owning layer
   * so at most one alternate style is picked at a time.
   */
  #styleOption: HTMLDivElement | null = null;
  /**
   * Captured at connect-time. By the time `disconnectedCallback` runs the
   * link is already detached from its ancestor chain, so `closest()` would
   * return `null` and we'd leak the renderer layer.
   */
  #owningViewer: MapmlViewer | null = null;
  #owningExtent: MapExtent | null = null;

  /**
   * Live matcher returned by {@link MapmlViewer.matchMedia} while the
   * `media` attribute is populated. `null` when the attribute is
   * absent / empty, or before the initial async registration completes.
   * Owned by this link; disposed in {@link #teardownMediaQuery}.
   */
  #mql: MediaQueryList | null = null;
  /**
   * Bound change handler shared across the `#mql` lifetime.
   * Retained so `removeEventListener` sees the same identity used at
   * registration time — MapLibre / MediaQueryList both key listeners
   * by identity, and re-binding on every registration would leak the
   * previous closure.
   *
   * The handler's job is trivial: flip `this.disabled` to match the
   * inverted verdict. All downstream teardown/reapply cascades
   * through the existing `disabled` attributeChangedCallback path
   * (which calls {@link #teardown} + {@link #apply}), matching
   * MapML.js's `<map-link>._registerMediaQuery` shape.
   */
  #mqlChangeHandler: (() => void) | null = null;
  /**
   * Monotonic token bumped on every {@link #registerMediaQuery} call.
   * When {@link MapmlViewer.whenReady} resolves we bail if the token
   * has since moved — protects against a stale async registration
   * clobbering a fresher `media` value or a disconnect.
   */
  #mqlRegisterToken = 0;

  get rel(): string {
    return (this.getAttribute('rel') ?? '').toLowerCase();
  }

  get tref(): string {
    return this.getAttribute('tref') ?? '';
  }

  get href(): string {
    return this.getAttribute('href') ?? '';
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

  /**
   * Reflect a JS write to the `disabled` attribute. Matches
   * MapML.js's `<map-link>.disabled` setter in `src/map-link.js`.
   * The subsequent `attributeChangedCallback` tears the link down
   * (releasing any renderer layer / listener / query registration
   * / shadow-root graft) and re-runs `#apply()` on the way back to
   * enabled.
   */
  set disabled(value: boolean) {
    if (value) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }

  /**
   * The current `media` attribute value, or empty string when absent.
   * When non-empty, the link is gated by a {@link MediaQueryList} the
   * viewer builds via {@link MapmlViewer.matchMedia}: whenever the
   * query does not match, this link is `disabled` (via {@link disabled}),
   * which cascades through the existing extent/layer disabled tally.
   * Matches MapML.js's `<map-link>.media` on `src/map-link.js`.
   */
  get media(): string {
    return this.getAttribute('media') ?? '';
  }
  set media(value: string) {
    if (value === '' || value === null || value === undefined) {
      this.removeAttribute('media');
    } else {
      this.setAttribute('media', value);
    }
  }

  get viewer(): MapmlViewer | null {
    return (
      this.#owningViewer ??
      (shadowCrossingClosestByTag(this, 'mapml-viewer') as MapmlViewer | null)
    );
  }

  get parentExtent(): MapExtent | null {
    // Shadow-crossing walker: Slice B lands remote content inside
    // `<map-layer>`'s shadow root, and `closest()` does not cross
    // shadow boundaries.
    return (
      this.#owningExtent ??
      shadowCrossingClosest(
        this,
        (el): el is MapExtent => el instanceof MapExtent
      )
    );
  }

  get parentLayer(): MapLayer | null {
    return shadowCrossingClosest(
      this,
      (el): el is MapLayer => el instanceof MapLayer
    );
  }

  /**
   * MapML.js JS-API parity: returns the ancestor `<mapml-viewer>`
   * (or `null` when this link is detached). Thin alias for the
   * shadow-crossing {@link viewer} getter — kept for source
   * compatibility with MapML.js callers (`link.getMapEl()`).
   */
  getMapEl(): MapmlViewer | null {
    return this.viewer;
  }

  /**
   * MapML.js JS-API parity: returns the ancestor `<map-layer>` (or
   * `null` when this link is detached). Thin alias for the
   * shadow-crossing {@link parentLayer} getter — kept for source
   * compatibility with MapML.js callers (`link.getLayerEl()`).
   */
  getLayerEl(): MapLayer | null {
    return this.parentLayer;
  }

  /**
   * Base URL against which this link's `tref` (and any `href`)
   * should resolve. For **shadow-hosted links** (i.e. this link
   * lives inside a `<map-layer src="…">` remote MapML doc), the
   * base is the remote doc's URL — so relative `tref`s in a
   * remote doc address the remote server, not the host HTML page.
   * For **light-DOM links**, the base is this element's own
   * `baseURI` (the host page).
   *
   * Mirrors MapML.js's `getBase()` in `src/map-link.js:920-936`.
   * The check `getRootNode() instanceof ShadowRoot` is the DOM-
   * standard way to detect shadow hosting.
   */
  #getBaseUrl(): string {
    const root = this.getRootNode();
    if (root instanceof ShadowRoot) {
      const host = root.host as HTMLElement;
      const src = host.getAttribute('src');
      if (src) return new URL(src, host.baseURI).href;
    }
    return this.baseURI;
  }

  /**
   * Resolve a `tref` (possibly relative, possibly containing
   * `{z}`/`{x}`/`{y}`-style placeholders) against this link's
   * {@link #getBaseUrl}.
   *
   * Two subtleties:
   *   1. **Absolute URLs are returned as-is.** The WHATWG URL
   *      parser round-trips `{` → `%7B` even for absolute URLs,
   *      which would break MapLibre's tile-URL template engine.
   *      Since an absolute URL doesn't need base resolution, we
   *      just short-circuit.
   *   2. **Relative URLs preserve `{…}` placeholders.** Each
   *      placeholder is temporarily swapped for a URL-safe
   *      sentinel before `new URL(…)` runs, then swapped back on
   *      the way out. This keeps `{z}/{x}/{y}` intact for relative
   *      tile templates in a remote MapML doc.
   */
  #resolveAgainstBase(url: string): string {
    // Fast path: absolute URL (or protocol-relative). Return
    // unchanged so `{z}` etc. stay literal.
    if (ABSOLUTE_URL_RE.test(url)) return url;
    // Relative resolution with placeholder preservation.
    const placeholders: string[] = [];
    const marked = url.replace(/\{[^}]+\}/g, (m) => {
      const key = `__MAPML_PH_${placeholders.length}__`;
      placeholders.push(m);
      return key;
    });
    const resolved = new URL(marked, this.#getBaseUrl()).href;
    return resolved.replace(
      /__MAPML_PH_(\d+)__/g,
      (_m, idx) => placeholders[Number(idx)]!
    );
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
    // `rel="features"` supports a tref-less inline mode where the
    // link's `<map-feature>` children live directly in the light DOM.
    // Every other rel value (tile/image/query/…) requires a tref to
    // have an extent \u2014 without one there's nothing to render or
    // fetch, so `.extent` is meaningless.
    const isInlineFeatures =
      this.rel === 'features' && !this.hasAttribute('tref');
    if (!this.hasAttribute('tref') && !isInlineFeatures) return null;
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
        pcrs = em.bounds;
      } else {
        const lm = layer?.extentMeta ?? null;
        if (lm !== null) {
          pcrs = lm.bounds;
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
   * has a `tref` (or is a `rel="features"` inline link), isn't
   * `disabled`, its `.extent.zoom` covers the current zoom, and its
   * `.extent` PCRS bounds overlap the viewer's PCRS bounds. Returns
   * `false` for tref-less non-features links (they render nothing to
   * check).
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
    const isInlineFeatures =
      this.rel === 'features' && !this.hasAttribute('tref');
    if (!this.hasAttribute('tref') && !isInlineFeatures) return false;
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
    // Shadow-crossing lookups: remote-hosted links (Slice B) sit
    // inside `<map-layer>`'s shadow root, so `Element.closest` alone
    // would stop at the shadow boundary and return null.
    this.#owningViewer = shadowCrossingClosestByTag(
      this,
      'mapml-viewer'
    ) as MapmlViewer | null;
    this.#owningExtent = shadowCrossingClosestByTag(
      this,
      'map-extent'
    ) as MapExtent | null;
    this.#connected = true;
    void this.#apply();
    // Register the media-query gate after the initial apply, matching
    // MapML.js's `<map-link>.connectedCallback` ordering. When the
    // media query doesn't match, `#registerMediaQuery` sets
    // `this.disabled = true`, which triggers the usual
    // `attributeChangedCallback` → `#teardown` cascade — a small
    // wasted round-trip on the mismatch case, but keeps the
    // "matches from the start" fast path allocation-free.
    if (this.media !== '') {
      void this.#registerMediaQuery(this.media);
    }
  }

  disconnectedCallback(): void {
    // See connectedCallback: skip teardown when this link is only
    // being re-parented as part of a drag-to-reorder DOM shuffle.
    if (this.closest('[data-moving]')) return;
    this.#connected = false;
    this.#teardownMediaQuery();
    this.#teardown();
    this.#owningViewer = null;
    this.#owningExtent = null;
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null
  ): void {
    if (!this.#connected) return;
    if (name === 'media') {
      // Media changes route through the media-query pipeline, which
      // in turn drives `disabled` — that then re-enters
      // `attributeChangedCallback('disabled', …)` and runs the usual
      // teardown + apply below. Skipping the direct teardown here
      // avoids a redundant round-trip on the (common) mismatch case.
      if (oldValue !== newValue) {
        void this.#registerMediaQuery(newValue ?? '');
      }
      return;
    }
    // Simplest correct strategy: tear down and re-register.
    this.#teardown();
    void this.#apply();
    // A `rel="features"` link's `disabled` (or `rel`, or `tref`)
    // toggle changes what the enclosing `<map-layer>`'s aggregated
    // GeoJSON source should contain: inline light-DOM children of
    // a now-disabled link must drop out of the source (and re-enter
    // when re-enabled). The rebuild walker in
    // `MapLayer.#rebuildFeatures` reads the link's `disabled`
    // attribute directly, so all we need to do here is nudge the
    // layer to re-run that walk. Idempotent — no-op if there are
    // no features under this layer.
    if (this.rel === 'features') {
      this.parentLayer?.notifyFeaturesChanged();
    }
  }

  /**
   * Public teardown + re-apply, callable from
   * {@link MapExtent.refreshLinks}. Used by `<map-select>` change
   * events (and any future sibling that mutates the extent's
   * template-variable set) so the link picks up the new value on
   * the next fetch / registration pass. No-op when the link isn't
   * connected \u2014 the reactive connect path will apply anyway.
   */
  refresh(): void {
    if (!this.#connected) return;
    this.#teardown();
    void this.#apply();
  }

  async #apply(): Promise<void> {
    if (this.disabled) return;
    const viewer = this.viewer;
    if (!viewer) return;

    const rel = this.rel;
    if (rel === 'tile') {
      await this.#applyTile(viewer);
      return;
    }
    if (rel === 'image') {
      await this.#applyImage(viewer);
      return;
    }
    if (rel === 'query') {
      await this.#applyQuery(viewer);
      return;
    }
    if (rel === 'features') {
      await this.#applyFeatures(viewer);
      return;
    }
    if (rel === 'stylesheet') {
      await this.#applyStylesheet();
      return;
    }
    if (
      rel === 'style' ||
      rel === 'self' ||
      rel === 'style self' ||
      rel === 'self style'
    ) {
      this.#applyStyle();
      return;
    }
    // Other rel values are not yet supported by this renderer skeleton.
  }

  async #applyTile(viewer: MapmlViewer): Promise<void> {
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

    if (result.kind === 'wms-tile') {
      // Bbox-per-tile shape. The template URL still contains the
      // four corner tokens; the renderer's `mapmlwmstile://`
      // protocol handler substitutes them per tile. The CS to
      // substitute in is inferred from the first corner input's
      // units — every corner input in a well-formed extent shares
      // the same units (mixing `units="pcrs"` with `units="gcrs"`
      // on the same tref would produce nonsensical bboxes).
      const unitsForCorners = this.#wmsTileUnits(result.cornerMap, extent);
      this.#handle = viewer.renderer.createWmsTileLayer({
        id,
        templateUrl: this.#resolveAgainstBase(result.templateUrl),
        cornerMap: result.cornerMap,
        unitsForCorners,
        scheme: this.tms ? 'tms' : 'xyz',
        visible: extent.renders,
        ...(attribution !== undefined ? { attribution } : {}),
        ...(zoomMeta !== null && zoomMeta !== undefined
          ? { minzoom: zoomMeta.min, maxzoom: zoomMeta.max }
          : {})
      });
    } else {
      this.#handle = viewer.renderer.createRasterTileLayer({
        id,
        // Resolve relative trefs against the owning `<map-layer>`'s
        // `src` when this link is shadow-hosted. Absolute trefs pass
        // through unchanged. `{z}`/`{x}`/`{y}` placeholders survive
        // WHATWG URL parsing.
        tiles: [this.#resolveAgainstBase(result.url)],
        scheme: this.tms ? 'tms' : 'xyz',
        visible: extent.renders,
        ...(attribution !== undefined ? { attribution } : {}),
        ...(zoomMeta !== null && zoomMeta !== undefined
          ? { minzoom: zoomMeta.min, maxzoom: zoomMeta.max }
          : {})
      });
    }

    this.#registeredId = id;
    // Add the handle to the extent's group. The group's cascade
    // pushes the current effective rendered + opacity onto the
    // handle immediately via `#pushEffectiveToChild`. Also notifies
    // the layer control that this extent now has content.
    extent.group.addLayer(this.#handle);
    extent.viewer?.notifyLayersChanged();

    // Now that this template is registered and would answer
    // `isVisible()` truthfully, re-run the parent extent's disabled
    // check. Matches MapML.js's `_enableLink()`, which finishes with
    // `this.getLayerEl()._validateDisabled()` so the extent (and its
    // owning layer) leave the transient `disabled` state they may
    // have been placed in when the extent connected before its links
    // had upgraded (a race common on paste / dynamic insertion).
    extent.validateDisabled();
  }

  /**
   * Set up a `rel="image"` template as a MapLibre `type: "image"`
   * source, then register a `moveend` listener that recomputes the
   * URL + corner coordinates every time the viewport changes.
   *
   * The initial resolve happens once the map has fired `load` so
   * `map.getBounds()` returns the real viewport (not the constructor
   * defaults). Every subsequent `moveend` re-resolves the template
   * against the new view — matches MapML.js's
   * `TemplatedImageLayer._onMoveEnd`.
   */
  async #applyImage(viewer: MapmlViewer): Promise<void> {
    const tref = this.tref;
    if (!tref) {
      console.warn('<map-link rel="image"> missing `tref` attribute; ignoring.');
      return;
    }

    const extent = this.parentExtent;
    if (!extent) {
      console.warn(
        '<map-link rel="image"> must be inside a <map-extent> with matching <map-input> children. Ignoring.'
      );
      return;
    }

    await viewer.whenReady();
    if (!this.#connected) return;
    const map = viewer.renderer.map;
    if (!map) return;

    const inputs = extent.getInputs();
    const units = extent.units;

    // Resolve once against the current view. If the resolution fails
    // (missing input, unsupported axis, non-OSMTILE), warn and bail out
    // — we don't want to register a listener that will fail on every
    // moveend.
    const first = evaluateImageTemplate(tref, inputs, units, buildViewSnapshot(map));
    if (first.kind === 'error') {
      console.warn(`<map-link rel="image">: ${first.reason}`);
      return;
    }

    const id = `map-link-${++nextLinkId}`;
    const attribution = this.#extractAttribution();
    const imageHandle = viewer.renderer.createImageLayer({
      id,
      // Resolve relative trefs against the owning `<map-layer>`'s
      // `src` when this link is shadow-hosted. `evaluateImageTemplate`
      // has already fully expanded query-string variables, so no
      // placeholder concerns here.
      url: this.#resolveAgainstBase(first.url),
      coordinates: first.coordinates,
      visible: extent.renders,
      ...(attribution !== undefined ? { attribution } : {})
    });
    this.#handle = imageHandle;

    this.#registeredId = id;
    extent.group.addLayer(imageHandle);
    extent.viewer?.notifyLayersChanged();

    // Re-resolve on every viewport change. The listener holds `this`
    // via a bound arrow; the reference is stored on `#moveendListener`
    // so teardown can pass the same function to `map.off`.
    const listener = (): void => {
      // The link may have been detached between the fire and the
      // callback invocation; short-circuit if so.
      if (this.#registeredId !== id) return;
      const currentMap = viewer.renderer.map;
      if (!currentMap) return;
      const view = buildViewSnapshot(currentMap);
      const next = evaluateImageTemplate(tref, extent.getInputs(), extent.units, view);
      if (next.kind === 'error') {
        // Author changed inputs live and the template no longer
        // resolves. Warn but keep the previous frame — a single
        // moveend blip shouldn't tear down the whole layer.
        console.warn(`<map-link rel="image">: ${next.reason}`);
        return;
      }
      imageHandle.update({
        url: this.#resolveAgainstBase(next.url),
        coordinates: next.coordinates
      });
    };
    this.#moveendListener = listener;
    map.on('moveend', listener);

    extent.validateDisabled();
  }

  /**
   * Set up a `rel="query"` link. No renderer layer is added \u2014 a
   * query is a *click handler* that fetches a server response and
   * opens a popup at the click location. We don't register our own
   * `map.on('click', ...)` here \u2014 instead we register with the
   * viewer's query-click coordinator, which iterates every
   * registered query link on each click and opens a *single*
   * popup with the aggregated features from every visible link.
   * This gives the expected "1/N total across all queried links"
   * counter that MapML.js provides via `QueryHandler._query` (which
   * fires every template in the top queryable layer in parallel and
   * concatenates the returned features).
   */
  async #applyQuery(viewer: MapmlViewer): Promise<void> {
    const tref = this.tref;
    if (!tref) {
      console.warn('<map-link rel="query"> missing `tref` attribute; ignoring.');
      return;
    }

    const extent = this.parentExtent;
    if (!extent) {
      console.warn(
        '<map-link rel="query"> must be inside a <map-extent> with matching <map-input> children. Ignoring.'
      );
      return;
    }

    await viewer.whenReady();
    if (!this.#connected) return;

    // Join the viewer's query-click coordinator. It maintains a
    // single map-level `click` handler that walks every registered
    // query link in DOM order, filters by {@link isVisible}, fires
    // each visible link's `performQueryFetch` in parallel via
    // `Promise.allSettled`, concatenates the resulting features
    // arrays, and opens one popup with the aggregate.
    viewer.registerQueryLink(this);
    this.#registeredAsQueryLink = true;

    // A query link participates in the extent's disabled-cascade
    // via `isVisible()`; a bare `<map-link rel="query">` with a
    // `tref` will now flip the extent to enabled if it was
    // otherwise-empty.
    extent.validateDisabled();
  }

  /**
   * Set up a `rel="features"` link. Two modes, distinguished by the
   * presence of a `tref` attribute:
   *
   *   * **Remote**: `tref` is set. On the initial `whenReady()` and
   *     every subsequent `moveend`, we evaluate the template against
   *     the current viewport, fetch the resulting MapML fragment,
   *     parse the XML, and adopt every `<map-feature>` (and other
   *     legal fragment content) into a shadow root on this link.
   *     Grafted `<map-feature>` elements upgrade + connect on
   *     insertion; each one walks up via `shadowCrossingClosestByTag`
   *     to register with the enclosing `<map-layer>`, which rebuilds
   *     its aggregated GeoJSON source to include them. Mirrors
   *     MapML.js's `TemplatedFeaturesOrTilesLayer._onMoveEnd`
   *     lifecycle.
   *   * **Inline**: no `tref`. The link acts as a light-DOM
   *     container: authored `<map-feature>` children live directly
   *     under `<map-link>` and don't require any fetch. The
   *     `<map-layer>` rebuild walker (see
   *     `MapLayer.#rebuildFeatures`) dives into `<map-link
   *     rel="features">.children` to pick them up. No shadow root is
   *     attached in this mode \u2014 leaving the light DOM authoritative.
   *
   * Neither mode registers its own renderer layer with the extent:
   * the aggregated source is owned by `<map-layer>`, so per-layer
   * visibility / opacity fan-out already covers the features under
   * this link. This matches the existing inline-under-`<map-layer>`
   * feature model.
   */
  async #applyFeatures(viewer: MapmlViewer): Promise<void> {
    const extent = this.parentExtent;
    if (!extent) {
      console.warn(
        '<map-link rel="features"> must be inside a <map-extent>. Ignoring.'
      );
      return;
    }

    await viewer.whenReady();
    if (!this.#connected) return;

    // Inline mode: no tref \u2192 features are already light-DOM
    // children. They register with the enclosing `<map-layer>` on
    // their own; nothing to fetch, no listener to install. The
    // extent's disabled-cascade still needs to know we're a
    // renderable participant \u2014 `isVisible()` returns true for a
    // `rel="features"` inline link when the current view intersects
    // the extent's bbox + zoom.
    if (!this.hasAttribute('tref')) {
      extent.validateDisabled();
      return;
    }

    // Remote mode: attach shadow root, install moveend listener,
    // fire an initial fetch. Grafted features register with the
    // outer `<map-layer>` when they connect, so the layer's rebuild
    // walker picks them up automatically.
    this.#ensureShadowRoot();
    this.#featuresRemoteActive = true;

    const map = viewer.renderer.map;
    if (!map) return;

    // Re-validate the extent's disabled state BEFORE the initial
    // fetch. The extent may have been flagged `disabled` back when
    // it ran its own `connectedCallback` — at that point its
    // `<map-link>` children (including this one) hadn't upgraded
    // yet, so `#anyTemplateVisible()` walked raw HTMLElements whose
    // `isVisible()` was `undefined`. Now that we're upgraded, a
    // re-run picks us up and clears the stale `disabled` state
    // before `#fetchFeaturesForView` reads `extent.renders`.
    // Without this the initial fetch is skipped and features only
    // appear after the first user pan (moveend re-runs
    // `#anyTemplateVisible()` via the viewer's `#revalidateDisabled`
    // handler). The equivalent seam in MapML.js is
    // `TemplatedFeaturesOrTilesLayer._onAdd` calling `_validateDisabled`
    // on install.
    extent.validateDisabled();

    // Initial fetch against the current viewport. Failing to resolve
    // the template up-front is a warn-and-skip: we still install the
    // moveend listener in case the author adds inputs live.
    void this.#fetchFeaturesForView(map, viewer);

    const listener = (): void => {
      if (!this.#connected || !this.#featuresRemoteActive) return;
      const currentMap = viewer.renderer.map;
      if (!currentMap) return;
      void this.#fetchFeaturesForView(currentMap, viewer);
    };
    this.#moveendListener = listener;
    map.on('moveend', listener);
  }

  /**
   * Called by {@link MapExtent} when its `checked` state flips, so a
   * `rel="features"` remote link can (re)fetch fresh data for the
   * current viewport now that the extent is (again) rendering. No-op
   * for inline (no-tref) links \u2014 those don't fetch, and their light-
   * DOM `<map-feature>` children are re-picked-up by the layer's
   * rebuild walker on the next `notifyFeaturesChanged` pass.
   *
   * @internal Called only by `MapExtent.attributeChangedCallback`.
   */
  refreshFeatures(): void {
    if (!this.#featuresRemoteActive) return;
    const viewer = this.viewer;
    const map = viewer?.renderer.map;
    if (!viewer || !map) return;
    void this.#fetchFeaturesForView(map, viewer);
  }

  /**
   * Attach (or reuse) a shadow root on this link. Used by remote-mode
   * `rel="features"` to graft the fetched MapML fragment. `mode:
   * 'open'` so external JS + tests can inspect the grafted content
   * via `linkEl.shadowRoot`. Mirrors {@link MapLayer.#ensureShadowRoot}.
   */
  #ensureShadowRoot(): ShadowRoot {
    return this.shadowRoot ?? this.attachShadow({ mode: 'open' });
  }

  /**
   * One remote-mode fetch pass: evaluate the template against the
   * current view, GET `text/mapml`, parse the response as XML, and
   * adopt every `<map-feature>` (plus `<map-tile>` / `<map-link>` /
   * `<map-meta>` / `<map-style>`) into the shadow root, replacing
   * any previous graft. Adopted `<map-feature>` elements register
   * with the enclosing `<map-layer>` on connect, which triggers a
   * rebuild of the aggregated GeoJSON source.
   *
   * Concurrency: every call bumps `#featuresFetchToken`; if a
   * newer call has started by the time this one resolves, we bail
   * out. Never throws: network / parse / template errors log
   * a warning and leave the previous graft in place (matches
   * MapML.js's `_onMoveEnd` swallow-and-continue behaviour). The
   * one exception: when {@link isVisible} is false (out of zoom
   * range or bounds), we intentionally clear the shadow root so
   * a layer that just moved out of view doesn't leak stale
   * features onto the aggregated source.
   */
  async #fetchFeaturesForView(map: MapLibreMap, viewer: MapmlViewer): Promise<void> {
    const extent = this.parentExtent ?? this.#owningExtent;
    if (extent === null) return;
    const tref = this.tref;
    if (tref === '') return;

    const token = ++this.#featuresFetchToken;

    // Not rendering (extent or layer unchecked, or extent disabled):
    // don't fire a fetch \u2014 there's nothing to draw and the
    // aggregated-source walker in `MapLayer.#rebuildFeatures` filters
    // by `extent.renders` too. Keep any prior graft in the shadow
    // root; the walker will skip it while unchecked and pick it
    // back up on re-check. Fresh data on re-check comes from
    // `MapExtent.attributeChangedCallback('checked')` calling
    // {@link refreshFeatures} on each child `rel="features"` link.
    if (!extent.renders) {
      return;
    }

    // Off-view / off-zoom: wipe any previously-grafted features so
    // they don't stay on the aggregated GeoJSON source. Matches
    // MapML.js's `_onMoveEnd` shortcut: `if (!this.isVisible())
    // { this.clearLayers(); return; }`.
    if (!this.isVisible()) {
      if (this.shadowRoot && this.shadowRoot.children.length > 0) {
        this.shadowRoot.replaceChildren();
      }
      return;
    }

    const view = buildViewSnapshot(map);
    const resolved = evaluateFeaturesTemplate(
      tref,
      extent.getInputs(),
      extent.units,
      view
    );
    if (resolved.kind === 'error') {
      console.warn(`<map-link rel="features">: ${resolved.reason}`);
      return;
    }
    const url = this.#resolveAgainstBase(resolved.url);

    let response: Response;
    try {
      response = await fetch(url, {
        redirect: 'follow',
        headers: { Accept: 'text/mapml' }
      });
    } catch (err) {
      console.warn(
        `<map-link rel="features"> fetch failed for ${url}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }
    if (token !== this.#featuresFetchToken) return;
    if (!this.#connected) return;
    if (!response.ok) {
      console.warn(
        `<map-link rel="features"> non-OK response for ${url}: HTTP ${response.status}`
      );
      return;
    }
    const text = await response.text();
    if (token !== this.#featuresFetchToken) return;
    if (!this.#connected) return;

    const parser = new DOMParser();
    let doc: XMLDocument;
    try {
      doc = parser.parseFromString(text, 'application/xml');
    } catch (err) {
      console.warn(
        `<map-link rel="features"> XML parse failed for ${url}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }
    if (doc.querySelector('parsererror')) {
      console.warn(`<map-link rel="features"> XML parse error in ${url}`);
      return;
    }

    // Same legal-content query MapML.js uses in
    // `TemplatedFeaturesOrTilesLayer._onMoveEnd` \u2014 excludes
    // `<map-extent>` (which would nest an inner templated layer)
    // but includes tiles + features + any accompanying styles /
    // meta / license links from the fragment's `<map-head>`.
    const grafts = doc.querySelectorAll(
      'map-head > map-link, map-body > map-link,' +
        'map-head > map-meta, map-body > map-meta,' +
        'map-head > map-style, map-body > map-style,' +
        'map-tile, map-feature'
    );

    const shadow = this.#ensureShadowRoot();
    // Wipe old graft first so grafted `<map-feature>` disconnect
    // callbacks fire in a defined order (before the new ones connect).
    // This produces a single coalesced rebuild on the enclosing
    // `<map-layer>` \u2014 both unregister-batches and register-batches
    // schedule via the same microtask flag.
    shadow.replaceChildren();

    const frag = document.createDocumentFragment();
    for (const node of grafts) {
      // Adopt from the XML doc into the host document so custom-
      // element upgrade kicks in. Because the fetched doc's
      // `<mapml->` root carries `xmlns="http://www.w3.org/1999/xhtml"`,
      // adopted elements arrive in the HTML namespace and upgrade
      // automatically on insertion.
      frag.appendChild(document.adoptNode(node));
    }
    if (token !== this.#featuresFetchToken) return;
    if (!this.#connected) return;
    shadow.appendChild(frag);
    // Suppress unused warning until the viewer plumbing needs it.
    void viewer;
  }

  /**
   * Resolve this link's `tref` against the given click event,
   * fetch the URL, parse the response, and return the array of
   * feature-shaped popup entries. Called by
   * {@link MapmlViewer#handleQueryClick} \u2014 the viewer's central
   * coordinator \u2014 for every registered + visible query link on
   * each map click, and aggregates the results into a single
   * popup.
   *
   * Never throws: network errors, non-OK responses, malformed
   * responses, disabled-links, and links that can't resolve their
   * template all short-circuit to an empty array so the coordinator
   * treats them as "this link contributed nothing to the group".
   *
   * @internal Called only by MapmlViewer's coordinator.
   */
  async performQueryFetch(
    e: MapMouseEvent
  ): Promise<QueryFeatureProperties[]> {
    if (this.disabled) return [];
    const viewer = this.viewer;
    if (!viewer) return [];
    const map = viewer.renderer.map;
    if (!map) return [];
    const tref = this.tref;
    const extent = this.parentExtent ?? this.#owningExtent;
    if (tref === '' || extent === null) return [];

    const view = buildViewSnapshot(map);
    const click = buildClickSnapshot(map, e);
    const resolved = evaluateQueryTemplate(
      tref,
      extent.getInputs(),
      extent.units,
      view,
      click
    );
    if (resolved.kind === 'error') {
      console.warn(`<map-link rel="query">: ${resolved.reason}`);
      return [];
    }

    // Resolve relative trefs against the owning `<map-layer>`'s
    // `src` when this link is shadow-hosted, else against the host
    // page. This is what makes `queryFeatureCSFallback`-style
    // remote docs work: their `tref`s are relative to the remote
    // doc's URL, not the page's.
    const url = this.#resolveAgainstBase(resolved.url);

    let response: Response;
    try {
      response = await fetch(url, { redirect: 'follow' });
    } catch (err) {
      console.warn(
        `<map-link rel="query"> fetch failed for ${url}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return [];
    }
    if (!this.#connected) return [];
    if (!response.ok) {
      console.warn(
        `<map-link rel="query"> non-OK response for ${url}: HTTP ${response.status}`
      );
      return [];
    }
    const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
    const text = await response.text();
    if (!this.#connected) return [];

    // Snapshot the map's zoom at fetch-completion time so query
    // responses that don't declare a `<map-feature zoom="N">`
    // attribute get a sensible default for their "Zoom to here"
    // link. `Math.round` matches MapML `<map-input type="zoom">`
    // integer semantics.
    const currentZoom = Math.round(map.getZoom());
    return parseQueryResponse(
      contentType,
      text,
      e.lngLat.lng,
      e.lngLat.lat,
      extent.units,
      viewer.locale,
      currentZoom
    );
  }

  /**
   * Track D — `<map-link rel="stylesheet" href="…">`. Fetches the CSS
   * text at `href` and registers a
   * {@link ../elements/map-layer.StyleContributor} with the enclosing
   * `<map-layer>`'s style aggregator, so the compiled rules feed the
   * same paint-expression pipeline as inline `<map-style>` blocks.
   * DOM styling (Track A) also applies — MapLibre's fetch response
   * is mirrored into a `<style>` in the viewer shadow root by the
   * layer's aggregator, so popup / control CSS in the stylesheet
   * works too (via the compiled ruleset falling through to unknown-
   * property paths, which are silently dropped for paint but still
   * present in the mirrored `<style>`).
   *
   * The contributor object is retained across fetch cycles: on
   * `href` change we bump `#stylesheetFetchToken`, re-fetch, and
   * mutate the same contributor in place — so the layer doesn't
   * see a register/unregister flap. Registration happens on the
   * first successful fetch; contribution is inactive (`isActive =
   * false`) until then, matching the "no styles applied until the
   * stylesheet has actually loaded" `<link rel="stylesheet">`
   * baseline behaviour.
   *
   * Concurrency: same monotonic-token guard as `rel="features"`.
   * Errors log a warning and leave the previous contribution in
   * place (idempotent — a subsequent successful fetch overwrites
   * the stale text).
   */
  async #applyStylesheet(): Promise<void> {
    const href = this.href;
    if (href === '') {
      console.warn(
        '<map-link rel="stylesheet">: missing `href` attribute; nothing to fetch.'
      );
      return;
    }
    // Walk up to the enclosing `<map-layer>`. Missing → the link is
    // used out-of-context; log and bail. Direct-child-of-viewer
    // authoring isn't in scope for v1 — style scoping is per-layer.
    const owner = this.parentLayer;
    if (owner === null) {
      console.warn(
        '<map-link rel="stylesheet">: no enclosing <map-layer>; ' +
          'stylesheet is scoped to a layer\'s features + shadow-root DOM.'
      );
      return;
    }
    // Register a fresh contributor if we don't already have one.
    // (Re-using the same object across href changes means the
    // layer's aggregator sees the mutated `cssText` without a
    // register / unregister flap.)
    if (this.#stylesheetContributor === null) {
      this.#stylesheetContributor = { cssText: '', isActive: false };
      this.#stylesheetOwner = owner;
      owner.registerStyle(this.#stylesheetContributor);
    } else if (this.#stylesheetOwner !== owner) {
      // Owner changed (rare — link re-parented). Unregister from
      // the old owner and register with the new.
      this.#stylesheetOwner?.unregisterStyle(this.#stylesheetContributor);
      this.#stylesheetOwner = owner;
      owner.registerStyle(this.#stylesheetContributor);
    }

    const token = ++this.#stylesheetFetchToken;
    const resolvedUrl = this.#resolveAgainstBase(href);
    let text: string;
    try {
      const response = await fetch(resolvedUrl);
      if (!response.ok) {
        console.warn(
          `<map-link rel="stylesheet" href="${href}">: HTTP ${response.status}; ignoring.`
        );
        return;
      }
      text = await response.text();
    } catch (err) {
      console.warn(
        `<map-link rel="stylesheet" href="${href}">: fetch failed — ${
          (err as Error).message ?? String(err)
        }`
      );
      return;
    }
    // Newer fetch already started (href changed, or link torn down
    // + re-applied). Discard our response — the newer call owns
    // the contributor now.
    if (token !== this.#stylesheetFetchToken) return;
    if (!this.#connected || this.#stylesheetContributor === null) return;

    this.#stylesheetContributor.cssText = text;
    this.#stylesheetContributor.isActive = true;
    this.#stylesheetOwner?.notifyStylesChanged();
  }

  /**
   * Build the radio-button `<div>` returned by
   * {@link getLayerControlOption} for a `rel="style"` /
   * `rel="self style"` / `rel="style self"` (and the underspecified
   * `rel="self"`) link. The div is not appended anywhere here — the
   * enclosing `<map-layer>`'s {@link MapLayer.getLayerControlHTML}
   * gathers every style link's option and drops them into a shared
   * `<details class="mapml-layer-item-style">` fieldset.
   *
   * Ports MapML.js's `_createSelfOrStyleLink()` in
   * `src/map-link.js`. Two shape details worth calling out:
   *
   *   1. **Radio grouping.** All radios in the same owning
   *      `<map-layer>` share a `name` attribute so exactly one is
   *      picked at a time. The `<map-layer>` is captured at build
   *      time so a subsequent teardown / rebuild in a fresh
   *      fieldset uses the same group name (or a fresh one if the
   *      layer identity has changed).
   *   2. **`self` vs `style`.** `rel="self style"` (or
   *      `rel="style self"`) means "this link URL is the *currently
   *      loaded* stylesheet"; its radio starts checked. Plain
   *      `rel="style"` marks an *alternate*, unchecked at start.
   *
   * On click, the radio dispatches a bubbling `changestyle`
   * `CustomEvent` at the owning `<map-layer>` carrying the resolved
   * `href` in `detail.src`. The layer's listener sets its `src`
   * attribute to that URL, which triggers `attributeChangedCallback
   * → #loadRemote` — matching MapML.js's `layer.js` `_onAdd`
   * handler that pipes `changestyle` into `this.src = e.detail.src`.
   */
  #applyStyle(): void {
    const owner = this.parentLayer;
    if (owner === null) {
      // No enclosing <map-layer>: style link is orphaned. Nothing to
      // participate in a layer-control radio group with, so skip.
      return;
    }

    // Resolve the href once so the `data-href` we hand to the
    // change-listener is absolute — a relative `href` in a remote
    // MapML doc must resolve against that doc's URL, not the host
    // page's. `#resolveAgainstBase` handles the shadow-hosting case.
    const href = this.href;
    if (href === '') {
      // Nothing to switch to; still produce a radio so the label
      // shows, but leave `data-href` empty (click will no-op).
    }

    const div = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'radio';
    const optionId = `mapml-style-option-${++nextLinkId}`;
    input.id = optionId;
    // Radio-group name is stable per owning layer so all this
    // layer's style links radio-group together. `nextControlId`
    // gives us a monotonic suffix; capture on the owner so
    // subsequent rebuilds reuse it.
    const ownerWithGroup = owner as MapLayer & { _styleGroupName?: string };
    if (!ownerWithGroup._styleGroupName) {
      ownerWithGroup._styleGroupName = `mapml-style-group-${++nextLinkId}`;
    }
    input.name = ownerWithGroup._styleGroupName;
    input.value = this.getAttribute('title') ?? '';
    input.setAttribute(
      'data-href',
      href === '' ? '' : this.#resolveAgainstBase(href)
    );
    const label = document.createElement('label');
    label.setAttribute('for', optionId);
    label.textContent = this.getAttribute('title') ?? '';

    // `rel="self style"` / `rel="style self"` marks the currently
    // loaded stylesheet — its radio starts checked so authors can
    // *see* which alternate is currently active.
    const rel = this.rel;
    if (rel === 'self style' || rel === 'style self') {
      input.checked = true;
    }

    input.addEventListener('click', (e) => {
      const target = e.currentTarget as HTMLInputElement;
      const src = target.getAttribute('data-href') ?? '';
      if (!src) return;
      e.stopPropagation();
      // Dispatch on the owning layer (captured at build time). The
      // layer's `changestyle` listener sets its `src` attribute,
      // which triggers a re-fetch via `attributeChangedCallback`.
      owner.dispatchEvent(
        new CustomEvent('changestyle', { detail: { src } })
      );
    });

    div.appendChild(input);
    div.appendChild(label);
    this.#styleOption = div;
    // Nudge the layer control to rebuild so a freshly-connected
    // style link becomes visible in the settings panel without
    // waiting for the next layer-level event.
    this.viewer?.notifyLayersChanged();
  }

  /**
   * MapML.js JS-API parity: return the radio-button `<div>` this
   * link contributes to its owning `<map-layer>`'s layer-control
   * fieldset for `rel="style"` / `rel="self style"` /
   * `rel="style self"` links. Returns `null` for every other rel.
   *
   * Called by {@link MapLayer.getLayerControlHTML} while building
   * the layer's `<details class="mapml-layer-item-style">` group.
   */
  getLayerControlOption(): HTMLDivElement | null {
    return this.#styleOption;
  }

  /**
   * Wire (or rewire) this link's `media` gate.
   *
   * Ports MapML.js's `<map-link>._registerMediaQuery` in
   * `src/map-link.js`. Idempotent per attribute value; the change
   * handler is bound lazily on the first call so
   * `removeEventListener` sees the same identity across
   * re-registrations.
   *
   * - When `mq` is a non-empty string, we await the viewer's
   *   `whenReady` (`viewer.matchMedia` needs a live extent for the
   *   `map-*-easting` / `map-*-northing` features), build a fresh
   *   `MediaQueryList`, run the change handler once to seed
   *   `disabled`, and subscribe to the `change` event.
   * - When `mq` is empty, we tear the matcher down and force
   *   `disabled = false`, mirroring MapML.js's "no / empty media
   *   attribute matches" branch.
   *
   * All downstream teardown / re-apply cascades through the
   * `disabled` attribute observer — we intentionally don't call
   * `#apply` / `#teardown` here directly, so this method has a
   * single side effect (`this.disabled = …`) and stays cheap on
   * repeated calls.
   */
  async #registerMediaQuery(mq: string): Promise<void> {
    if (this.#mqlChangeHandler === null) {
      this.#mqlChangeHandler = (): void => {
        if (this.#mql === null) return;
        this.disabled = !this.#mql.matches;
      };
    }
    // Drop any prior subscription first, in every branch — a media
    // attribute swap (or removal) is authoritative.
    this.#teardownMediaQuery();

    if (mq === '') {
      // Empty / removed media attribute: matches unconditionally.
      // Force `disabled = false`; the attribute observer will fire
      // `#apply` if we were previously disabled.
      this.disabled = false;
      return;
    }

    const viewer = this.viewer ?? this.#owningViewer;
    if (viewer === null) return;

    // Guard against a stale `whenReady` resolution clobbering a
    // fresher `media` value. Bumped for each registration; the
    // resolve callback bails if the token has moved.
    this.#mqlRegisterToken += 1;
    const token = this.#mqlRegisterToken;
    await viewer.whenReady();
    if (
      token !== this.#mqlRegisterToken ||
      !this.#connected ||
      this.media !== mq
    ) {
      return;
    }
    this.#mql = viewer.matchMedia(mq);
    // Initial evaluation seeds `disabled` before we subscribe, so
    // the attribute observer runs at most once per registration.
    this.#mqlChangeHandler();
    this.#mql.addEventListener('change', this.#mqlChangeHandler);
  }

  /**
   * Tear down the current `#mql` subscription, if any. Idempotent.
   * Retains `#mqlChangeHandler` across calls so a subsequent
   * registration reuses the same bound identity.
   */
  #teardownMediaQuery(): void {
    if (this.#mql !== null && this.#mqlChangeHandler !== null) {
      this.#mql.removeEventListener('change', this.#mqlChangeHandler);
    }
    this.#mql = null;
  }

  #teardown(): void {
    const viewer = this.viewer ?? this.#owningViewer;
    const map = viewer?.renderer.map;

    // Detach the moveend listener (image + features remote links)
    // regardless of whether a renderer layer was ever installed \u2014
    // query links don't have this listener but the field is safely
    // undefined.
    if (map && this.#moveendListener) {
      map.off('moveend', this.#moveendListener);
    }
    this.#moveendListener = undefined;

    // Features remote-mode: wipe any grafted shadow content so the
    // enclosing `<map-layer>`'s aggregated GeoJSON source drops the
    // grafted features on the next rebuild (triggered by each
    // grafted feature's `disconnectedCallback` firing). Bumping the
    // fetch token guards against a mid-flight fetch resurrecting
    // grafts after teardown.
    if (this.#featuresRemoteActive) {
      this.#featuresFetchToken++;
      if (this.shadowRoot && this.shadowRoot.children.length > 0) {
        this.shadowRoot.replaceChildren();
      }
      this.#featuresRemoteActive = false;
    }

    // Query links live in the viewer's query-click coordinator
    // rather than owning a map-level click listener directly.
    // Unregister so the coordinator uninstalls its own click
    // handler if we were the last participant.
    if (this.#registeredAsQueryLink) {
      viewer?.unregisterQueryLink(this);
      this.#registeredAsQueryLink = false;
    }

    // Stylesheet contributor: bump the fetch token so any in-flight
    // fetch discards its response, unregister from the layer's style
    // aggregator, and drop our references. `notifyStylesChanged` is
    // called by `unregisterStyle`, so the aggregator recompiles
    // without our rules on the next microtask.
    if (this.#stylesheetContributor !== null) {
      this.#stylesheetFetchToken++;
      this.#stylesheetOwner?.unregisterStyle(this.#stylesheetContributor);
      this.#stylesheetContributor = null;
      this.#stylesheetOwner = null;
    }

    // `rel="style"` alternate-style radio option: drop the DOM
    // reference so the next `#apply()` builds a fresh element and
    // the layer control rebuild picks it up. No unregister needed
    // — the option div is a child of the layer control fieldset,
    // which gets replaced on the next `notifyLayersChanged`.
    if (this.#styleOption !== null) {
      this.#styleOption = null;
      // Nudge the layer control to drop the stale option from any
      // currently-visible fieldset. If the link was mid-teardown
      // as part of a full re-parenting the viewer may be null;
      // that's fine — the next rebuild will pick up the change.
      viewer?.notifyLayersChanged();
    }

    const extent = this.parentExtent ?? this.#owningExtent;

    if (this.#handle !== undefined) {
      const handle = this.#handle;
      this.#handle = undefined;
      this.#registeredId = undefined;
      // Detach from the extent's group first so no stale reference
      // remains to a dead handle, then tear down the underlying
      // MapLibre state. Both are idempotent; safe if the extent has
      // already disposed of the group.
      extent?.group.removeLayer(handle);
      handle.remove();
      extent?.viewer?.notifyLayersChanged();
    }
    // Mirror of the `#apply()` revalidation — removing the last
    // visible template on an extent should flip it (and its owning
    // layer) back to disabled without waiting for the next `moveend`.
    extent?.validateDisabled();
  }

  /**
   * Inspect the `<map-input>`s named in `cornerMap` and return
   * whichever CS (`'pcrs'` or `'gcrs'`) those inputs declare via
   * `units`. `units="tilematrix"` is treated as PCRS to match MapML.js's
   * `TemplatedTileLayer._setUpTileTemplateVars`, which stores
   * tilematrix-labelled easting/northing inputs into the PCRS bucket.
   *
   * When corner inputs mix units — e.g. two `pcrs` and two `gcrs` in
   * the same tref — we fall back to `pcrs`. That case is an authoring
   * bug (WMS GetMap can only take one CS per request), but silently
   * picking one avoids a runtime crash; the resulting requests will
   * miss the map obviously enough that the author will notice.
   */
  #wmsTileUnits(
    cornerMap: Record<string, 'west' | 'south' | 'east' | 'north'>,
    extent: MapExtent
  ): 'pcrs' | 'gcrs' {
    const inputs = extent.getInputs();
    const inputByName = new Map(inputs.map((i) => [i.name, i]));
    for (const name of Object.keys(cornerMap)) {
      const input = inputByName.get(name);
      if (input?.units === 'gcrs') return 'gcrs';
    }
    return 'pcrs';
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
    // `layer.contentRoot` is the layer's shadow root when it's in
    // remote mode (`src` attribute present), else the layer element
    // itself — so `<map-link rel="license">` copied from a remote
    // MapML `<map-head>` surfaces here alongside inline licenses.
    for (const child of layer.contentRoot.children) {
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

/**
 * Snapshot the current viewport for `rel="image"` template resolution.
 * Both PCRS and GCRS bboxes describe the same rectangle so authors can
 * declare their `<map-input>` variables in either CS.
 *
 * `widthPx` / `heightPx` come from the map container's CSS pixel
 * dimensions \u2014 what a WMS server expects to render at
 * (deviceScale is a client-side rendering concern, not part of the
 * request). `zoom` is rounded to the nearest integer to match MapML
 * semantics (`<map-input type="zoom">` values are integers).
 */
function buildViewSnapshot(map: MapLibreMap): ViewSnapshot {
  const b = map.getBounds();
  const container = map.getContainer();
  const gcrs = {
    west: b.getWest(),
    south: b.getSouth(),
    east: b.getEast(),
    north: b.getNorth()
  };
  const [pWest, pSouth] = osmtileGcrsToPcrs(gcrs.west, gcrs.south);
  const [pEast, pNorth] = osmtileGcrsToPcrs(gcrs.east, gcrs.north);
  return {
    widthPx: container.clientWidth,
    heightPx: container.clientHeight,
    zoom: Math.round(map.getZoom()),
    gcrs,
    pcrs: {
      west: pWest,
      south: pSouth,
      east: pEast,
      north: pNorth
    }
  };
}

/**
 * Snapshot a click event for `rel="query"` template resolution. The
 * cursor position is expressed in every CRS a `<map-input>` might
 * declare so {@link evaluateQueryTemplate} can do a straight lookup
 * per token.
 *
 * OSMTILE only. Non-OSMTILE projections would need proj4 to
 * transform the GCRS click position into their PCRS \u2014 same block
 * as everywhere else in v1.
 */
function buildClickSnapshot(
  map: MapLibreMap,
  e: MapMouseEvent
): ClickSnapshot {
  const zoom = Math.round(map.getZoom());
  const lng = e.lngLat.lng;
  const lat = e.lngLat.lat;
  const [pcrsX, pcrsY] = osmtileGcrsToPcrs(lng, lat);
  const tcrs = osmtilePcrsToTcrs(pcrsX, pcrsY, zoom);
  const col = Math.floor(tcrs.horizontal / OSMTILE_TILE_SIZE);
  const row = Math.floor(tcrs.vertical / OSMTILE_TILE_SIZE);
  // `iPx` / `jPx` and the tile-local `i` / `j` are cursor pixel
  // positions and MUST be integer CSS pixels — WMS GetFeatureInfo
  // (and MapML.js parity, which uses `.toFixed()` on the tcrs
  // components) rejects fractional I/J with `ServiceException
  // InvalidPoint`. Mouse events already report integer client
  // coordinates so `e.point.x` / `e.point.y` are integer in
  // practice; keyboard-triggered synthetic events (Space / Enter
  // at the crosshair, via `map.project(getCenter())`) return
  // fractional values, so both paths need the same round here.
  // Matches MapML.js's `QueryHandler._query` which writes
  // `map.getSize().divideBy(2).x.toFixed()` and
  // `tcrsClickLoc.x.toFixed() - tileMatrixClickLoc.x * tileSize`.
  return {
    iPx: Math.round(e.point.x),
    jPx: Math.round(e.point.y),
    gcrs: { lng, lat },
    pcrs: { easting: pcrsX, northing: pcrsY },
    tcrs: { x: tcrs.horizontal, y: tcrs.vertical },
    tilematrix: { column: col, row: row },
    tile: {
      i: Math.round(tcrs.horizontal) - col * OSMTILE_TILE_SIZE,
      j: Math.round(tcrs.vertical) - row * OSMTILE_TILE_SIZE
    }
  };
}
