/**
 * The MapML projection names a `<mapml-viewer projection>` accepts.
 *
 * MapML.js defines `OSMTILE`, `WGS84`, `CBMTILE` and `APSTILE`
 * (`src/mapml/GlobalM.js`); the port draws each of them: OSMTILE as
 * MapLibre's built-in `mercator`, the others as projections registered
 * with MapLibre's `addProjection` (see `renderer/maplibreProjection.ts`).
 * `GLOBE` is the port's deprecated alias of OSMTILE drawn on the globe;
 * the viewer folds it into `view="globe"`.
 *
 * Any other name is undefined: the viewer warns and falls back to
 * OSMTILE (`M.FALLBACK_PROJECTION`).
 */

/** Projections the viewer accepts. */
export const MAPML_PROJECTIONS = ['OSMTILE', 'WGS84', 'CBMTILE', 'APSTILE', 'GLOBE'] as const;

export type MapmlProjection = (typeof MAPML_PROJECTIONS)[number];

export function isMapmlProjection(value: string): value is MapmlProjection {
  return (MAPML_PROJECTIONS as readonly string[]).includes(value);
}

/**
 * Whether `projection` is drawn in Web Mercator — the only projection
 * MapLibre's globe can draw (OSMTILE and its `GLOBE` alias).
 */
export function isWebMercatorProjection(projection: string): boolean {
  return projection === 'OSMTILE' || projection === 'GLOBE';
}
