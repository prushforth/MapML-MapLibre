/**
 * Pure model for `<map-feature>` geometry: parsing `<map-coordinates>` text
 * into typed shapes, and converting those shapes to GeoJSON (WGS84 lon/lat)
 * or to a PCRS bounding box.
 *
 * The renderer consumes only GeoJSON in GCRS (`[lon, lat]`), because that's
 * what MapLibre expects for a `geojson` source. The PCRS bbox is used by
 * `<map-feature>.extent` and by the owning `<map-layer>` to union in
 * feature-derived bounds when computing its own extent — matching MapML.js
 * where `MapFeatureLayer` contributes to `<map-layer>.extent` via
 * `_calculateBounds()`.
 *
 * v1 support:
 *   - Coordinate systems: `gcrs` and `pcrs` (OSMTILE Web Mercator).
 *   - Geometry types: `<map-point>`, `<map-linestring>`, `<map-polygon>`.
 *
 * Deliberately out of scope for v1: `tcrs` / `tilematrix` geometry (require
 * per-feature zoom pinning), `<map-multipoint>` / `<map-multilinestring>`
 * / `<map-multipolygon>` / `<map-geometrycollection>`, and inner polygon
 * rings (holes).
 */

import {
  osmtileGcrsToPcrs,
  osmtilePcrsToGcrs,
  type PcrsBounds
} from './crs';
import type { MapmlProjection } from './projection';

/** Coordinate systems supported by `<map-feature>` geometry in v1. */
export type FeatureCS = 'gcrs' | 'pcrs';

export interface FeaturePointShape {
  kind: 'Point';
  coordinates: [number, number];
}

export interface FeatureLineStringShape {
  kind: 'LineString';
  coordinates: [number, number][];
}

export interface FeaturePolygonShape {
  kind: 'Polygon';
  /** One outer ring; inner rings (holes) are not yet supported. */
  coordinates: [number, number][][];
}

export type FeatureShape =
  | FeaturePointShape
  | FeatureLineStringShape
  | FeaturePolygonShape;

/**
 * Normalise an author-supplied `cs` string. Returns `null` for unknown
 * values (`tcrs`, `tilematrix`, misspellings) so the caller can fall
 * back to a `<map-meta name="cs">` or the ultimate `gcrs` default,
 * matching MapML.js's `_getFallbackCS()`.
 */
export function parseGeometryCS(raw: string | null | undefined): FeatureCS | null {
  if (raw === null || raw === undefined) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'gcrs' || v === 'pcrs') return v;
  return null;
}

/**
 * Parse the text content of a `<map-coordinates>` element into a flat
 * `[x, y, x, y, …]` list of finite numbers. MapML.js's rules apply:
 * inline markup (e.g. `<map-span>` annotations) is stripped, and any
 * combination of whitespace and commas separates values.
 */
export function parseCoordinatesText(text: string): number[] {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/[,\r\n\t]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((s) => s !== '')
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

function pairs(flat: readonly number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    out.push([flat[i]!, flat[i + 1]!]);
  }
  return out;
}

/**
 * Walk the children of a `<map-geometry>` element and produce the list
 * of typed {@link FeatureShape}s it contains. Recognised element names:
 * `<map-point>`, `<map-linestring>`, `<map-polygon>`. All other children
 * are ignored (with no warning — the author may legitimately have
 * commented-out or unsupported multi-* geometry mixed in).
 */
export function shapesFromGeometry(geometry: Element): FeatureShape[] {
  const out: FeatureShape[] = [];
  for (const shape of Array.from(geometry.children)) {
    const tag = shape.tagName.toLowerCase();
    const flat: number[] = [];
    for (const c of shape.querySelectorAll('map-coordinates')) {
      flat.push(...parseCoordinatesText(c.textContent ?? ''));
    }
    if (flat.length < 2) continue;
    if (tag === 'map-point') {
      out.push({ kind: 'Point', coordinates: [flat[0]!, flat[1]!] });
    } else if (tag === 'map-linestring') {
      if (flat.length < 4) continue;
      out.push({ kind: 'LineString', coordinates: pairs(flat) });
    } else if (tag === 'map-polygon') {
      if (flat.length < 6) continue;
      const ring = pairs(flat);
      // Close ring per GeoJSON spec if the author left it open.
      const first = ring[0]!;
      const last = ring[ring.length - 1]!;
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
      out.push({ kind: 'Polygon', coordinates: [ring] });
    }
  }
  return out;
}

/**
 * Convert a source-CS pair to GCRS `[lon, lat]`. For `pcrs`, only
 * OSMTILE / GLOBE are supported today; other projections return the
 * PCRS pair unchanged (the caller has already warned via
 * `warnIfBadProjection`, and the numeric output is at worst visibly wrong,
 * not corrupting).
 */
function toGcrsPoint(
  x: number,
  y: number,
  cs: FeatureCS,
  projection: MapmlProjection
): [number, number] {
  if (cs === 'gcrs') return [x, y];
  // OSMTILE and GLOBE both use the Web Mercator tile pyramid; any
  // future projection lands its own PCRS transform here.
  void projection;
  return osmtilePcrsToGcrs(x, y);
}

/**
 * Convert typed shapes to GeoJSON `Feature`s in GCRS (WGS84 lon/lat).
 * The `properties` argument is copied verbatim onto every emitted
 * feature (typically `{ caption }` from `<map-featurecaption>`).
 */
export function shapesToGeoJson(
  shapes: readonly FeatureShape[],
  cs: FeatureCS,
  projection: MapmlProjection,
  properties: Record<string, unknown> = {}
): GeoJSON.Feature[] {
  const out: GeoJSON.Feature[] = [];
  for (const s of shapes) {
    if (s.kind === 'Point') {
      const [x, y] = s.coordinates;
      out.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: toGcrsPoint(x, y, cs, projection) },
        properties: { ...properties }
      });
    } else if (s.kind === 'LineString') {
      out.push({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: s.coordinates.map(([x, y]) => toGcrsPoint(x, y, cs, projection))
        },
        properties: { ...properties }
      });
    } else {
      out.push({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: s.coordinates.map((ring) =>
            ring.map(([x, y]) => toGcrsPoint(x, y, cs, projection))
          )
        },
        properties: { ...properties }
      });
    }
  }
  return out;
}

/**
 * Compute the PCRS bounding box that covers every coordinate in the
 * given shapes. Returns `null` when no coordinates were seen. For
 * `gcrs` inputs the PCRS box is derived by projecting each vertex; for
 * `pcrs` inputs the box is the min/max of the raw values.
 *
 * The result mirrors the shape MapML.js's `<map-feature>.extent`
 * ultimately produces via `Util.boundsToPCRSBounds` +
 * `Util._convertAndFormatPCRS`.
 */
export function shapesToPcrsBounds(
  shapes: readonly FeatureShape[],
  cs: FeatureCS,
  projection: MapmlProjection
): PcrsBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (x: number, y: number): void => {
    let px: number;
    let py: number;
    if (cs === 'gcrs') {
      [px, py] = osmtileGcrsToPcrs(x, y);
    } else {
      // OSMTILE / GLOBE PCRS is native meters; no per-projection
      // dispatch needed until non-Mercator projections land.
      void projection;
      px = x;
      py = y;
    }
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  };
  for (const s of shapes) {
    if (s.kind === 'Point') {
      const [x, y] = s.coordinates;
      visit(x, y);
    } else if (s.kind === 'LineString') {
      for (const [x, y] of s.coordinates) visit(x, y);
    } else {
      for (const ring of s.coordinates) for (const [x, y] of ring) visit(x, y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: [minX, minY], max: [maxX, maxY] };
}
