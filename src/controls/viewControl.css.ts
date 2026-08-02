/**
 * Stylesheet for the {@link ViewControl} top-right toggle button.
 *
 * Sizes the button + inner icon span to match the rest of our controls
 * (40×40 with a 30px glyph, per `iconOverrides.css` / `reloadButton.css`).
 * The per-state `.mapml-view-icon-*` hooks are left empty so authors can
 * drop in real icons via `background-image` (set `font-size: 0` to hide
 * the placeholder glyph).
 */
export const viewControlCss = /* css */ `
.mapml-view-button button.mapml-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  color: #333;
}

.mapml-view-button .mapml-view-button-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 24px;
  line-height: 1;
  background-position: center;
  background-repeat: no-repeat;
  background-size: 24px 24px;
}
`;
