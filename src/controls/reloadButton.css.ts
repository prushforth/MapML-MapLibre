/**
 * Stylesheet for the {@link ReloadButton} top-left control.
 *
 * MapLibre's default `.maplibregl-ctrl-group button` is a 29×29 px block
 * with no font size set on it, which makes the inherited `↺` glyph
 * render small and off-centre. These rules flex-centre the inner span
 * and bump the glyph size to match MapML.js's `.mapml-reload-button`
 * (44×44 button, 34px glyph — see MapML.js/src/mapml.css line 107).
 */
export const reloadButtonCss = /* css */ `
.mapml-reload-button button.mapml-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  color: #333;
}

.mapml-reload-button .mapml-reload-button-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 34px;
  font-weight: 700;
  line-height: 1;
}

.mapml-reload-button button.mapml-button[aria-disabled='true'],
.mapml-reload-button button.mapml-button:disabled {
  color: #bbb;
  cursor: default;
}
`;
