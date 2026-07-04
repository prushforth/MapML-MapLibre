import maplibregl from 'maplibre-gl';
import maplibreCss from 'maplibre-gl/dist/maplibre-gl.css?inline';

import {
  formatPcrsExtent,
  gcrsCornersToPcrsBounds,
  osmtilePcrsToGcrs,
  projectionMaxZoom,
  type MapmlExtent
} from '../core/crs';
import {
  geojson2mapml as geojsonToMapmlLayer,
  type GeoJsonInput,
  type Geojson2MapmlOptions
} from '../core/geojson2mapml';
import { parseExtentMeta, parseZoomMeta, type ExtentMeta, type ZoomMeta } from '../core/mapMeta';
import { prettyPrintMapml } from '../core/prettyPrintMapml';
import { isMapmlProjection, isUnsupportedMapmlProjection, type MapmlProjection } from '../core/projection';
import { MapLibreRenderer } from '../renderer/MapLibreRenderer';
import type { RendererInitOptions } from '../renderer/MapRenderer';
import { LayerControl } from '../controls/LayerControl';
import { layerControlCss } from '../controls/layerControl.css';
import { ReloadButton } from '../controls/ReloadButton';
import { reloadButtonCss } from '../controls/reloadButton.css';
import { ContextMenu } from '../controls/ContextMenu';
import { contextMenuCss } from '../controls/contextMenu.css';
import { LayerContextMenu } from '../controls/LayerContextMenu';
import { ControlsTokenList, CONTROLSLIST_TOKENS } from '../core/controlsList';
import { MapmlAttributionControl } from '../controls/MapmlAttributionControl';
import { MapmlGeolocateControl } from '../controls/MapmlGeolocateControl';
import { MapmlScaleControl } from '../controls/MapmlScaleControl';
import { featurePopupCss } from '../renderer/featurePopup.css';
import { featureFocusCss } from '../renderer/FeatureFocusIndex';
import { type Locale, getViewerLocale } from '../i18n/locale';
import type { MapLayer } from './map-layer';
import type { MapExtent } from './map-extent';
import type { MapMeta } from './map-meta';
import type { MapCaption } from './map-caption';

/**
 * Attribution prefix inserted into every viewer's attribution popover.
 *
 * The base64 payload is the W3C Community-and-Business-Groups icon,
 * mirrored from `../MapML.js/src/mapml/control/AttributionButton.js` so
 * MapML-MapLibre pages carry the same badge as MapML.js. The Ukraine
 * flag + Leaflet link that upstream also injects are omitted here — the
 * former is a policy decision authors can add themselves via
 * `<map-link rel="license">`, and Leaflet is not our renderer.
 *
 * Injected as `customAttribution` on {@link MapmlAttributionControl}, our
 * subclass of MapLibre's `AttributionControl` which forces the prefix
 * left-most (MapLibre's stock control length-sorts) and preserves layer
 * insertion order for the rest.
 */
const MAPS4HTML_W3CCG_ICON =
  'data:image/x-icon;base64,AAABAAEAEBAAAAEAIABoBAAAFgAAACgAAAAQAAAAIAAAAAEAIAAAAAAAAAQAABMLAAATCwAAAAAAAAAAAAD///8A////AP///wD///8A6/X+N/3+/zL///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A+fz/APn8/wD7/f8A5vP9EZDI+JPL5vyA////B////wD///8A////AP///wD///8A////AP///wD///8A////ADif8wA4n/MAO6DzACSW8msAdO7/MZzz8////yD///8L////Dv///wD///8A////AP///wD///8A////AP///wAOi/EADovxAA6L8QAUjvE3HZDx1Vqw9bF7vvelX7L2wsPg+zbAvPIg9PT9QP///wD///8A////Bv///wD///8A8/n+APP5/gDz+f4A4PD9B2y49p1AoPPXDojw9bjf/EjN3PkAIBvTSDs52PTY1/dwj43pfnp45cHy8fxH////ANvu/QDc7v0A4PD9BFmv9aMAfO//AHnu/5LL+Zb///8A////AKek7T4AAMr/SUXb4gcCzv4AAMj/paPtkf///wBOrf8AT67/AC+c/A1EpPRaJJbySQB97+vA4ft/////AO3s+xgzMdfSAADL/zs32OxNSdzeJyXUv9PT9iz///8A7tuqAO7cqwDi4tAi8fr/AJrQ/QAZjvVCmtD6VtLO9Sg7ONnRAADL/wQAzv8AAMz/V1Te3e7t/Br///8A////ANu9agDSrUQAzJwclfrw14P//vA74eroPsHU9hiBduc6MS7XWyci1UIhHdQ+AADLoC0p1vn///8k////AP///wD///8A////AM+oOozBjwr/xpYb++GvRNil59E+wPjnY/nv/wC6tvIAl5LrAIF26QBhXeFy/Pz+EP///wD///8A7uC6L+DGf5jfxXy9yZ0k5r+JAP/537Vbb+DQDg3Bmuue69e4///+Q////yC3+d9z3vnxN////wD///8A////AMKQBIe8hgD/yJsd+NOvSbfOpTL4////IoThzwAAv5baAL2T/yjKqPopyaftP9Cxx/T9+hT37uMA2reLAPLm1gLDkQccwI0AZty+bE/ew3YZwY0IuPjnx23L9fI1B8Ga+QK/l/8oyqjXRNCz0uf59UH///8A5s6yAKROAADfwZsBw5IIAMGOAADjy4oA4smGAMaGAAalrVQjGcyxeAjBmbQ1za2NQdCyxiHFofR63snM////Ff///wDAhD0A27mQAMOSCADBjgAA4smGAOHIhADKhwAAjqhNAAfIqQAZxqMAEMSeAAC/l70AvZL2UNS4pf///wn///8A5MqqANy7kwDDkggAwY4AAOLJhgDhyIQAyYcAAJGpTwALyasAGcajAAfCmwACwZllAL6WoHzeyk7///8B////AOjStwDdvJUA8/8AAOH/AADgfwAA4BsAAOCBAADBgQAAwQEAANgDAADAAwAAwPMAAAAHAAACBgAAAA4AAP';

const MAPS4HTML_ATTRIBUTION_HTML =
  `<img src="${MAPS4HTML_W3CCG_ICON}" style="position: relative; top: 5px" alt="W3C Community and Business Groups logo"> ` +
  `<a href="https://www.w3.org/community/maps4html/" target="_blank" rel="noopener">Maps for HTML Community Group</a>`;

/**
 * `<mapml-viewer>` — top-level MapML map element.
 *
 * Wires the element shell to a {@link MapLibreRenderer} and, when the
 * `controls` attribute is set, installs the MapML.js-style control suite:
 *
 *   top-left:    Zoom (`maplibregl.NavigationControl`), Reload, Fullscreen
 *   top-right:   LayerControl
 *   bottom-left: Scale
 *   bottom-right: Attribution (compact) — geolocate stacks above it when
 *                 opted in via `controlslist="geolocation"`
 *
 * The attribution control is **sacred**: it's installed on connect
 * regardless of the `controls` attribute or `controlslist` tokens, and
 * always carries the Maps for HTML Community Group prefix. Every other
 * control can be hidden or opted into via the `controlslist` attribute
 * (subtractive tokens `noreload`, `nofullscreen`, `nozoom`, `nolayer`,
 * `noscale`; additive tokens `geolocation`, `search`), exposed as a live
 * {@link ControlsTokenList} on {@link MapmlViewer.controlsList}.
 *
 * `<map-layer>` children register themselves with this viewer so the
 * LayerControl can list them; changes are broadcast via the
 * `mapml:layerschanged` event.
 *
 * The viewer also maintains a bounded "history ring" of past views (one
 * entry per `moveend`, capped at {@link MapmlViewer.HISTORY_LIMIT}). The
 * ring drives the {@link ReloadButton}: it's enabled whenever the ring
 * has more than one entry, and clicking it calls {@link MapmlViewer.reload}
 * to rewind to the initial entry. Structural changes to the ring are
 * broadcast via `mapml:historychanged`.
 */
export class MapmlViewer extends HTMLElement {
  static readonly observedAttributes = [
    'lat',
    'lon',
    'zoom',
    'projection',
    'controls',
    'controlslist',
    'width',
    'height'
  ] as const;

  static readonly HISTORY_LIMIT = 64;

  #renderer = new MapLibreRenderer();
  #container: HTMLDivElement;
  #connected = false;
  #layers: MapLayer[] = [];
  #controls: ControlsBag = {};
  /**
   * The attribution control. Not part of {@link ControlsBag} because it's
   * installed once on {@link connectedCallback} and only removed on
   * disconnect — the `controls` attribute and `controlslist` tokens have
   * no effect on it. See {@link #installAttribution}.
   */
  #attribution: MapmlAttributionControl | null = null;
  /**
   * The map-level context menu. Sacred (same lifecycle as attribution):
   * installed once on {@link connectedCallback}, torn down on disconnect.
   * It must survive `controls=false` because it hosts the very item
   * ("Toggle Controls") and keyboard shortcut (`T`) that flip the
   * attribute back on — mirroring MapML.js's approach, where the map's
   * context menu lives on the map itself (`contextMenu: true` at
   * construction) rather than on the toggleable control bag.
   */
  #contextMenu: ContextMenu | null = null;
  /**
   * Tokenised `controlslist` attribute. Created in {@link connectedCallback}
   * (needs `this` to be in the DOM before we can reflect back to the
   * attribute without hitting an infinite loop via `attributeChangedCallback`).
   */
  #controlsList: ControlsTokenList | null = null;
  /**
   * Set to `true` after warning once about the `search` token, which is
   * accepted but has no UI yet. Reset by {@link #uninstallControls} so a
   * fresh install can warn again if the token is later re-added.
   */
  #searchWarned = false;

  #history: HistoryEntry[] = [];
  #historyIndex = -1;
  /**
   * Counter of upcoming `moveend` events to skip when recording history.
   * Set by {@link MapmlViewer.reload}/{@link MapmlViewer.back}/{@link MapmlViewer.forward}
   * so the resulting moveend doesn't push a duplicate history entry.
   */
  #traversalCall = 0;

  /** Microtask coalescing flag for {@link notifyLayersChanged}. */
  #layersChangedScheduled = false;

  /**
   * Watches this element's subtree for `<map-caption>` additions,
   * removals, and text edits, and mirrors the first caption's
   * `textContent` onto our `aria-label`. Installed once in
   * {@link connectedCallback}, torn down in {@link disconnectedCallback}.
   * See {@link #syncCaptionAriaLabel}.
   */
  #captionObserver: MutationObserver | null = null;
  /**
   * The `<map-caption>` element whose `textContent` we're currently
   * mirroring into `aria-label`. `null` when we don't own the
   * attribute (either no caption exists, or the author set aria-label
   * themselves).
   *
   * We track the element identity — not just the text — because
   * MapML.js's behaviour is to abandon aria-label when the originally
   * adopted caption is removed, even if a sibling caption remains.
   */
  #trackedCaption: MapCaption | null = null;
  /**
   * The last `aria-label` value we wrote. Used to detect author
   * overrides: if `getAttribute('aria-label')` differs from this,
   * the author has taken over and we release management.
   */
  #lastWrittenAriaLabel: string | null = null;
  /**
   * Snapshot of the viewer's `outerHTML` at the moment
   * {@link connectedCallback} first runs. Consumed by
   * {@link MapmlViewer.viewSource}, which opens a new tab containing
   * this text (pretty-printed for readability).
   *
   * Captured once (`null` beforehand) so subsequent runtime mutations
   * of the light DOM — pastes, `<map-layer>` additions, drag-and-drop —
   * don't drift the "source" view away from the author's original
   * markup. Matches MapML.js's `this._source = this.outerHTML`
   * assignment in `src/mapml-viewer.js#connectedCallback`.
   */
  #source: string | null = null;

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `${maplibreCss}
:host { display: block; position: relative; width: 100%; height: 100%; }
.container { position: absolute; inset: 0; }
${layerControlCss}
${reloadButtonCss}
${contextMenuCss}
${featurePopupCss}
${featureFocusCss}`;
    root.appendChild(style);

    this.#container = document.createElement('div');
    this.#container.className = 'container';
    root.appendChild(this.#container);
  }

  connectedCallback(): void {
    if (this.#connected) return;
    this.#connected = true;

    // Snapshot the author's markup once, before we mount any controls
    // or observers that could mutate light-DOM. `viewSource()` serves
    // this back verbatim (pretty-printed) so the "View Source"
    // context-menu item always shows the original, not the post-run
    // DOM. Matches MapML.js.
    this.#source = this.outerHTML;

    // Initialise the token list before we install controls, since the
    // install logic reads `contains('geolocation')` etc. Reflect the
    // attribute's initial value in without triggering a re-entrant call.
    this.#controlsList = new ControlsTokenList(
      this.getAttribute('controlslist'),
      this,
      'controlslist',
      CONTROLSLIST_TOKENS
    );

    const projAttr = this.getAttribute('projection');
    if (projAttr !== null) this.#warnIfBadProjection(projAttr);
    const projection: MapmlProjection =
      projAttr !== null && isMapmlProjection(projAttr) ? projAttr : 'OSMTILE';

    const initOptions: RendererInitOptions = {
      container: this.#container,
      projection,
      center: [
        Number(this.getAttribute('lon') ?? 0),
        Number(this.getAttribute('lat') ?? 0)
      ],
      zoom: Number(this.getAttribute('zoom') ?? 0),
      // Pipe our MapML locale into MapLibre's own i18n so stock
      // controls (zoom / fullscreen / attribution toggle / geolocate)
      // pick up the same language as our custom controls and menus.
      // Set once at map construction — same lifetime constraint as
      // MapML.js, where `_setLocale` runs once per install.
      locale: mapmlLocaleToMapLibre(this.locale),
      // Also hand the full MapML {@link Locale} bundle over for the
      // renderer-owned surfaces MapLibre doesn't localise for us
      // (feature-popup "Zoom to here" link + `dfFeatureCaption`
      // fallback heading).
      mapmlLocale: this.locale
    };
    // Honour viewer-level <map-meta name="zoom" content="min=…,max=…">
    // as the renderer's zoom bounds. Layer-level meta is handled
    // separately once the layer extent infrastructure lands.
    const zoomMeta = this.#findViewerZoomMeta();
    if (zoomMeta !== null) {
      initOptions.minZoom = zoomMeta.min;
      initOptions.maxZoom = zoomMeta.max;
    }

    this.#renderer.init(initOptions);

    // Reflect any pre-existing width/height attributes onto the host.
    this.#applySizeAttribute('width');
    this.#applySizeAttribute('height');

    void this.#initialView();

    // Attribution is *sacred* — installed once on connect regardless of the
    // `controls` attribute, and only torn down on disconnect. Authors who
    // forget `<map-link rel="license">` still get haunted by the Maps for
    // HTML Community Group attribution.
    void this.#installAttribution();

    // The map-level context menu is also *sacred*: it hosts the
    // "Toggle Controls" item and the `T` keyboard shortcut that flip
    // the `controls` attribute, so tearing it down when controls are
    // off would strand the user with no way to bring them back.
    this.#installContextMenu();

    // Mirror the first <map-caption>'s text into aria-label. Also
    // sacred: if the author bothered to write a caption, we honour
    // it even when controls are off.
    this.#installCaptionObserver();

    if (this.hasAttribute('controls')) {
      void this.#installControls();
    }
  }

  disconnectedCallback(): void {
    this.#uninstallControls();
    this.#contextMenu?.destroy();
    this.#contextMenu = null;
    this.#captionObserver?.disconnect();
    this.#captionObserver = null;
    this.#trackedCaption = null;
    this.#lastWrittenAriaLabel = null;
    this.#renderer.destroy();
    this.#history = [];
    this.#historyIndex = -1;
    this.#traversalCall = 0;
    this.#connected = false;
  }

  attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
    if (!this.#connected) return;
    if (name === 'controls') {
      if (newValue !== null) {
        void this.#installControls();
      } else {
        this.#uninstallControls();
      }
    } else if (name === 'controlslist') {
      // Guard against re-entrance: our own setter reflects back here.
      if (this.#controlsList && !this.#controlsList.valueSet) {
        this.#controlsList.value = newValue;
      }
      // Re-install controls so the new token set takes effect. Cheap:
      // MapLibre's addControl/removeControl are idempotent per instance,
      // and #installControls guards on `!this.#controls.<key>`.
      if (this.hasAttribute('controls')) {
        this.#uninstallControls();
        void this.#installControls();
      }
    } else if (name === 'projection') {
      if (newValue !== null) this.#warnIfBadProjection(newValue);
      // Live projection switching is not supported in v1; the warning is
      // the only behaviour.
    } else if (name === 'width' || name === 'height') {
      this.#applySizeAttribute(name);
    }
  }

  get renderer(): MapLibreRenderer {
    return this.#renderer;
  }

  /**
   * Boolean reflection of the `controls` attribute. Assigning a truthy
   * value adds the attribute (which triggers `#installControls` via
   * {@link attributeChangedCallback}); assigning a falsy value removes
   * it (triggering `#uninstallControls`). Mirrors MapML.js's
   * `get controls() / set controls(value)` in `src/mapml-viewer.js`.
   *
   * This is the property surface the context menu's "Toggle Controls"
   * item and the `T` keyboard shortcut flip — all UI state changes
   * flow through the attribute observer, so there is exactly one code
   * path controlling install/uninstall.
   */
  get controls(): boolean {
    return this.hasAttribute('controls');
  }
  set controls(value: boolean) {
    if (value) {
      this.setAttribute('controls', '');
    } else {
      this.removeAttribute('controls');
    }
  }

  /**
   * Tokenised representation of the `controlslist` attribute. Read/write:
   * assigning a string is equivalent to `setAttribute('controlslist', v)`;
   * use the DOMTokenList methods (`add`, `remove`, `toggle`, `replace`,
   * `contains`, `supports`) for finer-grained mutation.
   *
   * Returns `null` before `connectedCallback` has run.
   */
  get controlsList(): ControlsTokenList | null {
    return this.#controlsList;
  }
  set controlsList(value: string) {
    if (this.#controlsList) {
      this.#controlsList.value = value;
    } else {
      // Pre-connect: fall back to attribute reflection; the token list
      // will be built off this value in connectedCallback.
      this.setAttribute('controlslist', value);
    }
  }

  /** Resolves once the underlying MapLibre map has finished loading. */
  whenReady(): Promise<void> {
    return this.#renderer.whenReady();
  }

  /**
   * Active locale for UI strings (context menu, control labels).
   *
   * Resolution mirrors MapML.js's `_setLocale`
   * (`src/mapml-viewer.js`): match the viewer against the CSS
   * `:lang()` selector for every bundled tag (`en`/`fr`/`ja`/`sv`/
   * `uk`), which automatically respects the `lang` attribute inherited
   * from `<html lang="…">` all the way down. Anything that doesn't
   * match a bundled tag (including `lang="browser-language"`) falls
   * through to `M.options.locale` — the browser-picked default or an
   * `<map-options>`-injected bundle.
   *
   * The getter re-reads on every access, so authors can swap
   * `M.options.locale` at runtime — though controls already mounted
   * won't relabel (matches MapML.js, which reads locale once per
   * install).
   */
  get locale(): Locale {
    return getViewerLocale(this);
  }

  /** Reflected projection — value is one of {@link MapmlProjection}. */
  get projection(): MapmlProjection {
    const a = this.getAttribute('projection');
    return a !== null && isMapmlProjection(a) ? a : 'OSMTILE';
  }
  set projection(value: string) {
    this.setAttribute('projection', value);
  }

  /**
   * Numeric width attribute, in CSS pixels. Returns the host's current
   * client width when no `width` attribute is set, matching the MapML.js
   * semantics.
   */
  get width(): number {
    const a = this.getAttribute('width');
    return a !== null ? Number(a) : this.clientWidth;
  }
  set width(value: number) {
    this.setAttribute('width', String(value));
  }

  /** Numeric height attribute, in CSS pixels. */
  get height(): number {
    const a = this.getAttribute('height');
    return a !== null ? Number(a) : this.clientHeight;
  }
  set height(value: number) {
    this.setAttribute('height', String(value));
  }

  /** Pan + zoom to the given geographic location and zoom level. */
  zoomTo(lat: number, lon: number, zoom: number): void {
    const map = this.#renderer.map;
    if (!map) return;
    map.jumpTo({ center: [lon, lat], zoom });
  }

  /**
   * Open a new window / tab containing the viewer's captured markup
   * for the "View Source" affordance.
   *
   * The source is the snapshot taken by {@link connectedCallback} — so
   * pastes and other runtime mutations don't drift what the user
   * sees away from the original document.
   *
   * MapML.js's `viewSource()` blobs `outerHTML` verbatim (a single
   * long line). MapML-MapLibre pretty-prints it via
   * {@link prettyPrintMapml} so the tab shows a readable, indented
   * tree — the user still sees the same MapML, just formatted.
   *
   * Uses a `blob:` URL + `window.open` so the new tab has an isolated
   * origin (nothing on the source page can script into it). Called
   * from the map-level context menu's "View Source" item and its
   * `V` shortcut.
   */
  viewSource(): void {
    const raw = this.#source ?? this.outerHTML;
    let body: string;
    try {
      // Re-parse the snapshot in a detached document so we don't have
      // to walk the live viewer (which has been mutated by observers /
      // upgrades). Falls back to raw text on any parser hiccup.
      const doc = new DOMParser().parseFromString(raw, 'text/html');
      const root = doc.querySelector('mapml-viewer');
      body = root !== null ? prettyPrintMapml(root) : raw;
    } catch {
      body = raw;
    }
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
    // Delay revocation so the new tab has time to load the blob URL.
    // Same trade-off MapML.js makes (it revokes immediately, which
    // works in current browsers because the blob is copied on `open`,
    // but delaying is safer).
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  /**
   * Build a `<map-layer>` from GeoJSON and append it to this viewer.
   *
   * Mirrors MapML.js's `mapEl.geojson2mapml` (`src/mapml-viewer.js`).
   * Delegates the actual construction to the renderer-agnostic
   * {@link geojsonToMapmlLayer} helper; the wrapper only supplies the
   * viewer's projection as the default (when the caller didn't
   * override it via `options.projection`) and appends the result.
   *
   * @returns The appended `<map-layer>` element, so callers can chain
   *   further mutations (e.g. tweak the label, register listeners).
   */
  geojson2mapml(
    json: GeoJsonInput | string,
    options: Geojson2MapmlOptions = {}
  ): HTMLElement {
    const opts: Geojson2MapmlOptions = { ...options };
    if (opts.projection === undefined) opts.projection = this.projection;
    const layer = geojsonToMapmlLayer(json, opts, this.locale);
    this.appendChild(layer);
    return layer;
  }

  #applySizeAttribute(name: 'width' | 'height'): void {
    const value = this.getAttribute(name);
    if (value === null || value === '') {
      this.style.removeProperty(name);
    } else {
      this.style[name] = `${Number(value)}px`;
    }
    // Tell MapLibre the container changed size so the canvas resizes.
    this.#renderer.map?.resize();
  }

  /**
   * Emit a console warning for `projection` values that the renderer cannot
   * use. Distinguishes the two failure modes:
   *   - **Unsupported**: a name that is defined by MapML but unavailable on
   *     MapLibre (`WGS84`, `CBMTILE`, `APSTILE`).
   *   - **Undefined**: any other unknown string.
   * In both cases the viewer falls back to `OSMTILE`.
   */
  #warnIfBadProjection(value: string): void {
    if (isMapmlProjection(value)) return;
    if (isUnsupportedMapmlProjection(value)) {
      console.warn(
        `MapML projection "${value}" is not supported by the MapLibre renderer; ` +
          `falling back to OSMTILE. Provide a <map-link rel="alternate" ` +
          `projection="OSMTILE" href="…"> for a Mercator equivalent.`
      );
    } else {
      console.warn(`Undefined projection: ${value}`);
    }
  }

  /** Registered `<map-layer>` children, in document order. */
  get layers(): readonly MapLayer[] {
    return this.#layers;
  }

  /**
   * The multi-CRS extent envelope for the *currently visible* map
   * view, in the shape MapML.js exposes on `<mapml-viewer>.extent`.
   * See {@link MapmlExtent} in `src/core/crs.ts` for the field layout.
   *
   *   - `topLeft` / `bottomRight` are derived from MapLibre's
   *     `map.getBounds()` (GCRS lon/lat corners), projected to PCRS,
   *     then handed to {@link formatPcrsExtent} to fill in the
   *     per-zoom `tcrs` / `tilematrix` arrays.
   *   - `zoom.minZoom` / `zoom.maxZoom` prefer the map's declared
   *     range (from viewer-level `<map-meta name="zoom">` or the map
   *     option) when it isn't at the projection default; otherwise
   *     they aggregate across every registered `<map-layer>.extent.zoom`
   *     \u2014 same fallback MapML.js uses when `map.getMaxZoom()` is
   *     unset.
   *
   * Returns `null` until the underlying MapLibre map is instantiated.
   */
  get extent(): MapmlExtent | null {
    const map = this.#renderer.map;
    if (!map) return null;
    const projection = this.projection;

    // MapLibre's `map.getBounds()` can wrap horizontally when zoomed
    // out (returning e.g. west < -180\u00b0 or east > 180\u00b0 to describe
    // multiple visible world copies). MapML.js's Leaflet map never
    // wraps, so its `viewer.extent` bbox always sits within the
    // primary world. Clamp to [-180, 180] for portability so
    // `topLeft.pcrs`/`.gcrs` stay inside the projection's valid range
    // and cross-implementation code reads the same values.
    const b = map.getBounds();
    const west = Math.max(-180, Math.min(180, b.getWest()));
    const east = Math.max(-180, Math.min(180, b.getEast()));
    const south = Math.max(-90, Math.min(90, b.getSouth()));
    const north = Math.max(-90, Math.min(90, b.getNorth()));
    const pcrs = gcrsCornersToPcrsBounds([west, south], [east, north]);

    // MapML.js prefers `map.getMinZoom()` / `getMaxZoom()` when the
    // author set them (via `<map-meta name="zoom">` \u2014 which we
    // forward into RendererInitOptions at init time); it falls back to
    // aggregating layer zoom ranges only when the map itself hasn't
    // been pinned. We approximate that by checking whether the viewer
    // has a `<map-meta name="zoom">` of its own; if so, the renderer's
    // min/max is authoritative. If not, we aggregate.
    let minZoom: number;
    let maxZoom: number;
    if (this.#findViewerZoomMeta() !== null) {
      minZoom = map.getMinZoom();
      maxZoom = map.getMaxZoom();
    } else {
      let acc: { minZoom: number; maxZoom: number } | null = null;
      for (const layer of this.#layers) {
        const z = layer.extent?.zoom;
        if (z === undefined || z === null) continue;
        acc =
          acc === null
            ? { minZoom: z.minZoom, maxZoom: z.maxZoom }
            : {
                minZoom: Math.min(acc.minZoom, z.minZoom),
                maxZoom: Math.max(acc.maxZoom, z.maxZoom)
              };
      }
      if (acc !== null) {
        minZoom = acc.minZoom;
        maxZoom = acc.maxZoom;
      } else {
        minZoom = 0;
        maxZoom = projectionMaxZoom(projection);
      }
    }

    return formatPcrsExtent(pcrs, projection, { minZoom, maxZoom });
  }

  registerLayer(layer: MapLayer): void {
    if (this.#layers.includes(layer)) return;
    this.#layers.push(layer);
    // Keep document order.
    this.#layers.sort((a, b) => {
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    this.notifyLayersChanged();
  }

  unregisterLayer(layer: MapLayer): void {
    const i = this.#layers.indexOf(layer);
    if (i >= 0) {
      this.#layers.splice(i, 1);
      this.notifyLayersChanged();
    }
  }

  /**
   * Schedule a `mapml:layerschanged` dispatch on the next microtask.
   * Multiple calls in the same synchronous block (e.g. during HTML-parser
   * insertion of a `<map-layer>` subtree, where the parent's connect fires
   * before the children have finished upgrading) coalesce into a single
   * event so consumers always observe the fully-settled DOM.
   */
  notifyLayersChanged(): void {
    if (this.#layersChangedScheduled) return;
    this.#layersChangedScheduled = true;
    queueMicrotask(() => {
      this.#layersChangedScheduled = false;
      this.dispatchEvent(new CustomEvent('mapml:layerschanged'));
    });
  }

  /**
   * Commit a `<map-layer>` reorder produced by drag-to-reorder in the
   * layer control. `newOrder` is the intended final DOM order (top of
   * the visible stack last, matching MapML.js's z-index convention).
   *
   * Behaviour, ported from MapML.js's mouse/touch drop handler in
   * `createLayerControlForLayer.js`:
   *   1. Each `<map-layer>` in the new order is re-appended to the
   *      viewer, tagged with `data-moving` first so its connect/
   *      disconnect callbacks (and its extents' and links') no-op —
   *      the renderer layers survive the DOM move intact.
   *   2. The viewer's cached `#layers` array is resorted by document
   *      position.
   *   3. Renderer layers owned by each `<map-layer>` are moved to the
   *      top of the MapLibre stack in the new DOM order. Because
   *      `moveLayer(id)` (no `beforeId`) inserts at the top, iterating
   *      DOM-bottom-to-top leaves the last-moved on top.
   *   4. `mapml:layerschanged` is dispatched so the layer control
   *      (and anyone else observing) rebuilds against the new order.
   */
  applyLayerReorder(newOrder: readonly MapLayer[]): void {
    if (newOrder.length === 0) return;
    // Move each layer to end-of-viewer in the intended order. Because
    // `appendChild` on an already-parented node moves rather than
    // duplicates, the final result is that light-DOM order matches
    // `newOrder`.
    for (const layer of newOrder) {
      layer.setAttribute('data-moving', '');
      this.appendChild(layer);
      layer.removeAttribute('data-moving');
    }
    // The cached `#layers` array wasn't touched by register/unregister
    // during the move; resort it from the fresh DOM order.
    this.#resortLayers();
    // Restack renderer layers to match DOM order (bottom → top).
    for (const layer of newOrder) {
      for (const id of layer.renderedLayerIds()) {
        this.#renderer.moveLayer(id);
      }
    }
    this.notifyLayersChanged();
  }

  /**
   * Commit a `<map-extent>` reorder within `owningLayer`. Same
   * mechanics as {@link applyLayerReorder} but scoped to the extents
   * of a single parent `<map-layer>`. Ports the drop handler from
   * MapML.js's `createLayerControlForExtent.js`.
   */
  applyExtentReorder(owningLayer: MapLayer, newOrder: readonly MapExtent[]): void {
    if (newOrder.length === 0) return;
    for (const extent of newOrder) {
      extent.setAttribute('data-moving', '');
      owningLayer.appendChild(extent);
      extent.removeAttribute('data-moving');
    }
    // Restack renderer layers so extents' children move as a group
    // relative to sibling extents of the same layer. We restack every
    // layer to keep the invariant simple.
    for (const layer of this.#layers) {
      for (const id of layer.renderedLayerIds()) {
        this.#renderer.moveLayer(id);
      }
    }
    this.notifyLayersChanged();
  }

  /** Resort `#layers` by document position, without mutating membership. */
  #resortLayers(): void {
    this.#layers.sort((a, b) => {
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
  }

  /** Number of entries currently in the history ring. */
  get historyLength(): number {
    return this.#history.length;
  }

  /** Zero-based index of the active history entry, or -1 if empty. */
  get historyIndex(): number {
    return this.#historyIndex;
  }

  /**
   * Rewind to the initial (oldest) history entry and reset the ring to
   * contain only that entry.
   */
  reload(): void {
    const map = this.#renderer.map;
    if (!map || this.#history.length === 0) return;
    const initial = this.#history[0]!;
    this.#history = [initial];
    this.#historyIndex = 0;
    this.#traversalCall = 1;
    this.#dispatchHistoryChanged();
    map.jumpTo({ center: initial.center, zoom: initial.zoom });
    map.getCanvas().focus();
  }

  /** Move one step back through the history ring, if possible. */
  back(): void {
    if (this.#historyIndex <= 0) return;
    const map = this.#renderer.map;
    if (!map) return;
    this.#historyIndex--;
    const prev = this.#history[this.#historyIndex]!;
    this.#traversalCall = 1;
    this.#dispatchHistoryChanged();
    map.jumpTo({ center: prev.center, zoom: prev.zoom });
  }

  /** Move one step forward through the history ring, if possible. */
  forward(): void {
    if (this.#historyIndex + 1 >= this.#history.length) return;
    const map = this.#renderer.map;
    if (!map) return;
    this.#historyIndex++;
    const next = this.#history[this.#historyIndex]!;
    this.#traversalCall = 1;
    this.#dispatchHistoryChanged();
    map.jumpTo({ center: next.center, zoom: next.zoom });
  }

  /**
   * After MapLibre's first `load` fires, apply any author-supplied
   * `<map-meta name="extent">` as the initial view (when no explicit
   * `lat`/`lon`/`zoom` attributes are set), then prime the history ring
   * with that view as the first entry.
   */
  async #initialView(): Promise<void> {
    await this.#renderer.whenReady();
    if (!this.#connected) return;
    const map = this.#renderer.map;
    if (!map) return;

    const hasExplicitView =
      this.hasAttribute('lat') ||
      this.hasAttribute('lon') ||
      this.hasAttribute('zoom');
    if (!hasExplicitView) {
      const extentMeta = this.#findViewerExtentMeta();
      if (extentMeta !== null) {
        const [minLon, minLat] = osmtilePcrsToGcrs(
          extentMeta.bounds.min[0],
          extentMeta.bounds.min[1]
        );
        const [maxLon, maxLat] = osmtilePcrsToGcrs(
          extentMeta.bounds.max[0],
          extentMeta.bounds.max[1]
        );
        map.fitBounds([[minLon, minLat], [maxLon, maxLat]], {
          animate: false,
          padding: 0
        });
        if (extentMeta.zoom !== undefined) map.setZoom(extentMeta.zoom);
      }
    }

    this.#history = [this.#captureCurrentView()];
    this.#historyIndex = 0;
    map.on('moveend', this.#onMoveEnd);
    // Re-tally per-view disabled state whenever the map view changes.
    // Extents flip disabled/enabled as their bounds move in/out of the
    // viewport (and as the current zoom leaves each link's zoom
    // range). Matches MapML.js's `_validateDisabled` firing on
    // `moveend` inside `TemplatedTileLayer._handleMoveEnd`.
    map.on('moveend', this.#revalidateDisabled);
    // Run once now so the initial view already reflects any
    // out-of-view layers as disabled.
    this.#revalidateDisabled();
    this.#dispatchHistoryChanged();
  }

  /**
   * Look up a direct-child `<map-meta name="extent">` of this viewer
   * (ignoring nested `<map-meta>` inside `<map-layer>`) and parse its
   * content. Returns `null` when absent or malformed. Reprojection
   * uses the viewer's own `projection`, so PCRS / TCRS / TILEMATRIX
   * / GCRS extents are all accepted uniformly.
   */
  #findViewerExtentMeta(): ExtentMeta | null {
    const direct = this.querySelector(
      ':scope > map-meta[name="extent"]'
    ) as MapMeta | null;
    if (direct === null) return null;
    return parseExtentMeta(direct.content, this.projection);
  }

  /**
   * Look up a direct-child `<map-meta name="zoom" content="min=…,max=…">`
   * and parse its content. Returns `null` when absent or malformed.
   */
  #findViewerZoomMeta(): ZoomMeta | null {
    const direct = this.querySelector(
      ':scope > map-meta[name="zoom"]'
    ) as MapMeta | null;
    if (direct === null) return null;
    return parseZoomMeta(direct.content);
  }

  #captureCurrentView(): HistoryEntry {
    const map = this.#renderer.map!;
    const c = map.getCenter();
    const projAttr = this.getAttribute('projection') ?? 'OSMTILE';
    const projection: MapmlProjection = isMapmlProjection(projAttr) ? projAttr : 'OSMTILE';
    return { center: [c.lng, c.lat], zoom: map.getZoom(), projection };
  }

  #onMoveEnd = (): void => {
    if (this.#traversalCall > 0) {
      this.#traversalCall--;
      return;
    }
    const entry = this.#captureCurrentView();
    // Don't push a duplicate entry — e.g. when MapLibre clamps a
    // zoom-out request that's already at min zoom, moveend still fires
    // but no actual movement happened.
    const current = this.#history[this.#historyIndex];
    if (
      current &&
      current.zoom === entry.zoom &&
      current.center[0] === entry.center[0] &&
      current.center[1] === entry.center[1]
    ) {
      return;
    }
    // Truncate any forward branch and append.
    this.#history.length = this.#historyIndex + 1;
    this.#history.push(entry);
    this.#historyIndex++;
    if (this.#history.length > MapmlViewer.HISTORY_LIMIT) {
      const overflow = this.#history.length - MapmlViewer.HISTORY_LIMIT;
      this.#history.splice(0, overflow);
      this.#historyIndex -= overflow;
    }
    this.#dispatchHistoryChanged();
  };

  /**
   * Re-run every `<map-extent>`'s disabled check, then let each
   * `<map-layer>` re-tally. Fired on `moveend` (bounds may now
   * overlap / not overlap each extent's declared bounds; current zoom
   * may have entered / left a link's zoom range). Also called once
   * from {@link connectedCallback}'s post-load hook so the initial
   * view already flags any out-of-view extents.
   *
   * The extent's own `<map-input>` and `<map-meta>` don't change per
   * moveend, so `<map-extent>.extent` is stable across this call \u2014
   * only the *intersection* with `<mapml-viewer>.extent` changes. The
   * layer's tally is a pure function of its extents' disabled state,
   * so the layer control only rebuilds if at least one extent flipped
   * (via `notifyLayersChanged`'s coalescer).
   */
  #revalidateDisabled = (): void => {
    for (const layer of this.#layers) {
      for (const child of layer.children) {
        if (child.tagName.toLowerCase() !== 'map-extent') continue;
        const ext = child as HTMLElement & { validateDisabled?: () => boolean };
        ext.validateDisabled?.();
      }
      layer.validateDisabled();
    }
  };

  #dispatchHistoryChanged(): void {
    this.dispatchEvent(
      new CustomEvent('mapml:historychanged', {
        detail: { length: this.#history.length, index: this.#historyIndex }
      })
    );
  }

  /**
   * Installs the attribution control. Called once from {@link connectedCallback};
   * lives outside {@link #installControls} so the `controls` attribute and
   * `controlslist` tokens can never hide it. Authors who forget
   * `<map-link rel="license">` still get haunted by the Maps for HTML
   * Community Group attribution in the compact popover.
   *
   * The `customAttribution` value is the Maps4HTML Community Group icon
   * (base64-inlined W3C-CG icon, mirrored from MapML.js's `AttributionButton.js`)
   * plus a link. MapLibre appends this to whatever the tile sources supply.
   */
  async #installAttribution(): Promise<void> {
    await this.#renderer.whenReady();
    if (!this.#connected || this.#attribution) return;

    this.#attribution = new MapmlAttributionControl({
      compact: true,
      customAttribution: MAPS4HTML_ATTRIBUTION_HTML
    });
    this.#renderer.addControl(this.#attribution, 'bottom-right');

    const map = this.#renderer.map;
    if (!map) return;

    const attrib = map
      .getContainer()
      .querySelector<HTMLDetailsElement>('.maplibregl-ctrl-attrib');
    if (attrib) {
      // Match MapML.js's ARIA shape so screen readers announce the
      // attribution as a labelled group.
      attrib.setAttribute('role', 'group');
      attrib.setAttribute('aria-label', 'Map data attribution');
    }
    // MapLibre opens the compact <details> on initial render; close it
    // once after the map settles. Subsequent attribution updates leave
    // the open state alone because the compact classes are already set.
    map.once('idle', () => {
      const a = map
        .getContainer()
        .querySelector<HTMLDetailsElement>('.maplibregl-ctrl-attrib');
      if (a) {
        a.removeAttribute('open');
        a.classList.remove('maplibregl-compact-show');
      }
    });
  }

  async #installControls(): Promise<void> {
    await this.#renderer.whenReady();
    if (!this.#connected || !this.hasAttribute('controls')) return;

    // Order matters: MapLibre stacks each position vertically in install order.
    // `controlslist` tokens gate each install decision. Subtractive tokens
    // (`nozoom`, `noreload`, `nofullscreen`, `nolayer`, `noscale`) skip a
    // default-on control; additive tokens (`geolocation`, `search`) opt
    // *in* to a default-off control. See CONTROLSLIST_TOKENS.
    const list = this.#controlsList;
    const has = (token: string): boolean => !!list && list.contains(token);

    // top-left: zoom, reload, fullscreen
    if (!this.#controls.nav && !has('nozoom')) {
      this.#controls.nav = new maplibregl.NavigationControl({ showCompass: false });
      this.#renderer.addControl(this.#controls.nav, 'top-left');
    }
    if (!this.#controls.reload && !has('noreload')) {
      this.#controls.reload = new ReloadButton(this);
      this.#renderer.addControl(this.#controls.reload, 'top-left');
    }
    if (!this.#controls.fullscreen && !has('nofullscreen')) {
      // Fullscreen the viewer host (not just the map container) so the
      // shadow-DOM context menu, which is a sibling of the map container,
      // remains rendered in fullscreen mode.
      this.#controls.fullscreen = new maplibregl.FullscreenControl({ container: this });
      this.#renderer.addControl(this.#controls.fullscreen, 'top-left');
    }

    // top-right: layer control (and its right-click menu piggybacks on the
    // same `nolayer` gate — no menu if there's no control to target)
    if (!this.#controls.layerControl && !has('nolayer')) {
      this.#controls.layerControl = new LayerControl(this);
      this.#renderer.addControl(this.#controls.layerControl, 'top-right');
    }
    if (!this.#controls.layerContextMenu && !has('nolayer')) {
      // Owns the .mapml-layer-menu / .mapml-extent-menu right-click menus
      // that target the LayerControl's fieldsets. Independent of the main
      // map-canvas ContextMenu, but mounted in the same shadow root so its
      // positioning is unconstrained by MapLibre's control wells.
      this.#controls.layerContextMenu = new LayerContextMenu(
        this,
        this.shadowRoot!,
        this.locale
      );
    }

    // bottom-left: scale
    if (!this.#controls.scale && !has('noscale')) {
      this.#controls.scale = new MapmlScaleControl({ unit: 'metric' });
      this.#renderer.addControl(this.#controls.scale, 'bottom-left');
    }

    // bottom-right: attribution is sacred and installed elsewhere (see
    // #installAttribution / connectedCallback). Geolocate stacks above it
    // when opted in via `controlslist="geolocation"`.
    if (!this.#controls.geolocate && has('geolocation')) {
      // Use a local so subsequent reads narrow cleanly (property
      // assignment on `#controls.geolocate` doesn't propagate the
      // non-undefined refinement across the `addControl` call).
      const geolocate = new MapmlGeolocateControl(
        {
          positionOptions: { enableHighAccuracy: false },
          trackUserLocation: true
        },
        this.locale
      );
      this.#controls.geolocate = geolocate;
      this.#renderer.addControl(geolocate, 'bottom-right');
    }
    if (has('search') && !this.#searchWarned) {
      // SearchButton is not implemented yet (blocked on <map-link rel="search">).
      // Accept the token so authors can start using it, but warn once so
      // the missing UI isn't silent.
      console.warn(
        '<mapml-viewer>: controlslist token "search" is accepted but the ' +
          'search UI is not yet implemented in MapML-MapLibre.'
      );
      this.#searchWarned = true;
    }
  }

  /**
   * Installs the map-level context menu. Sacred lifecycle: called once
   * from {@link connectedCallback}, torn down only on disconnect. Lives
   * outside {@link #installControls} because the menu itself is how the
   * user (via right-click, `Shift+F10`, or the ContextMenu key) or
   * shortcut (`T`) flips the `controls` attribute back on — destroying
   * it with `controls=false` would strand them.
   *
   * Matches MapML.js, where the map's context menu is enabled at map
   * construction (`contextMenu: true`) and individual items are
   * enabled/disabled rather than the whole menu torn down.
   */
  #installContextMenu(): void {
    if (this.#contextMenu) return;
    this.#contextMenu = new ContextMenu(this, this.shadowRoot!, this.locale);
  }

  /**
   * Install the `<map-caption>` observer. Watches this element's
   * subtree for caption additions/removals and text-content edits,
   * calling {@link #syncCaptionAriaLabel} on any change. Ports the
   * `mapCaptionObserver` behaviour from `../MapML.js/src/mapml-viewer.js`
   * plus the per-caption `MutationObserver` from `../MapML.js/src/map-caption.js`,
   * but consolidated onto the viewer so `<map-caption>` itself stays
   * a bare tag.
   *
   * Runs an initial sync in case captions were parsed before this
   * observer was hooked up (unlikely — `connectedCallback` fires
   * before children are attached — but harmless and cheap).
   */
  #installCaptionObserver(): void {
    if (this.#captionObserver) return;
    this.#syncCaptionAriaLabel();
    this.#captionObserver = new MutationObserver(() => this.#syncCaptionAriaLabel());
    this.#captionObserver.observe(this, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  /**
   * Reconcile our `aria-label` with the first `<map-caption>`
   * descendant. Rules (mirroring MapML.js):
   *
   *   - Adopt the first `<map-caption>` descendant only when
   *     aria-label is absent — never clobber an author-set value.
   *   - Once adopted, mirror text edits to the adopted caption onto
   *     aria-label.
   *   - When the adopted caption is removed, remove aria-label —
   *     don't re-elect a sibling caption (matches MapML.js's
   *     `mapCaptionObserver`, which watches for the original caption
   *     identity and clears the attribute when it disappears).
   *   - If the author sets aria-label out from under us (value
   *     differs from what we last wrote), release management and
   *     never touch aria-label again unless it's cleared.
   *
   * "First" means the first descendant in tree order — same as
   * MapML.js's `this.querySelector('map-caption')`. Nested captions
   * inside `<map-layer>` are eligible if they precede any top-level
   * caption, matching MapML.js.
   */
  #syncCaptionAriaLabel(): void {
    const currentAria = this.getAttribute('aria-label');

    // Author overrode our value → release management.
    if (
      this.#trackedCaption !== null &&
      currentAria !== this.#lastWrittenAriaLabel
    ) {
      this.#trackedCaption = null;
      this.#lastWrittenAriaLabel = null;
    }

    if (this.#trackedCaption !== null) {
      // We're managing. If the tracked caption was removed, abandon.
      if (!this.contains(this.#trackedCaption)) {
        this.removeAttribute('aria-label');
        this.#trackedCaption = null;
        this.#lastWrittenAriaLabel = null;
        return;
      }
      // Otherwise sync any text changes.
      const text = this.#trackedCaption.textContent ?? '';
      if (text !== currentAria) {
        this.setAttribute('aria-label', text);
        this.#lastWrittenAriaLabel = text;
      }
      return;
    }

    // Not managing. Only adopt if aria-label is absent (respect the author).
    if (currentAria !== null) return;
    const firstCaption = this.querySelector<MapCaption>('map-caption');
    if (firstCaption === null) return;
    const text = firstCaption.textContent ?? '';
    this.setAttribute('aria-label', text);
    this.#trackedCaption = firstCaption;
    this.#lastWrittenAriaLabel = text;
  }

  #uninstallControls(): void {
    for (const key of Object.keys(this.#controls) as (keyof ControlsBag)[]) {
      const ctrl = this.#controls[key];
      if (!ctrl) continue;
      if (key === 'layerContextMenu') {
        (ctrl as LayerContextMenu).destroy();
      } else {
        this.#renderer.removeControl(ctrl as maplibregl.IControl);
      }
      delete this.#controls[key];
    }
    // Reset one-shot warnings so a subsequent re-install can warn again
    // if the token is still (or now) present.
    this.#searchWarned = false;
  }
}

interface ControlsBag {
  nav?: maplibregl.NavigationControl;
  reload?: ReloadButton;
  fullscreen?: maplibregl.FullscreenControl;
  layerControl?: LayerControl;
  scale?: MapmlScaleControl;
  geolocate?: MapmlGeolocateControl;
  layerContextMenu?: LayerContextMenu;
}

interface HistoryEntry {
  center: [number, number];
  zoom: number;
  projection: MapmlProjection;
}

/**
 * Translate a MapML {@link Locale} into MapLibre's own i18n key
 * namespace (`NavigationControl.ZoomIn`, `FullscreenControl.Enter`,
 * etc.). Only surfaces MapML.js localizes are mapped; MapLibre-only
 * strings (`NavigationControl.ResetBearing`, `LogoControl.Title`,
 * `ScaleControl.*`, `AttributionControl.MapFeedback`,
 * `GeolocateControl.LocationNotAvailable`) fall back to MapLibre's
 * English defaults because we have no MapML equivalent yet.
 *
 * `GeolocateControl.FindMyLocation` is redirected to `btnLocTrackOff`
 * (the "Show my location" affordance) — matches MapML.js's initial
 * state. The tracking-state transitions (ACTIVE_LOCK / BACKGROUND)
 * are handled dynamically by {@link MapmlGeolocateControl}.
 */
function mapmlLocaleToMapLibre(locale: Locale): Record<string, string> {
  return {
    'NavigationControl.ZoomIn': locale.btnZoomIn,
    'NavigationControl.ZoomOut': locale.btnZoomOut,
    'FullscreenControl.Enter': locale.btnFullScreen,
    'FullscreenControl.Exit': locale.btnExitFullScreen,
    'AttributionControl.ToggleAttribution': locale.btnAttribution,
    'GeolocateControl.FindMyLocation': locale.btnLocTrackOff
  };
}
