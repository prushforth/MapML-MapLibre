/**
 * MapML.js-parity overrides for MapLibre's built-in control icons.
 *
 * MapLibre paints its zoom + fullscreen buttons as SVG background-images
 * on the `.maplibregl-ctrl-icon` span inside each button. MapML.js
 * (Leaflet) uses:
 *
 *   - text glyphs `+` / `−` for the zoom in / out buttons, and
 *   - a distinctive fold-corner arrow sprite for enter / exit fullscreen
 *     (26 × 52 sprite in `src/mapml.css`, `.leaflet-control-fullscreen a`).
 *
 * These rules substitute MapML.js's assets in for MapLibre's defaults so
 * the visual identity carries over. Selectors are scoped through
 * `.maplibregl-ctrl` to avoid colliding with any non-control button that
 * might live under the viewer's shadow root.
 *
 * NOTE: MapLibre's `FullscreenControl` swaps the button's own class name
 * between `.maplibregl-ctrl-fullscreen` (enter) and `.maplibregl-ctrl-shrink`
 * (exit) — it does NOT keep the button and toggle a state class. So we
 * paint the same sprite on both classes, choosing the frame via
 * `background-position`.
 */

/**
 * MapML.js's fullscreen sprite, verbatim from
 * `MapML.js/src/mapml.css` (`.leaflet-control-fullscreen a`). The
 * artwork is 26 × 52: rows 0..25 are the "enter" state (arrows folding
 * outward), rows 26..51 are the "exit" state (arrows folding inward).
 * MapML.js up-scales it to 38 × 76 via `background-size` and positions
 * at `3px 3px` (enter) / `3px -35px` (exit).
 */
const FULLSCREEN_SPRITE_URL =
  // eslint-disable-next-line @typescript-eslint/quotes -- data URI must stay one string
  "url(\"data:image/svg+xml,%0A%3Csvg width='26' height='52' xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink'%3E%3Cg transform='translate(0 -1000.4)'%3E%3Cuse transform='translate(0 26)' width='100%25' height='100%25' xlink:href='%23a'/%3E%3Cuse transform='translate(0 26)' width='100%25' height='100%25' xlink:href='%23b'/%3E%3Cuse transform='translate(0 26)' width='100%25' height='100%25' xlink:href='%23c'/%3E%3Cuse transform='translate(0 26)' width='100%25' height='100%25' xlink:href='%23d'/%3E%3Cpath id='a' transform='translate(0 1000.4)' d='M5 15v6h6v-2H7v-4z' color='%23000' fill='%23000'/%3E%3Cpath id='b' transform='translate(0 1000.4)' d='M21 15v6h-6v-2h4v-4z' color='%23000' fill='%23000'/%3E%3Cpath d='M10 1037.4v4l1 1h4l1-1v-4l-1-1h-4z' color='%23000' fill='%23000'/%3E%3Cpath id='d' d='M5 1011.4v-6h6v2H7v4z' color='%23000' fill='%23000'/%3E%3Cpath id='c' d='M21 1011.4v-6h-6v2h4v4z' color='%23000' fill='%23000'/%3E%3C/g%3E%3C/svg%3E\")";

export const iconOverridesCss = /* css */ `
/* Zoom in / out: replace MapLibre's plus/minus SVG background on the
   icon span with MapML.js-parity text glyphs. Content goes through the
   span's own ::before so the button's default flex-centering (from
   MapLibre) keeps the glyph optically centred. */
.maplibregl-ctrl-group button.maplibregl-ctrl-zoom-in .maplibregl-ctrl-icon,
.maplibregl-ctrl-group button.maplibregl-ctrl-zoom-out .maplibregl-ctrl-icon {
  background-image: none;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: 'Lucida Console', Monaco, monospace;
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  color: #333;
}
.maplibregl-ctrl-group button.maplibregl-ctrl-zoom-in .maplibregl-ctrl-icon::before {
  content: '+';
}
.maplibregl-ctrl-group button.maplibregl-ctrl-zoom-out .maplibregl-ctrl-icon::before {
  content: '\\2212'; /* U+2212 MINUS SIGN — matches Leaflet's default glyph */
}

/* Fullscreen enter / exit: MapML.js's sprite. MapLibre swaps the button
   class between .maplibregl-ctrl-fullscreen (enter) and
   .maplibregl-ctrl-shrink (exit), so we set the same sprite on both and
   choose which half via background-position.

   Sizing: the native sprite is 26 x 52 (two 26 x 26 frames stacked).
   We stretch it to 100% wide, 200% tall so each frame fills the icon
   span exactly, matching MapLibre's other icons which also fill the
   span. Enter frame lives at 'center 0%'; exit at 'center 100%'. */
.maplibregl-ctrl-group button.maplibregl-ctrl-fullscreen .maplibregl-ctrl-icon,
.maplibregl-ctrl-group button.maplibregl-ctrl-shrink .maplibregl-ctrl-icon {
  background-image: ${FULLSCREEN_SPRITE_URL};
  background-repeat: no-repeat;
  background-size: 100% 200%;
}
.maplibregl-ctrl-group button.maplibregl-ctrl-fullscreen .maplibregl-ctrl-icon {
  background-position: center 0%;
}
.maplibregl-ctrl-group button.maplibregl-ctrl-shrink .maplibregl-ctrl-icon {
  background-position: center 100%;
}
`;
