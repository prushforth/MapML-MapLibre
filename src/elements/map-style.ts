/**
 * `<map-style>` — author-authored CSS-flavoured styling for
 * `<map-feature>` children of the enclosing `<map-layer>` (also under
 * `<map-extent>` and `<map-link rel="features">`).
 *
 * ## Two audiences, one element
 *
 * MapML.js's `<map-style>` element straddles two rendering
 * pipelines because Leaflet renders every `<map-feature>` as an SVG
 * element in the viewer shadow root, so the browser's CSS engine
 * applies author rules to both features and DOM chrome (popups,
 * controls) with zero extra plumbing.
 *
 * MapLibre draws every feature onto a WebGL `<canvas>`, so plain CSS
 * has no path to reach a feature. This element bridges the gap:
 *
 * 1. **Feature paint (Track B).** The CSS text is compiled via
 *    {@link compileMapStyle} into a normalised rule set, then
 *    translated by {@link compilePaintOverrides} into MapLibre
 *    `["case", …]` paint expressions keyed off each feature's
 *    `properties.classNames` array (baked at feature-emit time in
 *    {@link ../elements/map-feature.MapFeature.toGeoJsonFeatures}).
 *    The enclosing `<map-layer>` aggregates every `<map-style>` in
 *    its subtree (this element registers via
 *    {@link MapLayer.notifyStylesChanged}) and pushes the compiled
 *    bundle to the renderer via
 *    {@link ../renderer/MapRenderer.setFeatureStyle}. The rule
 *    surface is SVG-flavoured (`fill`, `stroke`, `stroke-width`,
 *    `fill-opacity`, `stroke-dasharray`, `r`, `color`) to match
 *    Leaflet / MapML.js author habit; see
 *    {@link ../core/paintExpressions.paintValuesFor} for the property
 *    map.
 *
 * 2. **DOM styling (Track A).** The same CSS text is mirrored into a
 *    `<style>` element appended to the viewer's shadow root, so
 *    popup content (`<map-properties>` HTML), custom controls, and
 *    other shadow-root DOM see the author's rules unmodified. This
 *    handles anything the feature-paint compiler can't (font sizes,
 *    text colour, custom HTML classes inside popup bodies).
 *
 * ## Selector scope (v1)
 *
 * Class selectors only (`.foo`, `.foo.bar`). Anything else logs a
 * warning and is skipped — see {@link compileMapStyle}. Track B does
 * *not* enforce scoping beyond the class attribute: a `<map-style>`
 * with `.foo { fill: red }` under `<map-layer id="A">` paints every
 * feature with `class="foo"` in that layer, regardless of which
 * `<map-extent>` or `<map-link rel="features">` subtree the feature
 * came from. Extent-scoped feature sources may narrow this later; the
 * v1 aggregation model puts all features under one MapLibre source
 * per layer, so per-source scoping *is* per-layer scoping.
 *
 * ## Media queries (Track C, deferred)
 *
 * The `media` attribute is observed but not yet evaluated. When the
 * media-query bridge lands (`viewer.matchMedia`), a non-matching
 * media flip will remove this element's contribution from the
 * registry until it flips back. For now, a non-empty `media`
 * attribute logs a one-shot warning and the styles apply
 * unconditionally.
 *
 * ## Lifecycle
 *
 * - `connectedCallback` walks up to the enclosing `<map-layer>` via
 *   {@link shadowCrossingClosestByTag}, adds itself to that layer's
 *   style registry, and schedules a rebuild. Also creates the
 *   mirrored `<style>` in the viewer shadow root (Track A).
 * - `disconnectedCallback` unregisters, tears down the mirrored
 *   `<style>`, and schedules a final rebuild so the layer drops the
 *   contribution from its aggregated ruleset.
 * - A `MutationObserver` on the element's own subtree
 *   (`characterData` + `childList` + `subtree`) treats textContent
 *   edits as a compile-then-rebuild. Matches MapML.js's
 *   `MutationObserver` in `src/map-style.js`.
 */

import { shadowCrossingClosestByTag } from '../core/shadow';
import { MapLayer } from './map-layer';
import type { MapmlViewer } from './mapml-viewer';

export class MapStyle extends HTMLElement {
  static readonly observedAttributes = ['media'] as const;

  #owningLayer: MapLayer | null = null;
  #owningViewer: MapmlViewer | null = null;

  /**
   * Mirrored `<style>` in the viewer shadow root (Track A). Owned
   * exclusively by this element — created in `connectedCallback`,
   * removed in `disconnectedCallback`. Kept as a reference so
   * `MutationObserver`-driven textContent updates can push straight
   * through without a fresh DOM query.
   */
  #mirroredStyle: HTMLStyleElement | null = null;

  /**
   * Watches the author-supplied CSS text for edits. MapML.js does the
   * same in `src/map-style.js#_connect`. Any subtree text change
   * triggers a re-compile + rebuild + mirror update.
   */
  #observer: MutationObserver | null = null;

  #connected = false;

  connectedCallback(): void {
    if (this.#connected) return;
    this.#connected = true;

    // The enclosing `<map-layer>` is the single style-registry
    // anchor point. Walk through shadow roots so `<map-style>`
    // grafted into `<map-link rel="features">` shadow content (or
    // `<map-layer src="…">` remote content) still reaches its
    // layer. When missing (element used out-of-context), stay
    // dormant — no crash, no side effects.
    this.#owningLayer = shadowCrossingClosestByTag(
      this,
      'map-layer'
    ) as MapLayer | null;
    this.#owningViewer = shadowCrossingClosestByTag(
      this,
      'mapml-viewer'
    ) as MapmlViewer | null;

    if (this.#owningLayer) {
      this.#owningLayer.registerStyle(this);
    }

    if (this.hasAttribute('media')) {
      this.#warnMediaNotImplemented();
    }

    this.#installMirroredStyle();
    this.#installObserver();
  }

  disconnectedCallback(): void {
    if (!this.#connected) return;
    this.#connected = false;
    this.#observer?.disconnect();
    this.#observer = null;
    this.#removeMirroredStyle();
    this.#owningLayer?.unregisterStyle(this);
    this.#owningLayer = null;
    this.#owningViewer = null;
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null
  ): void {
    if (!this.#connected) return;
    if (name === 'media' && oldValue !== newValue) {
      if (newValue !== null && newValue !== '') {
        this.#warnMediaNotImplemented();
      }
      // No behaviour change until Track C lands; the compile-then-
      // rebuild path stays the same.
      this.#owningLayer?.notifyStylesChanged();
    }
  }

  /**
   * The CSS text authors wrote inside the `<map-style>` tags. Used
   * by the enclosing `<map-layer>` when it aggregates rules across
   * every registered style. Kept as a plain getter (not cached) so
   * mutation observers don't have to invalidate.
   */
  get cssText(): string {
    return this.textContent ?? '';
  }

  /**
   * Whether this style is currently "live" (contributing to the
   * layer's paint). Always true in v1 — media-query gating lands
   * with Track C. Exposed so the layer's aggregator can filter
   * inactive contributors uniformly.
   */
  get isActive(): boolean {
    return true;
  }

  #installObserver(): void {
    this.#observer = new MutationObserver(() => {
      // Mirror the fresh text into the shadow-root `<style>` and
      // schedule a rebuild. Both directions have to run — the
      // aggregator recompiles from `cssText`, and Track A relies
      // on the mirrored `<style>` having current text.
      if (this.#mirroredStyle) {
        this.#mirroredStyle.textContent = this.cssText;
      }
      this.#owningLayer?.notifyStylesChanged();
    });
    this.#observer.observe(this, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  #installMirroredStyle(): void {
    const shadow = this.#owningViewer?.shadowRoot;
    if (!shadow) return;
    const style = document.createElement('style');
    style.textContent = this.cssText;
    // Tag so debugging tools can trace back to the source element.
    style.setAttribute('data-mapml-style', 'mirror');
    shadow.appendChild(style);
    this.#mirroredStyle = style;
  }

  #removeMirroredStyle(): void {
    this.#mirroredStyle?.remove();
    this.#mirroredStyle = null;
  }

  #mediaWarned = false;
  #warnMediaNotImplemented(): void {
    if (this.#mediaWarned) return;
    this.#mediaWarned = true;
    console.warn(
      '<map-style media="…">: media-query evaluation is not implemented ' +
        'in this build; the styles will apply unconditionally. ' +
        'Track C will wire `viewer.matchMedia` to gate contribution.'
    );
  }
}
