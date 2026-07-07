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
 *   - Geometry types: `<map-point>`, `<map-linestring>`, `<map-polygon>`,
 *     `<map-multipoint>`, `<map-multilinestring>`, `<map-multipolygon>`.
 *   - Inner rings (holes) on polygons — each `<map-coordinates>` after
 *     the first inside a `<map-polygon>` becomes a hole ring.
 *
 * Deliberately out of scope: `<map-geometrycollection>` — deferred.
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
  /**
   * Ring array in GeoJSON order: `coordinates[0]` is the outer ring,
   * `coordinates[1..]` are inner rings (holes). Each ring is closed
   * (its first and last coordinate are identical).
   */
  coordinates: [number, number][][];
}

/**
 * All points of a `<map-multipoint>`, flattened across any
 * `<map-coordinates>` children (matches MapML.js's
 * `<map-multipoint>` semantics: one point per `x y` pair).
 */
export interface FeatureMultiPointShape {
  kind: 'MultiPoint';
  coordinates: [number, number][];
}

/**
 * One line per `<map-coordinates>` child of `<map-multilinestring>`.
 */
export interface FeatureMultiLineStringShape {
  kind: 'MultiLineString';
  coordinates: [number, number][][];
}

/**
 * One polygon per `<map-polygon>` child of `<map-multipolygon>`. Each
 * polygon carries its rings in GeoJSON order (`[outer, hole1, hole2, …]`),
 * so holes-in-multi-polygon are supported the same way as
 * holes-in-polygon.
 */
export interface FeatureMultiPolygonShape {
  kind: 'MultiPolygon';
  coordinates: [number, number][][][];
}

export type FeatureShape =
  | FeaturePointShape
  | FeatureLineStringShape
  | FeaturePolygonShape
  | FeatureMultiPointShape
  | FeatureMultiLineStringShape
  | FeatureMultiPolygonShape;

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
 * Extract every ring from a `<map-polygon>` element. Each child
 * `<map-coordinates>` contributes one ring in document order:
 * the first ring is the polygon's outer boundary, and any subsequent
 * rings are inner rings (holes) — matching MapML.js's
 * `path.js#_coordinateToArrays` behaviour (first ring drives
 * `_parts[0].rings[0]`, further rings become `_parts[0].rings[i]`).
 *
 * Each ring is auto-closed per the GeoJSON spec (the polygon spec
 * requires each ring's first and last coordinate be identical).
 * Rings with fewer than three vertex pairs are skipped.
 */
function ringsFromPolygonElement(polygon: Element): [number, number][][] {
  const rings: [number, number][][] = [];
  for (const c of polygon.querySelectorAll('map-coordinates')) {
    const flat = parseCoordinatesText(c.textContent ?? '');
    if (flat.length < 6) continue;
    const ring = pairs(flat);
    const first = ring[0]!;
    const last = ring[ring.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    rings.push(ring);
  }
  return rings;
}

/**
 * Walk the children of a `<map-geometry>` element and produce the list
 * of typed {@link FeatureShape}s it contains. Recognised element names:
 * `<map-point>`, `<map-linestring>`, `<map-polygon>`,
 * `<map-multipoint>`, `<map-multilinestring>`, `<map-multipolygon>`.
 * All other children are ignored (with no warning — the author may
 * legitimately have commented-out or unsupported geometry mixed in).
 *
 * Structural conventions (match MapML.js's `Util.geojson2mapml` +
 * `path.js`): `<map-multipoint>` groups all points into (usually one)
 * `<map-coordinates>` child, `<map-multilinestring>` uses one
 * `<map-coordinates>` per line, `<map-multipolygon>` uses one
 * `<map-polygon>` per polygon (each with its own `<map-coordinates>`).
 */
export function shapesFromGeometry(geometry: Element): FeatureShape[] {
  return shapesFromGeometryWithSource(geometry).map((entry) => entry.shape);
}

/**
 * Same DOM walk as {@link shapesFromGeometry}, but also returns the
 * source element each shape came from. The source element is the
 * direct child of `<map-geometry>` (`<map-polygon>`, `<map-linestring>`,
 * `<map-multipoint>`, …) — the node MapML.js authors historically
 * decorate with a `class` attribute for CSS styling (Leaflet renders
 * one SVG element per geometry child and copies the `class` onto it).
 *
 * `<map-style>` compilation reads the class from these source elements
 * so a `<map-polygon class="a">` under a `<map-feature>` picks up
 * `.a { fill: red }` rules, matching MapML.js behaviour.
 */
export function shapesFromGeometryWithSource(
  geometry: Element
): Array<{ shape: FeatureShape; source: Element }> {
  const out: Array<{ shape: FeatureShape; source: Element }> = [];
  for (const shape of Array.from(geometry.children)) {
    const tag = shape.tagName.toLowerCase();
    if (
      tag === 'map-point' ||
      tag === 'map-linestring' ||
      tag === 'map-multipoint'
    ) {
      const flat: number[] = [];
      for (const c of shape.querySelectorAll('map-coordinates')) {
        flat.push(...parseCoordinatesText(c.textContent ?? ''));
      }
      if (flat.length < 2) continue;
      if (tag === 'map-point') {
        out.push({
          shape: { kind: 'Point', coordinates: [flat[0]!, flat[1]!] },
          source: shape
        });
      } else if (tag === 'map-linestring') {
        if (flat.length < 4) continue;
        out.push({
          shape: { kind: 'LineString', coordinates: pairs(flat) },
          source: shape
        });
      } else {
        // map-multipoint: every pair is one point.
        out.push({
          shape: { kind: 'MultiPoint', coordinates: pairs(flat) },
          source: shape
        });
      }
    } else if (tag === 'map-polygon') {
      const rings = ringsFromPolygonElement(shape);
      if (rings.length === 0) continue;
      out.push({
        shape: { kind: 'Polygon', coordinates: rings },
        source: shape
      });
    } else if (tag === 'map-multilinestring') {
      const lines: [number, number][][] = [];
      for (const c of shape.querySelectorAll('map-coordinates')) {
        const line = pairs(parseCoordinatesText(c.textContent ?? ''));
        if (line.length >= 2) lines.push(line);
      }
      if (lines.length === 0) continue;
      out.push({
        shape: { kind: 'MultiLineString', coordinates: lines },
        source: shape
      });
    } else if (tag === 'map-multipolygon') {
      const polys: [number, number][][][] = [];
      // Iterate direct <map-polygon> children so nested geometries in
      // future authoring don't collapse into this one.
      for (const poly of Array.from(shape.children)) {
        if (poly.tagName.toLowerCase() !== 'map-polygon') continue;
        const rings = ringsFromPolygonElement(poly);
        if (rings.length === 0) continue;
        polys.push(rings);
      }
      if (polys.length === 0) continue;
      out.push({
        shape: { kind: 'MultiPolygon', coordinates: polys },
        source: shape
      });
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
    } else if (s.kind === 'Polygon') {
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
    } else if (s.kind === 'MultiPoint') {
      out.push({
        type: 'Feature',
        geometry: {
          type: 'MultiPoint',
          coordinates: s.coordinates.map(([x, y]) => toGcrsPoint(x, y, cs, projection))
        },
        properties: { ...properties }
      });
    } else if (s.kind === 'MultiLineString') {
      out.push({
        type: 'Feature',
        geometry: {
          type: 'MultiLineString',
          coordinates: s.coordinates.map((line) =>
            line.map(([x, y]) => toGcrsPoint(x, y, cs, projection))
          )
        },
        properties: { ...properties }
      });
    } else {
      out.push({
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: s.coordinates.map((poly) =>
            poly.map((ring) => ring.map(([x, y]) => toGcrsPoint(x, y, cs, projection)))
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
    } else if (s.kind === 'LineString' || s.kind === 'MultiPoint') {
      for (const [x, y] of s.coordinates) visit(x, y);
    } else if (s.kind === 'MultiLineString') {
      for (const line of s.coordinates) for (const [x, y] of line) visit(x, y);
    } else if (s.kind === 'Polygon') {
      for (const ring of s.coordinates) for (const [x, y] of ring) visit(x, y);
    } else {
      for (const poly of s.coordinates)
        for (const ring of poly) for (const [x, y] of ring) visit(x, y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: [minX, minY], max: [maxX, maxY] };
}
