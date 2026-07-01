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
  static readonly observedAttributes = [
    'units',
    'checked',
    'hidden',
    'label',
    'opacity',
    'disabled'
  ] as const;

  #childLayerIds = new Set<string>();
  #opacity = 1;
  /** Cached at connect-time; see the equivalent field on `MapLayer`. */
  #owningViewer: MapmlViewer | null = null;
  #owningLayer: MapLayer | null = null;
  /**
   * Set while {@link #validateDisabled} is writing the `disabled`
   * attribute so the observer doesn't re-enter this element's own
   * validation. External writes still fall through to the observer,
   * where they get overwritten by the next validation pass — the
   * `disabled` attribute is a computed read-only reflection of
   * `#validateDisabled`, matching MapML.js semantics.
   */
  #writingDisabled = false;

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

  /**
   * Read-only reflection of the `disabled` attribute. The attribute is
   * written only by {@link #validateDisabled}; setting it from author
   * code has no persistent effect — the next validation pass will
   * overwrite it. Matches MapML.js's `map-extent.disabled` semantics.
   *
   * An extent is disabled when its `units` don't match the viewer's
   * `projection` (planned: also when its bounds fall outside the map's
   * view or zoom range, once bounds derivation lands).
   */
  get disabled(): boolean {
    return this.hasAttribute('disabled');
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
    if (this.disabled) return false;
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
    // Compute the projection-mismatch disabled state now that we have
    // a reference to the viewer. Also nudges the owning layer to
    // re-tally its extents so its own `disabled` state stays in sync.
    this.#validateDisabled();
    this.#owningLayer?.validateDisabled();
  }

  disconnectedCallback(): void {
    // Snapshot the layer we were attached to before we clear it, so
    // the removal can trigger a re-tally on the (still-connected)
    // layer's remaining extents. Without this, removing the last
    // disabled extent from an otherwise-disabled layer would leave
    // the layer stuck in the disabled state.
    const layer = this.#owningLayer;
    // The extent's child <map-link>s have already torn themselves down via
    // their own disconnectedCallback, but if this extent had no child links
    // the viewer still needs to refresh the layer control.
    this.#owningViewer?.notifyLayersChanged();
    this.#owningViewer = null;
    this.#owningLayer = null;
    layer?.validateDisabled();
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
    } else if (name === 'units') {
      // A projection change re-runs the disable check; the owning
      // layer then re-tallies its extents.
      this.#validateDisabled();
      this.parentLayer?.validateDisabled();
    } else if (name === 'disabled') {
      if (this.#writingDisabled) return;
      // Author writes to `disabled` don't stick — recompute from the
      // canonical inputs. If the author-written value happens to
      // match the computed value the recomputation is a no-op; if
      // not, the attribute snaps back on the next microtask.
      this.#validateDisabled();
      // Disabled extents don't render; force visibility fan-out.
      this.refreshVisibility();
      // Rebuild the layer control so the fieldset picks up the new
      // disabled styling (italic label, disabled checkbox/slider).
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
   * Public entry point for parents/tests to force a disabled recheck.
   * Delegates to the private `#validateDisabled`. Named without a
   * leading `_` because it's a real API surface (called from the
   * owning `<map-layer>`'s own `validateDisabled`).
   */
  validateDisabled(): boolean {
    return this.#validateDisabled();
  }

  /**
   * Compare this extent's raw `units` attribute against the viewer's
   * raw `projection` attribute. We deliberately bypass the sanitising
   * `units` getter (which folds unknown values to `OSMTILE`) so that
   * an author-written `units="CBMTILE"` is correctly detected as a
   * mismatch when the viewer is `OSMTILE`. Missing attributes fall
   * back to the same `OSMTILE` default the getters use.
   */
  #projectionMatch(): boolean {
    const rawUnits = this.getAttribute('units') ?? 'OSMTILE';
    const rawViewerProj =
      this.viewer?.getAttribute('projection') ?? 'OSMTILE';
    return rawUnits.toUpperCase() === rawViewerProj.toUpperCase();
  }

  /**
   * Recompute the `disabled` state and reflect it to the attribute.
   * Currently the only trigger is a projection mismatch between this
   * extent's `units` and the viewer's `projection`; once per-extent
   * bounds derivation lands, out-of-view / out-of-zoom-range extents
   * will also flip disabled here.
   *
   * Returns the boolean `disabled` state so `<map-layer>` can tally
   * without re-reading the attribute.
   */
  #validateDisabled(): boolean {
    const shouldBeDisabled = !this.#projectionMatch();
    const isDisabled = this.hasAttribute('disabled');
    if (shouldBeDisabled === isDisabled) return shouldBeDisabled;
    // Guard the observer so `attributeChangedCallback('disabled')`
    // doesn't loop back into this method.
    this.#writingDisabled = true;
    try {
      if (shouldBeDisabled) this.setAttribute('disabled', '');
      else this.removeAttribute('disabled');
    } finally {
      this.#writingDisabled = false;
    }
    // Author-visible state changed → renderer visibility and layer
    // control both need a refresh.
    this.refreshVisibility();
    this.viewer?.notifyLayersChanged();
    return shouldBeDisabled;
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

    // Reflect the current `disabled` state onto the freshly-built
    // fieldset. Matches MapML.js's `toggleLayerControlDisabled`:
    // disable the checkbox + opacity slider and italicise the label
    // and opacity summary. Buttons (remove, settings) stay enabled so
    // that the context menu and settings drawer remain reachable —
    // matching MapML.js's accessibility contract for disabled items.
    //
    // NB: we tag the fieldset with the class `mapml-layer-item-disabled`
    // (and not `aria-disabled="true"` on the outer fieldset) because
    // ARIA's disabled semantics cascade to descendants — including the
    // remove/settings buttons, which we deliberately want to stay
    // reachable.
    if (this.disabled) {
      fieldset.classList.add('mapml-layer-item-disabled');
      checkbox.disabled = true;
      checkbox.setAttribute('aria-disabled', 'true');
      opacitySlider.disabled = true;
      opacitySlider.setAttribute('aria-disabled', 'true');
      toggleLabel.style.fontStyle = 'italic';
      opacitySummary.style.fontStyle = 'italic';
    }

    return fieldset;
  }
}

