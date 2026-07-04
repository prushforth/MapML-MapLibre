/**
 * Stylesheet for the `<map-feature>` click-popup content built by
 * {@link MapLibreRenderer.#buildFeatureContentDom}.
 *
 * The renderer owns the entire popup content DOM (heading, properties
 * wrapper, zoom-link, divider, nav bar), so we ship a base stylesheet
 * with sensible typography + layout defaults. Everything is
 * unopinionated (no `!important`) so page-level stylesheets can
 * override any rule — matches MapML.js's `mapml.css` policy of
 * shipping cosmetics but not enforcing them.
 *
 * Popups live inside the viewer's shadow root (MapLibre appends them
 * to the map container, which is a child of `<mapml-viewer>`'s
 * `.container`), so this stylesheet is scoped to that shadow root and
 * doesn't leak into the host page.
 *
 * Structural rules that MUST survive across popup shapes:
 *
 *   - `<hr class="mapml-popup-divider">` renders as a visible horizontal
 *     rule between the properties body and the feature-nav bar. Native
 *     `<hr>` is a `block` element with `overflow: hidden` in some UAs
 *     and inherits the popup's white background, which makes it
 *     invisible — hence the explicit border + margins here.
 *   - `<nav class="mapml-focus-buttons">` lays its five children
 *     (four buttons + one `<p>` counter) into a single centred row
 *     with a small gap. Without this rule the counter's `<p>` is a
 *     block element and the buttons wrap to three lines
 *     (button-button / counter / button-button).
 */
export const featurePopupCss = /* css */ `
.maplibregl-popup.mapml-feature-content-popup .maplibregl-popup-content {
  /* Keep MapLibre's default padding, but ensure our block elements
     don't collapse each other's margins into a jumbled stack. */
  padding: 10px 12px;
}

.mapml-popup-content > * + * {
  margin-top: 0.25rem;
}

/*
 * Author-facing typography defaults for the popup body. These target
 * the DOM {@link MapLibreRenderer.#buildFeatureContentDom} emits:
 * an \`<h3>\` heading with the feature caption, a
 * \`.mapml-popup-properties\` wrapper holding the author's
 * \`<map-properties>\` innerHTML verbatim, and an \`.mapml-zoom-link\`
 * anchor. All rules are unopinionated (no !important) so page-level
 * stylesheets can override any of them.
 */
.mapml-popup-content h3 {
  margin: 0 0 0.25rem;
  font-size: 1rem;
}

.mapml-popup-content .mapml-popup-properties {
  margin: 0 0 0.25rem;
  font-size: 0.9rem;
}

.mapml-popup-content .mapml-popup-properties table {
  border-collapse: collapse;
}

.mapml-popup-content .mapml-popup-properties th,
.mapml-popup-content .mapml-popup-properties td {
  border: 1px solid #ccc;
  padding: 2px 6px;
  text-align: left;
}

.mapml-popup-content .mapml-zoom-link {
  display: inline-block;
  margin-top: 0.25rem;
}

.mapml-popup-content .mapml-popup-divider {
  border: 0;
  border-top: 1px solid #ccc;
  margin: 0.5rem 0 0.25rem;
  width: 100%;
}

.mapml-popup-content nav.mapml-focus-buttons {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  /* Cancel the sibling-spacing rule above — the divider already sits
     immediately before the nav, so we don't need extra top margin. */
  margin-top: 0;
}

.mapml-popup-content nav.mapml-focus-buttons .mapml-popup-button {
  /* Small square buttons matching the arrow-glyph aspect ratio. */
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid #ccc;
  border-radius: 3px;
  background: #f7f7f7;
  color: #333;
  font: inherit;
  line-height: 1;
  cursor: pointer;
}

.mapml-popup-content nav.mapml-focus-buttons .mapml-popup-button:hover:not([disabled]) {
  background: #ececec;
}

.mapml-popup-content nav.mapml-focus-buttons .mapml-popup-button:disabled {
  color: #bbb;
  cursor: default;
}

.mapml-popup-content nav.mapml-focus-buttons .mapml-feature-count {
  /* Kill the browser default \`p\` block margin so the counter sits on
     the same baseline as the buttons instead of wrapping to its own
     row. Small horizontal padding keeps it visually separated. */
  margin: 0;
  padding: 0 4px;
  font-variant-numeric: tabular-nums;
  color: #555;
  min-width: 3ch;
  text-align: center;
}
`;
