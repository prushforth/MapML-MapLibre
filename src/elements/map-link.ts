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
  evaluateImageTemplate,
  evaluateQueryTemplate,
  evaluateTileTemplate,
  trefTokens,
  type ClickSnapshot,
  type ViewSnapshot
} from '../core/template';
import { parseQueryResponse } from '../core/queryResponse';
import { contentRootOf, shadowCrossingClosest, shadowCrossingClosestByTag } from '../core/shadow';
import type { Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl';
import { MapExtent } from './map-extent';
import { MapLayer } from './map-layer';
import type { MapmlViewer } from './mapml-viewer';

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
  static readonly observedAttributes = ['rel', 'tref', 'type', 'tms', 'disabled'] as const;

  #registeredId: string | undefined;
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
    viewer.renderer.addRasterTileLayer({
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
    viewer.renderer.addImageLayer({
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

    this.#registeredId = id;
    extent.registerChildLayer(id);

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
      viewer.renderer.updateImageLayer(id, {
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

  #teardown(): void {
    const viewer = this.viewer ?? this.#owningViewer;
    const map = viewer?.renderer.map;

    // Detach the moveend listener (image links only) regardless of
    // whether a renderer layer was ever installed \u2014 query links
    // don't have this listener but the field is safely undefined.
    if (map && this.#moveendListener) {
      map.off('moveend', this.#moveendListener);
    }
    this.#moveendListener = undefined;

    // Query links live in the viewer's query-click coordinator
    // rather than owning a map-level click listener directly.
    // Unregister so the coordinator uninstalls its own click
    // handler if we were the last participant.
    if (this.#registeredAsQueryLink) {
      viewer?.unregisterQueryLink(this);
      this.#registeredAsQueryLink = false;
    }

    const extent = this.parentExtent ?? this.#owningExtent;

    if (this.#registeredId) {
      const id = this.#registeredId;
      this.#registeredId = undefined;
      viewer?.renderer.removeLayer(id);
      extent?.unregisterChildLayer(id);
    }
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
