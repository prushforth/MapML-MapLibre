/**
 * Layer-control stylesheet for the MapML-MapLibre LayerControl.
 *
 * Ported subset of `MapML.js/src/mapml.css` with the rules that are
 * MapML.js-specific (i.e. not provided by Leaflet's stylesheet). The
 * selectors are kept identical so authors familiar with MapML.js can
 * still target the same classes:
 *
 *   .mapml-layer-control                — the IControl container
 *   .leaflet-control-layers-toggle      — the collapsed pill icon
 *   .leaflet-control-layers-expanded    — modifier on the container
 *   .leaflet-control-layers-list        — list wrapper
 *   .mapml-layer-item                   — per-`<map-layer>` fieldset
 *   .mapml-layer-extent                 — per-`<map-extent>` fieldset
 *   .mapml-layer-grouped-extents        — wrapper of extent fieldsets
 *   .mapml-layer-item-properties        — name + controls row
 *   .mapml-layer-item-toggle            — checkbox + name label
 *   .mapml-layer-item-name              — layer name span
 *   .mapml-extent-item-name             — extent name span
 *   .mapml-layer-item-controls          — remove + settings button group
 *   .mapml-layer-item-remove-control    — remove button
 *   .mapml-layer-item-settings-control  — settings (gear) button
 *   .mapml-layer-item-settings          — collapsible settings panel
 *   .mapml-layer-item-opacity, .mapml-layer-item-details — opacity <details>
 *   .mapml-control-layers               — generic <details> in a settings panel
 *   .mapml-button                       — generic seamless button
 *   .mapml-button-icon                  — non-interactive icon wrapper
 *
 * Rules that depend on `.leaflet-container` ancestry have been replaced
 * with `.mapml-layer-control` ancestry, and Leaflet bar styles have been
 * inlined where they would otherwise be missing (we don't ship leaflet.css).
 */
export const layerControlCss = /* css */ `
.mapml-layer-control {
  color: #333;
  background-color: #fff;
  border: 1px solid #e3e3e3;
  border-radius: 4px;
  box-shadow: rgb(0 0 0 / 30%) 0px 1px 4px -1px;
}

.mapml-layer-control:not(.leaflet-control-layers-expanded)
  .leaflet-control-layers-list {
  display: none;
}

.mapml-layer-control.leaflet-control-layers-expanded
  .leaflet-control-layers-toggle {
  display: none;
}

.mapml-layer-control .leaflet-control-layers-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  color: #333;
  text-decoration: none;
}

.mapml-layer-control.leaflet-control-layers-expanded {
  padding: 6px 10px 6px 6px;
}

.mapml-layer-control .leaflet-control-layers-list {
  padding: 0;
  min-width: 180px;
}

/* Per-layer / per-extent fieldsets */

.mapml-layer-item,
.mapml-layer-item * {
  box-sizing: border-box;
}

.mapml-layer-item,
.mapml-layer-grouped-extents,
.mapml-layer-extent {
  background-color: #fff;
  border: 1px solid #fff;
  margin: 0;
  padding: 0;
  min-height: 44px;
}

.mapml-layer-item:not(:last-of-type) {
  border-bottom: 1px solid #e3e3e3;
}

.mapml-layer-item-properties {
  align-items: center;
  display: flex;
  justify-content: space-between;
  padding-inline-start: 0.5rem;
}

.mapml-layer-item-controls {
  margin-inline-start: auto;
  align-items: center;
  display: flex;
  justify-content: center;
}

.mapml-layer-item-remove-control,
.mapml-layer-item-settings-control {
  align-items: center;
  display: flex;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  height: 44px;
  width: 44px;
}

.mapml-layer-item-controls button span {
  font-size: large;
  font-weight: 900;
  vertical-align: middle;
}

.mapml-layer-item-controls button svg {
  vertical-align: text-bottom;
}

label.mapml-layer-item-toggle {
  display: inline-flex;
  align-items: center;
  width: 100%;
  min-height: 44px;
  cursor: pointer;
}

.mapml-layer-item-name,
.mapml-extent-item-name {
  word-break: break-word;
  padding-block-start: 0.25rem;
  padding-block-end: 0.25rem;
  padding-inline-start: 0.25rem;
  padding-inline-end: 1rem;
}

.mapml-layer-item-name a {
  color: revert;
}

/* Generic seamless button */
.mapml-button {
  background-color: transparent;
  border: none;
  border-radius: 0;
  color: inherit;
  font: inherit;
  line-height: inherit;
  margin: 0;
  padding: 0;
  overflow: hidden;
  text-align: inherit;
  text-transform: none;
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  cursor: pointer;
}

button.mapml-button:disabled,
.mapml-button[aria-disabled='true'] {
  color: #bbb;
}

.mapml-button-icon {
  pointer-events: none;
}

.mapml-button-icon svg {
  fill: currentColor;
}

/* Collapsible settings panel */

.mapml-layer-item-settings > * {
  display: block;
  padding-block-start: 0.25rem;
  padding-block-end: 0.25rem;
  padding-inline-start: 2rem;
  padding-inline-end: 1rem;
}

.mapml-control-layers > :not(summary) {
  display: block;
  margin-block-start: 5px;
  margin-inline-start: 15px;
  width: calc(100% - 15px);
}

.mapml-layer-item-settings summary {
  cursor: pointer;
  -webkit-user-select: none;
  -moz-user-select: none;
  -ms-user-select: none;
  user-select: none;
}

.mapml-layer-item-settings .mapml-control-layers summary label {
  pointer-events: none !important;
}

/* Extents inside settings */

.mapml-layer-item-settings .mapml-layer-extent {
  padding-inline-start: 1.8rem;
}

.mapml-layer-item-settings .mapml-layer-extent .mapml-layer-item-properties {
  padding-inline-start: 0;
}

.mapml-layer-item-settings .mapml-layer-extent .mapml-layer-item-details {
  padding-inline-start: 1.6rem;
}

/* Drag-reorder visual cue (drag behaviour itself not yet ported) */
.mapml-draggable,
.mapml-draggable * {
  cursor: row-resize;
}

/* Disabled extents show their name in italic */
.leaflet-control-layers-overlays fieldset:disabled span.mapml-layer-item-name {
  font-style: italic;
}

[hidden] {
  display: none !important;
}
`;
