import * as maplibregl from 'maplibre-gl';
import { tileMatrixRows } from '../core/crs';
import { TRANSPARENT_TILE_PNG } from './mapLibreMapTileProtocol';

/**
 * `{z}/{x}/{y}` raster tiles whose zoom isn't MapLibre's tile zoom.
 *
 * A MapML CRS registered with MapLibre is drawn on a power-of-two quad
 * grid laid over its tile matrix (`core/zoomScale.ts` `quadGrid`). Where
 * MapML's zoom-0 matrix is more than one tile, as WGS84's 2×1 is, the
 * quad grid starts `k` levels above it: quad tile `(z + k)/x/y` is MapML
 * tile `z/x/y`. A tile URL template can't subtract, so such a source's
 * tiles are `mapmlzxytile://<id>/{z}/{x}/{y}`, and this handler fills
 * the layer's own template with MapML's zoom (and, for a TMS layer, its
 * row counted from the bottom of MapML's matrix) and fetches it.
 *
 * Module-scoped registry, like the sibling `mapmlwmstile://` handler:
 * `maplibregl.addProtocol` is a global registration.
 */

export const MAPML_ZXY_TILE_PROTOCOL = 'mapmlzxytile';

export interface ZxyTileRegistryEntry {
  /** The layer's tile URL, with `{z}` / `{x}` / `{y}` in MapML's tile matrix. */
  template: string;
  /** MapLibre quad zoom − MapML tile zoom. */
  zoomOffset: number;
  /** The MapML CRS, for TMS rows. */
  projection: string;
  scheme: 'xyz' | 'tms';
}

export const mapmlZxyTileRegistry = new Map<string, ZxyTileRegistryEntry>();

let registered = false;

/** Register the `mapmlzxytile://` handler, once. */
export function ensureMapmlZxyTileProtocol(): void {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol(MAPML_ZXY_TILE_PROTOCOL, async (params, abortController) => {
    const match = /^mapmlzxytile:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    if (match === null) {
      throw new Error(`Malformed ${MAPML_ZXY_TILE_PROTOCOL}:// URL: ${params.url}`);
    }
    const entry = mapmlZxyTileRegistry.get(decodeURIComponent(match[1]!));
    const url = entry && zxyTileUrl(entry, Number(match[2]), Number(match[3]), Number(match[4]));
    // A removed layer, or a quad tile above MapML's zoom 0, has no tile.
    if (!url) return { data: TRANSPARENT_TILE_PNG.slice().buffer };
    const init: RequestInit = { signal: abortController.signal };
    if (params.credentials !== undefined) {
      init.credentials = params.credentials as RequestCredentials;
    }
    const response = await fetch(url, init);
    if (!response.ok) {
      throw new Error(`${MAPML_ZXY_TILE_PROTOCOL} fetch ${response.status} ${response.statusText}: ${url}`);
    }
    return { data: await response.arrayBuffer() };
  });
}

/**
 * The URL of MapLibre quad tile `q/x/y` in `entry`'s template, or null
 * when it is above MapML's zoom 0 (and so is no MapML tile).
 */
export function zxyTileUrl(entry: ZxyTileRegistryEntry, q: number, x: number, y: number): string | null {
  const z = q - entry.zoomOffset;
  if (z < 0) return null;
  const row = entry.scheme === 'tms' ? tileMatrixRows(entry.projection, z) - 1 - y : y;
  return entry.template
    .split('{z}')
    .join(String(z))
    .split('{x}')
    .join(String(x))
    .split('{y}')
    .join(String(row));
}
