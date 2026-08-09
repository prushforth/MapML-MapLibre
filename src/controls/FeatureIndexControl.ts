import type { IControl, Map as MapLibreMap } from 'maplibre-gl';

import type { MapmlViewer } from '../elements/mapml-viewer';

/**
 * `FeatureIndexControl` — top-right toggle button for the feature-index
 * accessibility overlay (the numbered "1..7" list of features overlapping
 * the map-centre reticle, ported in
 * {@link import('../renderer/FeatureIndexOverlay').FeatureIndexOverlay}).
 *
 * Opt-in via `controlslist="featureindex"` (default-off, like `view` /
 * `static`). Rendered in the `top-right` well, immediately below the
 * {@link StaticControl}. The icon is Material Symbols `campaign`
 * (megaphone), styled by `featureIndexControl.css`.
 *
 * NOTE: the button is intentionally inert for now — clicking flips its
 * own `aria-pressed` state and dispatches `mapml:featureindexchanged`,
 * but is not yet wired to the overlay. The public API for adding /
 * removing the reticle + results overlay is still to be designed; once
 * it lands this control will drive it. See TODO.md.
 */
export class FeatureIndexControl implements IControl {
  #container: HTMLDivElement | undefined;
  #button: HTMLButtonElement | undefined;
  #icon: HTMLSpanElement | undefined;
  readonly #viewer: MapmlViewer;
  /** Local pressed state until the overlay API is wired in. */
  #active = false;

  constructor(viewer: MapmlViewer) {
    this.#viewer = viewer;
  }

  getDefaultPosition(): 'top-right' {
    return 'top-right';
  }

  onAdd(_map: MapLibreMap): HTMLDivElement {
    const container = document.createElement('div');
    container.className =
      'maplibregl-ctrl maplibregl-ctrl-group mapml-feature-index-button';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mapml-button';

    const icon = document.createElement('span');
    icon.className = 'mapml-feature-index-button-icon';
    icon.setAttribute('aria-hidden', 'true');
    button.appendChild(icon);
    button.addEventListener('click', this.#onClick);

    container.appendChild(button);
    this.#container = container;
    this.#button = button;
    this.#icon = icon;

    this.#render();
    return container;
  }

  onRemove(): void {
    this.#button?.removeEventListener('click', this.#onClick);
    this.#container?.remove();
    this.#container = undefined;
    this.#button = undefined;
    this.#icon = undefined;
  }

  #onClick = (event: MouseEvent): void => {
    event.stopPropagation();
    // No-op placeholder: flip the local pressed state and notify
    // listeners. Wiring to the overlay lands with the reticle API.
    this.#active = !this.#active;
    this.#render();
    this.#viewer.dispatchEvent(
      new CustomEvent('mapml:featureindexchanged', {
        detail: { active: this.#active }
      })
    );
  };

  /** Sync the label + pressed state. */
  #render(): void {
    if (!this.#button) return;
    const label = this.#viewer.locale.btnFeatureIndex;
    this.#button.title = label;
    this.#button.setAttribute('aria-label', label);
    this.#button.setAttribute('aria-pressed', String(this.#active));
  }
}
