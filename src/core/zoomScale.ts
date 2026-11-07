/**
 * MapML zoom ↔ MapLibre zoom, and the quad tile grid MapLibre draws a
 * MapML CRS in.
 *
 * A MapML zoom level `z` names a resolution in its projection's tile
 * matrix (`M[projection].options.resolutions[z]` in MapML.js). MapLibre's
 * zoom `m` is defined against a 512 px world square instead, so the two
 * only agree on scale through the projection:
 *
 *     m(z) = log2(extentAtZoom0 / (512 · resolution(z)))
 *
 * where `extentAtZoom0` is the side of MapLibre's zoom-0 tile in CRS
 * units. For OSMTILE (MapLibre's own mercator) the world square is one
 * 256 px MapML tile wide, so `m = z − 1`, and MapLibre covers zoom `m`
 * with 256 px tiles of zoom `m + 1` — the MapML tile zoom.
 *
 * Other CRSs are registered with MapLibre's `addProjection`, whose tile
 * grid is a square power-of-two quad tree: tile 0/0/0 of side
 * `extentAtZoom0` with its top-left at `origin`. {@link quadGrid} lays
 * that square over the MapML tile matrix: same origin, side
 * `tileSize · resolutions[0] · 2^k` for the smallest `k` that covers the
 * CRS bounds. When the CRS's levels halve exactly (WGS84, APSTILE) MapML
 * tile z/x/y is MapLibre quad tile (z+k)/x/y; otherwise (CBMTILE, whose
 * levels are cartographic scales) MapLibre's tiles are resampled from
 * MapML's.
 *
 * Power-of-two pyramids use an exact integer offset rather than the log
 * formula: published resolution tables are rounded (OSMTILE's
 * `156543.0339`), and a log of a rounded ratio lands a hair below the
 * integer, which the viewer's truncating `zoom` setter would turn into
 * the level below.
 */
import { tiledCrs, type TiledCrs } from './projections';

/** A projection name these functions accept (see `crs.ts` `AnyProjection`). */
type Projection = string;

/** MapLibre's world square is 512 px wide at zoom 0. */
const MAPLIBRE_WORLD_SIZE = 512;

export interface QuadGrid {
  /** The MapML CRS name (GLOBE resolves to OSMTILE). */
  crs: string;
  /** Top-left of MapLibre tile 0/0/0, in CRS units. */
  origin: [number, number];
  /** Side of MapLibre tile 0/0/0, in CRS units. */
  extentAtZoom0: number;
  /** Whether every level halves the last: MapML tiles are MapLibre's. */
  native: boolean;
  /** MapLibre quad tile zoom − MapML tile zoom, for a native grid. */
  k: number;
  /** MapLibre zoom − MapML zoom, for a native grid. */
  zoomOffset: number;
}

function isPowerOfTwoPyramid(resolutions: readonly number[]): boolean {
  return resolutions.every(
    (r, i) => i === 0 || Math.abs(resolutions[i - 1]! / r - 2) < 1e-6
  );
}

const grids = new Map<string, QuadGrid>();

/** The MapLibre quad tile grid for a MapML CRS. */
export function quadGrid(projection: Projection): QuadGrid {
  const crs = tiledCrs(projection);
  const cached = grids.get(crs.name);
  if (cached) return cached;
  const grid = computeQuadGrid(crs);
  grids.set(crs.name, grid);
  return grid;
}

function computeQuadGrid(crs: TiledCrs): QuadGrid {
  const [ox, oy] = crs.origin;
  const need = Math.max(crs.bounds.max[0] - ox, oy - crs.bounds.min[1]);
  const base = crs.tileSize * crs.resolutions[0]!;
  let k = 0;
  while (base * 2 ** k < need * (1 - 1e-9)) k++;
  const extentAtZoom0 = base * 2 ** k;
  const native = isPowerOfTwoPyramid(crs.resolutions);
  return {
    crs: crs.name,
    origin: [ox, oy],
    extentAtZoom0,
    native,
    k,
    // m(z) = log2(base · 2^k / (512 · res0 / 2^z)) = z + k + log2(tileSize / 512)
    zoomOffset: native ? k + Math.log2(crs.tileSize / MAPLIBRE_WORLD_SIZE) : NaN
  };
}

/**
 * MapLibre's quad tile zoom minus MapML's tile zoom (`k`) where MapML's
 * tiles are MapLibre's (OSMTILE and APSTILE 0, WGS84 1: quad tile
 * `(z + k)/x/y` is MapML tile `z/x/y`, same PCRS box), or `null` where
 * they aren't (CBMTILE).
 */
export function tileZoomOffset(projection: Projection): number | null {
  const grid = quadGrid(projection);
  return grid.native ? grid.k : null;
}

/** The MapLibre zoom that shows MapML zoom `z` at MapML.js's scale. */
export function toMapLibreZoom(projection: Projection, z: number): number {
  const grid = quadGrid(projection);
  if (grid.native) return z + grid.zoomOffset;
  // Proj4Leaflet interpolates fractional zooms linearly in scale.
  const scale = tiledCrs(projection).scale(z);
  return Math.log2((grid.extentAtZoom0 * scale) / MAPLIBRE_WORLD_SIZE);
}

/**
 * {@link toMapLibreZoom} as a MapLibre expression over `zoom`, for
 * filters that compare a feature's MapML `min` / `max` with the
 * camera's `["zoom"]`. Exact at whole MapML levels.
 */
export function toMapLibreZoomExpression(
  projection: Projection,
  zoom: unknown[]
): unknown[] {
  const grid = quadGrid(projection);
  if (grid.native) return ['+', zoom, grid.zoomOffset];
  const stops: number[] = [];
  tiledCrs(projection).resolutions.forEach((_, z) => {
    stops.push(z, toMapLibreZoom(projection, z));
  });
  return ['interpolate', ['linear'], zoom, ...stops];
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

/** The CRS units per pixel MapLibre draws at its zoom `m`. */
export function mapLibreResolution(projection: Projection, m: number): number {
  return quadGrid(projection).extentAtZoom0 / (MAPLIBRE_WORLD_SIZE * 2 ** m);
}

/**
 * The uniform MapLibre `zoomSnap` that lands on whole MapML levels, or 0
 * when none does. Leaflet's default `zoomSnap: 1` keeps MapML.js on whole
 * levels; where MapML zoom = MapLibre zoom + an integer (OSMTILE,
 * WGS84, APSTILE) MapLibre's own `zoomSnap: 1` does the same. CBMTILE's
 * levels are cartographic scales, unevenly spaced on MapLibre's scale,
 * so it is snapped through {@link snapMapLibreZoom} instead.
 */
export function mapLibreZoomSnap(projection: Projection): number {
  const grid = quadGrid(projection);
  return grid.native && Number.isInteger(grid.zoomOffset) ? 1 : 0;
}

/** Tolerance for "already on a whole MapML level". */
const LEVEL_EPSILON = 1e-6;

/** Whether MapLibre zoom `m` shows a whole MapML level. */
export function isWholeMapmlLevel(projection: Projection, m: number): boolean {
  const z = toMapmlZoom(projection, m);
  return Math.abs(z - Math.round(z)) < LEVEL_EPSILON;
}

/**
 * MapLibre zoom `m` moved onto a whole MapML level — the zoom Leaflet's
 * `zoomSnap: 1` would land on. With no `direction` the nearest level
 * (`_limitZoom`); a positive one snaps up and a negative one down, as
 * MapLibre's `evaluateZoomSnap` does for a zoom-in / zoom-out
 * (`fitBounds` snaps down so the bounds fit, as Leaflet's
 * `getBoundsZoom`).
 */
export function snapMapLibreZoom(
  projection: Projection,
  m: number,
  direction = 0
): number {
  const z = toMapmlZoom(projection, m);
  const level =
    direction > 0
      ? Math.ceil(z - LEVEL_EPSILON)
      : direction < 0
        ? Math.floor(z + LEVEL_EPSILON)
        : Math.round(z);
  return toMapLibreZoom(projection, level);
}

/** The MapML zoom shown at MapLibre zoom `m` (fractional between levels). */
export function toMapmlZoom(projection: Projection, m: number): number {
  const grid = quadGrid(projection);
  if (grid.native) return m - grid.zoomOffset;
  const crs = tiledCrs(projection);
  const scale = (MAPLIBRE_WORLD_SIZE * 2 ** m) / grid.extentAtZoom0;
  const z = crs.zoom(scale);
  // Past either end of the table, extrapolate one level's worth.
  if (z === -Infinity) return Math.log2(scale / crs.scale(0));
  if (z === Infinity) {
    const last = crs.resolutions.length - 1;
    return last + Math.log2(scale / crs.scale(last));
  }
  return z;
}
