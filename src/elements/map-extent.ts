import type { MapInputDef } from '../core/template';
import { isMapmlProjection, type MapmlProjection } from '../core/projection';
import type { MapInput } from './map-input';
import type { MapLayer } from './map-layer';
import type { MapmlViewer } from './mapml-viewer';
import { nextControlId, settingsGearSvg } from '../controls/layerControlDom';
import type { Locale } from '../i18n/locale';

/**
 * `<map-extent>` — projection-scoped grouping of `<map-input>` and `<map-link>`.
 *
 * Provides:
 *   - `units`: the projection identifier (`OSMTILE`, `GLOBE`); the URL template
 *     engine refuses unsupported projections.
 *   - `checked` / `hidden`: visibility flags ANDed with the parent `<map-layer>`'s
 *     own `checked`/`hidden` to determine whether registered renderer layers
 *     should be shown.
 *   - `opacity`: 0..1 applied to all renderer layers registered by descendant
 *     `<map-link>` elements.
 *
 * Child `<map-link>` elements ask their owning extent for the `MapInputDef`
 * list before evaluating their `tref`.
 */
export class MapExtent extends HTMLElement {
  static readonly observedAttributes = ['units', 'checked', 'hidden', 'label', 'opacity'] as const;

  #childLayerIds = new Set<string>();
  #opacity = 1;
  /** Cached at connect-time; see the equivalent field on `MapLayer`. */
  #owningViewer: MapmlViewer | null = null;
  #owningLayer: MapLayer | null = null;

  get viewer(): MapmlViewer | null {
    return this.#owningViewer ?? (this.closest('mapml-viewer') as MapmlViewer | null);
  }

  get parentLayer(): MapLayer | null {
    return this.#owningLayer ?? (this.closest('map-layer') as MapLayer | null);
  }

  get units(): MapmlProjection {
    const raw = this.getAttribute('units') ?? 'OSMTILE';
    return isMapmlProjection(raw) ? raw : 'OSMTILE';
  }

  get checked(): boolean {
    return this.hasAttribute('checked');
  }

  set checked(value: boolean) {
    if (value) this.setAttribute('checked', '');
    else this.removeAttribute('checked');
  }

  get label(): string {
    // MapML.js falls back to `mapEl.locale.dfExtent` (e.g. "Sub-layer"),
    // not the projection identifier. `viewer` is null between construction
    // and connectedCallback — in that window we return `units` as a
    // technical placeholder so unlabelled extents still self-describe.
    const attr = this.getAttribute('label');
    if (attr !== null) return attr;
    return this.viewer?.locale.dfExtent ?? this.units;
  }

  get opacity(): number {
    return this.#opacity;
  }

  /**
   * Reflect the numeric opacity back to the `opacity` attribute so
   * `element.opacity = 0.5` and `element.setAttribute('opacity', '0.5')`
   * both round-trip through the same code path. Out-of-range values are
   * ignored to match MapML.js's setter contract.
   */
  set opacity(value: number) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 1) return;
    this.setAttribute('opacity', String(n));
  }

  setOpacity(value: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1));
    this.#opacity = clamped;
    const renderer = this.viewer?.renderer;
    if (!renderer) return;
    for (const id of this.#childLayerIds) {
      renderer.setLayerOpacity(id, clamped);
    }
  }

  /** Visibility considering both this extent and its owning layer. */
  get effectivelyVisible(): boolean {
    const layer = this.parentLayer;
    const layerOn = layer ? layer.checked && !layer.hasAttribute('hidden') : true;
    return layerOn && this.checked && !this.hasAttribute('hidden');
  }

  /** Snapshot of all direct `<map-input>` children as plain definitions. */
  getInputs(): MapInputDef[] {
    const inputs: MapInputDef[] = [];
    for (const child of this.children) {
      if (child.tagName.toLowerCase() === 'map-input') {
        inputs.push((child as MapInput).toDefinition());
      }
    }
    return inputs;
  }

  registerChildLayer(id: string): void {
    this.#childLayerIds.add(id);
    // Apply current opacity to the newly-registered renderer layer.
    if (this.#opacity !== 1) {
      this.viewer?.renderer.setLayerOpacity(id, this.#opacity);
    }
    this.viewer?.notifyLayersChanged();
  }

  unregisterChildLayer(id: string): void {
    this.#childLayerIds.delete(id);
    this.viewer?.notifyLayersChanged();
  }

  /** Number of renderer layers this extent currently owns. */
  get childLayerCount(): number {
    return this.#childLayerIds.size;
  }

  /** Force renderer visibility of this extent's child layers to match `effectivelyVisible`. */
  refreshVisibility(): void {
    const renderer = this.viewer?.renderer;
    if (!renderer) return;
    const visible = this.effectivelyVisible;
    for (const id of this.#childLayerIds) {
      renderer.setLayerVisibility(id, visible);
    }
  }

  /**
   * Pan + zoom the viewer to this extent. Until per-extent bounds
   * derivation (from `<map-input min|max>` + CRS axis tables) lands,
   * falls back to the owning `<map-layer>`'s `<map-meta name="extent">`.
   */
  zoomTo(): void {
    this.parentLayer?.zoomTo();
  }

  /**
   * Outer HTML for this extent, used by the layer-context-menu's
   * “Copy Sub-layer” action.
   */
  getOuterHTML(): string {
    return this.outerHTML;
  }

  connectedCallback(): void {
    this.#owningViewer = this.closest('mapml-viewer') as MapmlViewer | null;
    this.#owningLayer = this.closest('map-layer') as MapLayer | null;
  }

  disconnectedCallback(): void {
    // The extent's child <map-link>s have already torn themselves down via
    // their own disconnectedCallback, but if this extent had no child links
    // the viewer still needs to refresh the layer control.
    this.#owningViewer?.notifyLayersChanged();
    this.#owningViewer = null;
    this.#owningLayer = null;
  }

  attributeChangedCallback(
    name: string,
    _oldValue: string | null,
    newValue: string | null
  ): void {
    if (name === 'checked') {
      this.refreshVisibility();
      // Don't notify the layer control; the extent checkbox in the
      // settings panel is already in the right state from the click.
      // See the equivalent comment in MapLayer.attributeChangedCallback.
    } else if (name === 'hidden') {
      this.refreshVisibility();
      // `hidden` controls whether this extent appears in the settings
      // panel at all, so a rebuild is required (unlike `checked`).
      this.viewer?.notifyLayersChanged();
    } else if (name === 'label') {
      this.viewer?.notifyLayersChanged();
    } else if (name === 'opacity') {
      // Parse the attribute; missing/blank/non-numeric falls back to 1.
      const parsed = newValue === null ? 1 : Number(newValue);
      this.setOpacity(Number.isFinite(parsed) ? parsed : 1);
      // Rebuild the layer control so the slider's `value` reflects the
      // new opacity (the slider is initialised from `#opacity` when the
      // fieldset is built).
      this.viewer?.notifyLayersChanged();
    }
  }

  /**
   * Build the MapML.js-style layer-control fieldset for this extent. The
   * returned `<fieldset class="mapml-layer-extent">` carries the same class
   * structure as MapML.js so authors can target it with the same CSS.
   *
   * `locale` is passed in by the parent {@link MapLayer.getLayerControlHTML}
   * so all UI strings come from the same {@link Locale} object that
   * drives the rest of the viewer's chrome.
   */
  getLayerControlHTML(locale: Locale): HTMLFieldSetElement {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'mapml-layer-extent';
    fieldset.setAttribute('aria-grabbed', 'false');

    const properties = document.createElement('div');
    properties.className = 'mapml-layer-item-properties';
    fieldset.appendChild(properties);

    const settings = document.createElement('div');
    settings.className = 'mapml-layer-item-settings';
    settings.hidden = true;
    fieldset.appendChild(settings);

    // Toggle (checkbox + name)
    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'mapml-layer-item-toggle';
    properties.appendChild(toggleLabel);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'leaflet-control-layers-selector';
    checkbox.checked = this.checked;
    checkbox.addEventListener('change', () => {
      this.checked = checkbox.checked;
    });
    toggleLabel.appendChild(checkbox);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'mapml-extent-item-name';
    const nameId = `mapml-extent-item-name-${nextControlId()}`;
    nameSpan.id = nameId;
    nameSpan.textContent = this.label;
    fieldset.setAttribute('aria-labelledby', nameId);
    toggleLabel.appendChild(nameSpan);

    // Buttons (remove, settings)
    const controls = document.createElement('div');
    controls.className = 'mapml-layer-item-controls';
    properties.appendChild(controls);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mapml-layer-item-remove-control mapml-button';
    removeBtn.title = locale.lmRemoveExtent;
    removeBtn.innerHTML = "<span aria-hidden='true'>&#10005;</span>";
    removeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.remove();
    });
    controls.appendChild(removeBtn);

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'mapml-layer-item-settings-control mapml-button';
    settingsBtn.title = locale.lmExtentSettings;
    settingsBtn.setAttribute('aria-expanded', 'false');
    const settingsIconHost = document.createElement('span');
    settingsIconHost.className = 'mapml-button-icon';
    settingsIconHost.setAttribute('aria-hidden', 'true');
    settingsIconHost.appendChild(settingsGearSvg());
    settingsBtn.appendChild(settingsIconHost);
    settingsBtn.addEventListener('click', () => {
      const willOpen = settings.hidden;
      settings.hidden = !willOpen;
      settingsBtn.setAttribute('aria-expanded', String(willOpen));
    });
    controls.appendChild(settingsBtn);

    // Opacity control
    const opacityDetails = document.createElement('details');
    opacityDetails.className = 'mapml-layer-item-details mapml-control-layers';
    settings.appendChild(opacityDetails);

    const opacitySummary = document.createElement('summary');
    opacitySummary.textContent = locale.lcOpacity;
    const summaryId = `mapml-extent-item-opacity-${nextControlId()}`;
    opacitySummary.id = summaryId;
    opacityDetails.appendChild(opacitySummary);

    const opacitySlider = document.createElement('input');
    opacitySlider.type = 'range';
    opacitySlider.min = '0';
    opacitySlider.max = '1';
    opacitySlider.step = '0.1';
    opacitySlider.value = String(this.#opacity);
    opacitySlider.setAttribute('aria-labelledby', summaryId);
    opacitySlider.addEventListener('input', () => {
      this.setOpacity(Number(opacitySlider.value));
    });
    opacityDetails.appendChild(opacitySlider);

    return fieldset;
  }
}

