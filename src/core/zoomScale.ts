/**
 * MapML zoom ↔ MapLibre zoom.
 *
 * A MapML zoom level `z` names a resolution in its projection's tile
 * matrix (`M[projection].options.resolutions[z]` in MapML.js). MapLibre's
 * zoom `m` is defined against a 512 px world square instead, so the two
 * only agree on scale through the projection:
 *
 *     m(z) = log2(extentAtZoom0 / (512 · resolutions[z]))
 *
 * For OSMTILE the world square is one 256 px MapML tile wide
 * (`extentAtZoom0 = 256 · resolutions[0]`), so `m = z − 1`. Everything
 * that hands a zoom to MapLibre or reads one back goes through these
 * functions, so `<mapml-viewer zoom="N">` draws at the scale MapML.js
 * draws zoom N (and requests the same 256 px tile zoom, since MapLibre
 * covers zoom `m` with 256 px tiles of zoom `m + 1`).
 *
 * Power-of-two pyramids use an exact integer offset rather than the log
 * formula: published resolution tables are rounded (OSMTILE's
 * `156543.0339`), and a log of a rounded ratio lands a hair below the
 * integer, which the viewer's truncating `zoom` setter would turn into
 * the level below.
 */
import type { MapmlProjection } from './projection';

/** `m − z` for the projections whose levels halve exactly. */
const MAPLIBRE_ZOOM_OFFSET: Record<MapmlProjection, number> = {
  OSMTILE: -1,
  // The deprecated `GLOBE` alias draws the same Web Mercator tiles.
  GLOBE: -1
};

/** The MapLibre zoom that shows MapML zoom `z` at MapML.js's scale. */
export function toMapLibreZoom(projection: MapmlProjection, z: number): number {
  return z + MAPLIBRE_ZOOM_OFFSET[projection];
}

/**
 * {@link toMapLibreZoom} as a MapLibre expression over `zoom`, for
 * filters that compare a feature's MapML `min` / `max` with the
 * camera's `["zoom"]`.
 */
export function toMapLibreZoomExpression(
  projection: MapmlProjection,
  zoom: unknown[]
): unknown[] {
  return ['+', zoom, MAPLIBRE_ZOOM_OFFSET[projection]];
}

/**
 * The whole MapML zoom level a fractional one is at — the zoom MapML.js
 * would report. Leaflet snaps to whole levels; MapLibre's zoom is
 * continuous, and MapLibre also raises it until the world fills the
 * viewport (a 600 px map at zoom 1 sits at 1.23), so zoom-range checks
 * and the reflected `zoom` use the level below. The tolerance keeps a
 * computed 2.9999999998 at 3.
 */
export function wholeMapmlZoom(zoom: number): number {
  return Math.floor(zoom + 1e-6);
}

/** The MapML zoom shown at MapLibre zoom `m` (fractional between levels). */
export function toMapmlZoom(projection: MapmlProjection, m: number): number {
  return m - MAPLIBRE_ZOOM_OFFSET[projection];
}
