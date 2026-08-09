/**
 * Stylesheet for the {@link FeatureIndexControl} top-right button.
 *
 * Sizes the button + inner icon span to match the rest of our controls
 * (40×40 with a 24px glyph, per `viewControl.css` / `staticControl.css`).
 *
 * Icon is Material Symbols `campaign` (megaphone), Apache-2.0 licensed
 * (https://fonts.google.com/icons), inlined as a URL-encoded `data:`
 * background-image so no asset ships separately and it renders identically
 * on every platform. Authors can override `.mapml-feature-index-button-icon`
 * with their own `background-image`.
 */

// Material Symbols `campaign` (megaphone).
const CAMPAIGN_SVG_URL =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 -960 960 960' fill='%231f1f1f'%3E%3Cpath d='M720-440v-80h160v80H720Zm48 280-128-96 48-64 128 96-48 64Zm-80-480-48-64 128-96 48 64-128 96ZM200-200v-160h-40q-33 0-56.5-23.5T80-440v-80q0-33 23.5-56.5T160-600h160l200-120v480L320-360h-40v160h-80Zm240-182v-196l-98 58H160v80h182l98 58Zm120 36v-268q27 24 43.5 58.5T620-480q0 41-16.5 75.5T560-346ZM300-480Z'/%3E%3C/svg%3E\")";

export const featureIndexControlCss = /* css */ `
.mapml-feature-index-button button.mapml-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  color: #333;
}

.mapml-feature-index-button .mapml-feature-index-button-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  /* Real icon comes from background-image; hide any residual text node. */
  font-size: 0;
  background-position: center;
  background-repeat: no-repeat;
  background-size: 24px 24px;
  background-image: ${CAMPAIGN_SVG_URL};
}
`;
