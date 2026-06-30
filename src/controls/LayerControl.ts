import type { IControl, Map as MapLibreMap } from 'maplibre-gl';

import type { MapLayer } from '../elements/map-layer';
import type { MapmlViewer } from '../elements/mapml-viewer';

/**
 * `LayerControl` — MapML.js-style layer toggle panel.
 *
 * Visual contract (matches MapML.js to the degree feasible):
 *   - Collapsed pill in the top-right showing the Leaflet-style "stack of
 *     three rectangles" layers icon.
 *   - Expanded panel lists each `<map-layer>` from the owning viewer.
 *     The DOM for each item is produced by `MapLayer.getLayerControlHTML()`
 *     (which in turn calls `MapExtent.getLayerControlHTML()` for sublayers),
 *     so the markup matches the structure produced by MapML.js's
 *     `createLayerControlForLayer.js` / `createLayerControlForExtent.js`.
 *   - Auto-collapses on map movestart (matches MapML.js behaviour).
 *
 * Class names mirror MapML.js / Leaflet (`mapml-layer-control`,
 * `leaflet-control-layers`, `leaflet-control-layers-expanded`,
 * `leaflet-control-layers-toggle`, `leaflet-control-layers-list`,
 * `leaflet-control-layers-selector`) so existing CSS can still target them.
 */
export class LayerControl implements IControl {
  readonly #viewer: MapmlViewer;
  #container: HTMLDivElement | undefined;
  #toggle: HTMLAnchorElement | undefined;
  #list: HTMLDivElement | undefined;
  #map: MapLibreMap | undefined;
  #layersChangedListener: ((event: Event) => void) | undefined;
  #movestartListener: (() => void) | undefined;

  constructor(viewer: MapmlViewer) {
    this.#viewer = viewer;
  }

  getDefaultPosition(): 'top-right' {
    return 'top-right';
  }

  onAdd(map: MapLibreMap): HTMLDivElement {
    this.#map = map;
    const container = document.createElement('div');
    container.className =
      'maplibregl-ctrl maplibregl-ctrl-group mapml-layer-control leaflet-control-layers';
    container.setAttribute('aria-haspopup', 'true');

    const toggle = document.createElement('a');
    toggle.className = 'leaflet-control-layers-toggle';
    toggle.href = '#';
    toggle.title = 'Layers';
    toggle.setAttribute('role', 'button');
    toggle.setAttribute('aria-label', 'Layers');
    toggle.innerHTML = LAYERS_ICON_SVG;

    const list = document.createElement('div');
    list.className = 'leaflet-control-layers-list';

    container.append(toggle, list);

    const expand = (event?: Event): void => {
      event?.preventDefault();
      container.classList.add('leaflet-control-layers-expanded');
    };
    const collapse = (): void => {
      container.classList.remove('leaflet-control-layers-expanded');
    };

    toggle.addEventListener('click', expand);
    container.addEventListener('mouseenter', expand);
    container.addEventListener('mouseleave', collapse);

    // Auto-collapse on movestart, matching MapML.js.
    this.#movestartListener = collapse;
    map.on('movestart', this.#movestartListener);

    this.#layersChangedListener = () => this.#rebuildList();
    this.#viewer.addEventListener('mapml:layerschanged', this.#layersChangedListener);

    this.#container = container;
    this.#toggle = toggle;
    this.#list = list;
    this.#rebuildList();

    return container;
  }

  onRemove(): void {
    if (this.#movestartListener && this.#map) {
      this.#map.off('movestart', this.#movestartListener);
    }
    if (this.#layersChangedListener) {
      this.#viewer.removeEventListener('mapml:layerschanged', this.#layersChangedListener);
    }
    this.#container?.remove();
    this.#container = undefined;
    this.#toggle = undefined;
    this.#list = undefined;
    this.#map = undefined;
  }

  #rebuildList(): void {
    const list = this.#list;
    const container = this.#container;
    if (!list || !container) return;

    list.replaceChildren();
    const layers = this.#viewer.layers;
    if (layers.length === 0) {
      container.setAttribute('hidden', '');
      return;
    }
    container.removeAttribute('hidden');

    // Wrap in an .leaflet-control-layers-overlays fieldset so MapML.js
    // CSS rules that target descendants of that wrapper (e.g. disabled
    // styling) still apply.
    const overlays = document.createElement('fieldset');
    overlays.className = 'leaflet-control-layers-overlays';
    for (const layer of layers) {
      overlays.appendChild(this.#renderItem(layer));
    }
    list.appendChild(overlays);
  }

  #renderItem(layer: MapLayer): HTMLElement {
    return layer.getLayerControlHTML();
  }
}

/** Inline SVG of three stacked layers; mirrors Leaflet's bundled icon visually. */
const LAYERS_ICON_SVG = /* svg */ `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="24" height="24" aria-hidden="true" focusable="false">
  <g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
    <polygon points="16,4 28,11 16,18 4,11" fill="currentColor" fill-opacity="0.15"/>
    <polyline points="4,17 16,24 28,17"/>
    <polyline points="4,23 16,30 28,23"/>
  </g>
</svg>`;

