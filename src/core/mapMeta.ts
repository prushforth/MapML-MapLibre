/**
 * Parsers for `<map-meta name>` content strings.
 *
 * MapML.js encodes `<map-meta>` content as a comma-separated list of
 * `key=value` pairs (whitespace tolerant). For `name="extent"`, the
 * recognised keys are projection-specific; for the MapLibre renderer
 * (which is Web-Mercator-only) we support the GCRS-flavoured keys
 * (`top-left-longitude` / `top-left-latitude` / `bottom-right-longitude` /
 * `bottom-right-latitude`, and an optional `zoom`).
 *
 * PCRS-flavoured keys (`top-left-easting`, …) are recognised and reported
 * as ignored until the CRS axis tables + `proj4` are wired in; see TODO.md.
 */

/** Names that `<map-meta name>` may take, per MapML.js. */
export const MAP_META_NAMES = ['projection', 'extent', 'cs', 'zoom'] as const;
export type MapMetaName = (typeof MAP_META_NAMES)[number];

export function isMapMetaName(value: string): value is MapMetaName {
  return (MAP_META_NAMES as readonly string[]).includes(value);
}

/**
 * Split a `<map-meta content>` string into a plain key/value record.
 * Returns an empty object for null/empty input. Trims whitespace on both
 * sides of `=` and around items. Duplicate keys: last one wins.
 */
export function parseMetaContent(content: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (content === null) return out;
  for (const pair of content.split(',')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (key !== '') out[key] = value;
  }
  return out;
}

/** Result of {@link parseExtentMeta}. Geographic (WGS84) coordinates. */
export interface GcrsExtentMeta {
  /** [west, south] corner, in degrees. */
  southWest: [number, number];
  /** [east, north] corner, in degrees. */
  northEast: [number, number];
  /** Optional zoom (some extents pin a single zoom, e.g. for static tilesets). */
  zoom?: number;
}

/**
 * Parse a `<map-meta name="extent">` content string into a GCRS bbox.
 *
 * Returns `null` if the content does not include all four
 * `top-left-longitude` / `top-left-latitude` / `bottom-right-longitude` /
 * `bottom-right-latitude` keys (e.g. when the author encoded PCRS
 * coordinates that we cannot yet reproject — that case is announced with
 * a console warning).
 */
export function parseExtentMeta(content: string | null): GcrsExtentMeta | null {
  const kv = parseMetaContent(content);
  const tll = kv['top-left-longitude'];
  const tla = kv['top-left-latitude'];
  const brl = kv['bottom-right-longitude'];
  const brla = kv['bottom-right-latitude'];
  if (
    tll !== undefined &&
    tla !== undefined &&
    brl !== undefined &&
    brla !== undefined
  ) {
    const west = Number(tll);
    const north = Number(tla);
    const east = Number(brl);
    const south = Number(brla);
    if ([west, north, east, south].some((n) => !Number.isFinite(n))) return null;
    const out: GcrsExtentMeta = {
      southWest: [west, south],
      northEast: [east, north]
    };
    const z = kv['zoom'];
    if (z !== undefined) {
      const n = Number(z);
      if (Number.isFinite(n)) out.zoom = n;
    }
    return out;
  }
  // Detect PCRS-flavoured extent and announce that we don't yet support it.
  if (
    kv['top-left-easting'] !== undefined ||
    kv['bottom-right-easting'] !== undefined ||
    kv['top-left-northing'] !== undefined ||
    kv['bottom-right-northing'] !== undefined
  ) {
    console.warn(
      'PCRS-flavoured <map-meta name="extent"> ignored: this MapLibre port ' +
        'does not yet reproject from non-Mercator CRSes. Author the extent ' +
        'with top-left-longitude / top-left-latitude / bottom-right-longitude / ' +
        'bottom-right-latitude.'
    );
  }
  return null;
}

/** Result of {@link parseZoomMeta}. */
export interface ZoomMeta {
  min: number;
  max: number;
}

/**
 * Parse a `<map-meta name="zoom">` content string of the form
 * `min=N,max=M`. Returns `null` if either key is missing or non-numeric.
 */
export function parseZoomMeta(content: string | null): ZoomMeta | null {
  const kv = parseMetaContent(content);
  const min = Number(kv['min']);
  const max = Number(kv['max']);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min, max };
}
