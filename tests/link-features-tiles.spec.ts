import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * Dynamic (fetched) `<map-tile>` rendering via `<map-link rel="features">`
 * — the tile counterpart to [link-features.spec.ts](./link-features.spec.ts),
 * which covers the `<map-feature>` half of the same pipeline.
 *
 * This is the ONLY author-reachable path to `<map-tile>` rendering in the
 * port: an author can't mark up `<map-tile>` inside a `<map-link>`, and
 * `<map-layer>` is not a tile-run owner, so authored ("static") tiles
 * don't render (see [map-tile.ts](../src/elements/map-tile.ts) —
 * `MapTileRunOwner` is implemented only by `<map-link>`). Instead a
 * `rel="features"` link fetches `text/mapml`, reparents the response's
 * `<map-tile>` run into its own shadow root, and folds the run into one
 * MapLibre raster source via `MapLink.#rebuildTiles`, backed by the
 * `mapmltile://` protocol handler.
 *
 * The fake host mirrors GeoServer's mapmlfeatures GetMap: it reads the
 * `bbox` + `z` off the resolved `tref` and returns the OSMTILE cells that
 * cover the requested view, so the authored cells always overlap the
 * viewport. Each cell's `src` points at a second fake host that returns a
 * valid PNG.
 *
 * Assertions are deterministic (no WebGL pixel probes): the fetch fires,
 * the `<map-tile>` run grafts into the link's shadow root, a `map-tiles-*`
 * raster source + layer install with a `mapmltile://` template, the tile
 * bytes are pulled (via `#rebuildTiles`' prefetch warm-up), and no
 * uncaught exceptions occur across load + pan.
 *
 * Fixture: [demo/link-features-tiles.html](../demo/link-features-tiles.html).
 */

const FIXTURE = '/demo/link-features-tiles.html';
const FEATURES_HOST = 'features-tiles.example.test';
const TILE_HOST = 'tileimg.example.test';

// Browser-verified valid 1x1 transparent PNG (decodes via
// createImageBitmap — an invalid PNG would leave the tile texture
// undefined and crash MapLibre's raster draw). Do NOT swap without
// re-verifying decode in a real browser.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==',
  'base64'
);

/** OSMTILE (standard slippy) tile x/y for a lon/lat at zoom `z`. */
function lonLatToTileXY(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}

const clampTile = (v: number, z: number): number =>
  Math.max(0, Math.min((1 << z) - 1, v));

/**
 * Build the OSMTILE cells covering `[west, south, east, north]` at the
 * given zoom levels. Authoring at both the snapshot `z` and `z + 1`
 * guarantees the run contains whatever covering zoom MapLibre requests
 * for the 256px raster source (native covering zoom = camera zoom + 1,
 * floored), so the mosaic can actually paint — while the prefetch
 * warm-up pulls every cell's bytes regardless.
 */
function coveringTiles(
  west: number,
  south: number,
  east: number,
  north: number,
  zooms: number[]
): Array<{ z: number; x: number; y: number }> {
  const cells: Array<{ z: number; x: number; y: number }> = [];
  for (const z of zooms) {
    const [x0, y0] = lonLatToTileXY(west, north, z);
    const [x1, y1] = lonLatToTileXY(east, south, z);
    const xa = clampTile(Math.min(x0, x1), z);
    const xb = clampTile(Math.max(x0, x1), z);
    const ya = clampTile(Math.min(y0, y1), z);
    const yb = clampTile(Math.max(y0, y1), z);
    for (let x = xa; x <= xb; x++) {
      for (let y = ya; y <= yb; y++) cells.push({ z, x, y });
    }
  }
  return cells;
}

function buildTileMapml(cells: Array<{ z: number; x: number; y: number }>): string {
  const tiles = cells
    .map(
      ({ z, x, y }) =>
        `    <map-tile zoom="${z}" col="${x}" row="${y}" ` +
        `src="https://${TILE_HOST}/${z}/${x}/${y}.png"></map-tile>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Fetched tiles</map-title>
  </map-head>
  <map-body>
${tiles}
  </map-body>
</mapml->`;
}

/**
 * Intercept the `rel="features"` fetch and return a `text/mapml` body of
 * `<map-tile>` cells covering the requested bbox. Records each request so
 * tests can assert the fetch fired and inspect the emitted cell count.
 */
async function stubTileFeaturesHost(
  page: Page,
  record: { featureRequests: number; lastCellCount: number }
): Promise<void> {
  await page.route(`**/${FEATURES_HOST}/**`, (route: Route) => {
    const url = new URL(route.request().url());
    const z = Number(url.searchParams.get('z') ?? '4');
    const bbox = (url.searchParams.get('bbox') ?? '').split(',').map(Number);
    let cells: Array<{ z: number; x: number; y: number }> = [];
    if (bbox.length === 4 && bbox.every((n) => Number.isFinite(n))) {
      const [west, south, east, north] = bbox;
      cells = coveringTiles(west!, south!, east!, north!, [z, z + 1]);
    }
    record.featureRequests += 1;
    record.lastCellCount = cells.length;
    route.fulfill({
      status: 200,
      contentType: 'text/mapml',
      body: buildTileMapml(cells)
    });
  });
}

/** Serve a valid PNG for every tile-image request. */
async function stubTileImageHost(page: Page, tileRequests: string[]): Promise<void> {
  await page.route(`**/${TILE_HOST}/**`, (route: Route) => {
    tileRequests.push(route.request().url());
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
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

/** Grafted `<map-tile>` count in the features link's shadow root. */
async function graftedTileCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const link = document
      .querySelector('[data-testid="features-tiles"]')!
      .querySelector('map-link[rel="features"]') as Element & {
      shadowRoot: ShadowRoot | null;
    };
    return link.shadowRoot?.querySelectorAll('map-tile').length ?? 0;
  });
}

/**
 * The `map-tiles-*` raster sources currently installed, with their tile
 * URL template and whether a raster layer references them.
 */
async function tileRunSources(
  page: Page
): Promise<Array<{ id: string; template: string | undefined; hasRasterLayer: boolean }>> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): {
            sources: Record<string, { type: string; tiles?: string[] }>;
            layers: Array<{ id: string; type: string; source?: string }>;
          };
        };
      };
    };
    const style = v.renderer.map.getStyle();
    return Object.entries(style.sources)
      .filter(([id, s]) => id.startsWith('map-tiles-') && s.type === 'raster')
      .map(([id, s]) => ({
        id,
        template: s.tiles?.[0],
        hasRasterLayer: style.layers.some(
          (l) => l.type === 'raster' && l.source === id
        )
      }));
  });
}

test.describe('<map-link rel="features"> — fetched tiles', () => {
  test('grafts a <map-tile> run and installs a mapmltile:// raster mosaic', async ({
    page
  }) => {
    const record = { featureRequests: 0, lastCellCount: 0 };
    const tileRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await stubTileFeaturesHost(page, record);
    await stubTileImageHost(page, tileRequests);

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // The link fetched text/mapml for the current view.
    await expect.poll(() => record.featureRequests).toBeGreaterThan(0);

    // The response's <map-tile> run reparented into the link's shadow
    // root (the run's lifetime home during a request).
    await expect.poll(() => graftedTileCount(page)).toBeGreaterThan(0);
    expect(await graftedTileCount(page)).toBe(record.lastCellCount);

    // #rebuildTiles folded the run into exactly one raster source whose
    // tile template routes through the mapmltile:// protocol, and a
    // raster layer draws it.
    const sources = await tileRunSources(page);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.template).toMatch(/^mapmltile:\/\//);
    expect(sources[0]!.hasRasterLayer).toBe(true);

    // The prefetch warm-up in #rebuildTiles pulled the authored tile
    // bytes through the fake image host (deterministic — independent of
    // which covering zoom MapLibre ends up requesting).
    await expect.poll(() => tileRequests.length).toBeGreaterThan(0);

    expect(pageErrors).toEqual([]);
  });

  test('refetches and re-registers the run on pan without uncaught errors', async ({
    page
  }) => {
    const record = { featureRequests: 0, lastCellCount: 0 };
    const tileRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await stubTileFeaturesHost(page, record);
    await stubTileImageHost(page, tileRequests);

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    await expect.poll(() => record.featureRequests).toBeGreaterThan(0);

    const firstFetchCount = record.featureRequests;

    // Pan far enough to move the view; moveend triggers a fresh fetch,
    // a shadow-root re-graft, and a #rebuildTiles setTiles re-register.
    const box = await page.locator('mapml-viewer').boundingBox();
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 300, cy - 200, { steps: 10 });
    await page.mouse.up();

    // A new fetch fired for the new view.
    await expect.poll(() => record.featureRequests).toBeGreaterThan(firstFetchCount);
    await waitForMapReady(page);

    // Still exactly one raster mosaic for the link (re-registered, not
    // duplicated), and the run is still grafted.
    const sources = await tileRunSources(page);
    expect(sources).toHaveLength(1);
    expect(await graftedTileCount(page)).toBeGreaterThan(0);

    expect(pageErrors).toEqual([]);
  });
});
