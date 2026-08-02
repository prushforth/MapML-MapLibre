import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * Static-tile (`<map-tile>`) rendering via `<map-link rel="features">`
 * — the MapLibre-native port of the upstream MapML.js static-tile
 * suites (`test/e2e/layers/staticTileLayer.test.js`,
 * `test/e2e/layers/mixedLayer*.test.js`), which target Leaflet +
 * CBMTILE with `<map-tile>` children rendered by a `GridLayer`
 * subclass.
 *
 * This exercises the production shape GeoServer emits for a
 * `mapmlfeatures` GetMap over a raster / LayerGroup: the `text/mapml`
 * response body carries a run of `<map-tile>` elements. On every
 * `moveend` the link fetches that fragment, grafts the tiles into its
 * shadow root, and `MapLink.#rebuildTiles` folds them into ONE
 * MapLibre raster source (the "mosaic") served through the shared
 * `mapmltile://` protocol handler.
 *
 * The fake host computes the covering tiles from the request's `z` +
 * `bbox` exactly like GeoServer's `fitProjectedBoundsToDisplay`, so
 * the authored `<map-tile>` cells always intersect the cells MapLibre
 * requests for the viewport — no brittle hand-picked coordinates.
 *
 * Fixture: [demo/link-static-tiles.html](../demo/link-static-tiles.html).
 */

const FIXTURE = '/demo/link-static-tiles.html';

// Browser-verified valid 1x1 RGBA PNG. MUST decode via
// `createImageBitmap` — an undecodable body leaves the raster tile's
// GPU texture undefined and crashes MapLibre's render loop (the bug
// this whole feature slice hardened against). MapLibre upscales the
// 1x1 to the 256px tile; pixels don't matter here, only that it
// decodes.
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==',
  'base64'
);

const TILE_RE =
  /^https:\/\/statictiles\.example\.test\/tile\/(\d+)\/(\d+)\/(\d+)\.png$/;

interface RequestedTile {
  z: number;
  x: number;
  y: number;
}

function parseTileUrl(url: string): RequestedTile | null {
  const m = TILE_RE.exec(url);
  if (!m) return null;
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

// Standard Web-Mercator (OSMTILE === XYZ) tile math, matching what
// GeoServer computes for a bbox at a given zoom.
function lon2col(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}
function lat2row(lat: number, z: number): number {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * 2 ** z);
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Build a MapML fragment whose `<map-body>` carries a run of
 * `<map-tile>` elements covering the requested bbox — at both the map
 * zoom `z` and `z + 1`, because a 256px raster source's native
 * covering zoom is `mapZoom + 1`. Authoring both guarantees the cells
 * MapLibre actually requests are present regardless of the exact
 * fit-zoom. A single `<map-feature>` rides along to mirror GeoServer's
 * mixed tile+feature output.
 */
function buildTileFragment(z: number, bbox: string): string {
  const [west, south, east, north] = bbox.split(',').map(Number);
  const tiles: string[] = [];
  for (const zoom of [z, z + 1]) {
    const max = 2 ** zoom - 1;
    const cLo = clamp(lon2col(west, zoom), 0, max);
    const cHi = clamp(lon2col(east, zoom), 0, max);
    // North latitude → smaller row; clamp the span to keep the
    // fragment small even if a degenerate bbox slips through.
    const rLo = clamp(lat2row(north, zoom), 0, max);
    const rHi = clamp(lat2row(south, zoom), 0, max);
    for (let col = cLo; col <= Math.min(cHi, cLo + 8); col++) {
      for (let row = rLo; row <= Math.min(rHi, rLo + 8); row++) {
        tiles.push(
          `<map-tile zoom="${zoom}" col="${col}" row="${row}" ` +
            `src="https://statictiles.example.test/tile/${zoom}/${col}/${row}.png"></map-tile>`
        );
      }
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Static tiles (z=${z})</map-title>
  </map-head>
  <map-body>
    ${tiles.join('\n    ')}
    <map-feature id="static-tiles-marker">
      <map-featurecaption>Marker</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-point><map-coordinates>${(west + east) / 2} ${(south + north) / 2}</map-coordinates></map-point>
      </map-geometry>
    </map-feature>
  </map-body>
</mapml->`;
}

/**
 * Route the single fake host that serves BOTH the `text/mapml`
 * fragment (`/mapml?…`) and every tile PNG (`/tile/z/x/y.png`). Tile
 * requests are recorded so a test can prove MapLibre pulled cells
 * through the `mapmltile://` mosaic.
 */
async function stubStaticTileHost(
  page: Page,
  tileRequests: RequestedTile[]
): Promise<void> {
  await page.route('**/statictiles.example.test/**', (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('.png')) {
      route.fulfill({ status: 200, contentType: 'image/png', body: VALID_PNG });
      return;
    }
    const z = Number(url.searchParams.get('z') ?? '4');
    const bbox = url.searchParams.get('bbox') ?? '-90,0,-60,60';
    route.fulfill({
      status: 200,
      contentType: 'text/mapml',
      body: buildTileFragment(z, bbox)
    });
  });
  page.on('request', (req: Request) => {
    const t = parseTileUrl(req.url());
    if (t) tileRequests.push(t);
  });
}

async function waitForMapReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

/** The MapLibre style layers whose id marks a static-tile mosaic. */
async function mosaicLayers(
  page: Page
): Promise<Array<{ id: string; type: string; visibility: string }>> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): { layers: Array<{ id: string; type: string }> };
          getLayoutProperty(id: string, prop: string): unknown;
        };
      };
    };
    const map = v.renderer.map;
    return map
      .getStyle()
      .layers.filter((l) => /^map-tiles-\d+$/.test(l.id))
      .map((l) => ({
        id: l.id,
        type: l.type,
        visibility: (map.getLayoutProperty(l.id, 'visibility') as string) ?? 'visible'
      }));
  });
}

/** Count of `<map-tile>` elements grafted into the features link's shadow root. */
async function graftedTileCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const link = document
      .querySelector('[data-testid="static-tiles"]')!
      .querySelector('map-link[rel="features"]') as Element & {
      shadowRoot: ShadowRoot | null;
    };
    return link.shadowRoot?.querySelectorAll('map-tile').length ?? 0;
  });
}

test.describe('<map-link rel="features"> — static tiles (mosaic)', () => {
  test('grafts <map-tile> elements, builds one raster mosaic, and requests its cells', async ({
    page
  }) => {
    const tileRequests: RequestedTile[] = [];
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    await stubStaticTileHost(page, tileRequests);

    await page.goto(FIXTURE);
    await waitForMapReady(page);

    // 1. The fetched fragment's <map-tile> run grafts into the link's
    //    own shadow root (remote-mode graft).
    await expect.poll(() => graftedTileCount(page)).toBeGreaterThan(0);

    // 2. Exactly one raster mosaic layer is installed for the link's
    //    whole tile run (single-source-per-link), and it's visible.
    await expect.poll(async () => (await mosaicLayers(page)).length).toBe(1);
    const [mosaic] = await mosaicLayers(page);
    expect(mosaic.type).toBe('raster');
    expect(mosaic.visibility).toBe('visible');

    // 3. MapLibre pulled cells through the mapmltile:// protocol — the
    //    mosaic is live, not just declared. Every requested cell is a
    //    valid integer coordinate inside its zoom's grid.
    await expect.poll(() => tileRequests.length).toBeGreaterThan(0);
    for (const t of tileRequests) {
      const max = 2 ** t.z - 1;
      expect.soft(t.x, `col out of [0, ${max}]: ${t.x}`).toBeGreaterThanOrEqual(0);
      expect.soft(t.x).toBeLessThanOrEqual(max);
      expect.soft(t.y, `row out of [0, ${max}]: ${t.y}`).toBeGreaterThanOrEqual(0);
      expect.soft(t.y).toBeLessThanOrEqual(max);
    }

    // 4. No decode/render crash: the invalid-PNG and 400/XML paths this
    //    slice hardened must never surface as uncaught errors.
    expect(pageErrors, `page errors: ${pageErrors.join('; ')}`).toHaveLength(0);
    expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toHaveLength(0);
  });

  test('re-fetches and rebuilds the mosaic after a pan (moveend refresh)', async ({
    page
  }) => {
    const tileRequests: RequestedTile[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await stubStaticTileHost(page, tileRequests);

    await page.goto(FIXTURE);
    await waitForMapReady(page);
    await expect.poll(async () => (await mosaicLayers(page)).length).toBe(1);
    await expect.poll(() => tileRequests.length).toBeGreaterThan(0);

    // Pan far enough to change the covering tiles, then confirm the
    // link re-fetched (new fragment) and the mosaic requested fresh
    // cells without tearing down / duplicating the raster layer.
    const before = tileRequests.length;
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { panBy(offset: [number, number]): void } };
      };
      v.renderer.map.panBy([600, 400]);
    });
    await waitForMapReady(page);

    await expect.poll(() => tileRequests.length).toBeGreaterThan(before);
    // Still exactly one mosaic layer — setTiles re-uses the source
    // rather than creating a second one.
    expect(await mosaicLayers(page)).toHaveLength(1);
    expect(pageErrors, `page errors: ${pageErrors.join('; ')}`).toHaveLength(0);
  });
});
