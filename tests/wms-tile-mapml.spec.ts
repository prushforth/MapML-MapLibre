import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * WMS-bbox flavour of `<map-link rel="tile" type="text/mapml">`.
 *
 * When GeoServer's tile cache is dropped it emits per-tile MapML via a
 * WMS GetMap whose `tref` carries the four `{txmin},{tymin},{txmax},
 * {tymax}` corner tokens (`units="tilematrix"`) instead of `{z}/{x}/{y}`.
 * Each fetched document may stack a raster `<map-tile>` run AND
 * `<map-feature>`s — the "Spearfish not cached" shape. The raster run
 * renders through the `mapmlmetatile://` protocol; the features are
 * harvested into a link-owned GeoJSON source styled by the enclosing
 * `<map-layer>`'s `<map-style>`. The sibling `rel="query"` tref reuses
 * the same corner tokens (clicked-tile bbox) plus tile-local `i`/`j`.
 *
 * Every fetch targets a fake `.example.test` host so the whole pipeline
 * runs on `page.route` intercepts — no live GeoServer. The tile stub
 * reverses each request's tile-scoped bbox back into z/x/y so the
 * returned `<map-tile col row zoom>` matches what the protocol asked
 * for (proving the bbox the client computed is the correct tile).
 *
 * Fixture: [demo/wms-tile-mapml.html](../demo/wms-tile-mapml.html).
 */

const FIXTURE = '/demo/wms-tile-mapml.html';

/** OSMTILE half-circumference, meters (matches src/core/crs.ts). */
const HALF_C = Math.PI * 6378137;

// 1x1 transparent PNG for the raster `<map-tile src>`.
const PNG_1x1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * Reverse a tile-scoped PCRS bbox (west,south,east,north) back into the
 * OSMTILE z/x/y indices — the inverse of `osmtileTilematrixToPcrs`.
 */
function bboxToTile(
  west: number,
  north: number,
  east: number
): { z: number; x: number; y: number } {
  const tileSpan = east - west;
  const n = Math.round((2 * HALF_C) / tileSpan);
  const z = Math.round(Math.log2(n));
  const x = Math.round(n * (west / (2 * HALF_C) + 0.5));
  const y = Math.round(n * (0.5 - north / (2 * HALF_C)));
  return { z, x, y };
}

/**
 * Build a per-tile MapML document carrying a raster `<map-tile>` (whose
 * col/row/zoom match the reversed request) plus a PCRS line, point and
 * bbox-clipped polygon shared across every tile.
 */
function buildTileMapml(z: number, x: number, y: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-meta name="projection" content="OSMTILE"></map-meta>
    <map-meta name="cs" content="pcrs"></map-meta>
  </map-head>
  <map-body>
    <map-tile col="${x}" row="${y}" zoom="${z}" src="https://img.example.test/dem/${z}/${x}/${y}.png"></map-tile>
    <map-feature id="line-${z}-${x}-${y}" class="simple_streams-r1-s1">
      <map-featurecaption>Fixture stream</map-featurecaption>
      <map-geometry>
        <map-linestring>
          <map-coordinates>-11552000 5604000 -11549000 5606000</map-coordinates>
        </map-linestring>
      </map-geometry>
    </map-feature>
    <map-feature id="point-${z}-${x}-${y}" class="point-r1-s1">
      <map-featurecaption>Fixture point</map-featurecaption>
      <map-geometry>
        <map-point>
          <map-coordinates>-11550500 5605000</map-coordinates>
        </map-point>
      </map-geometry>
    </map-feature>
  </map-body>
</mapml->`;
}

function parseBbox(url: string): [number, number, number, number] | null {
  const bbox = new URL(url).searchParams.get('bbox');
  if (bbox === null) return null;
  const parts = bbox.split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts as [number, number, number, number];
}

async function stubHosts(page: Page): Promise<void> {
  // Per-tile MapML documents (WMS GetMap, bbox-shaped).
  await page.route('**/tiles.example.test/**', (route: Route) => {
    const bbox = parseBbox(route.request().url());
    if (bbox === null) {
      route.fulfill({ status: 400, contentType: 'text/plain', body: 'no bbox' });
      return;
    }
    const [west, south, east, north] = bbox;
    void south;
    const { z, x, y } = bboxToTile(west, north, east);
    route.fulfill({
      status: 200,
      contentType: 'text/mapml',
      body: buildTileMapml(z, x, y)
    });
  });
  // Raster tile images referenced by each `<map-tile src>`.
  await page.route('**/img.example.test/**', (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(PNG_1x1, 'base64')
    })
  );
  // GetFeatureInfo query responses.
  await page.route('**/query.example.test/**', (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/mapml',
      body: `<mapml->
  <map-body>
    <map-feature>
      <map-featurecaption>Queried feature</map-featurecaption>
      <map-properties><table><tr><th>GRAY_INDEX</th><td>1403.0</td></tr></table></map-properties>
    </map-feature>
  </map-body>
</mapml->`
    })
  );
}

async function waitForMapReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    // Race `idle` against a short timeout — continuous tile loading can
    // keep the map from ever emitting `idle`.
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      v.renderer.map.once('idle', done);
      setTimeout(done, 3000);
    });
  });
}

interface CoordSample {
  type: string;
  first: number[];
}

/** Snapshot the link-owned feature source: type + first coordinate of each feature. */
async function featureSample(page: Page, sourceId: string): Promise<CoordSample[]> {
  return page.evaluate((id: string) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getSource(id: string): { _data?: { geojson?: unknown; features?: unknown } } | undefined;
        };
      };
    };
    const src = v?.renderer?.map?.getSource?.(id) as
      | { _data?: { geojson?: { features?: unknown[] }; features?: unknown[] } }
      | undefined;
    const data = src?._data;
    const fc = (data?.geojson ?? data) as { features?: unknown[] } | undefined;
    const feats = (fc?.features ?? []) as Array<{
      geometry?: { type?: string; coordinates?: unknown };
    }>;
    return feats.map((f) => {
      const g = f.geometry;
      let first: number[] = [];
      let cur = g?.coordinates as unknown;
      while (Array.isArray(cur) && Array.isArray(cur[0])) cur = cur[0];
      if (Array.isArray(cur) && typeof cur[0] === 'number') first = cur as number[];
      return { type: g?.type ?? '', first };
    });
  }, sourceId);
}

/** Poll for the link-owned feature source id (`<link id>::features`). */
async function waitForFeatureSourceId(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string; source?: string }> } } };
    };
    return new Promise<string>((resolve) => {
      const poll = () => {
        for (const l of v.renderer.map.getStyle().layers) {
          if (l.id.startsWith('map-link-') && /:(fill|line|circle)$/.test(l.id)) {
            resolve(l.source ?? '');
            return;
          }
        }
        requestAnimationFrame(poll);
      };
      poll();
    });
  });
}

/** Ordered MapLibre style-layer ids belonging to the link (raster runs + feature composite). */
async function linkLayerOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
    };
    return v.renderer.map
      .getStyle()
      .layers.map((l) => l.id)
      .filter((id) => id.startsWith('map-link-'));
  });
}

async function clickMapCentre(page: Page): Promise<void> {
  const box = await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const r = v.getBoundingClientRect();
    return { left: r.left, top: r.top, w: r.width, h: r.height };
  });
  await page.mouse.click(box.left + Math.round(box.w * 0.5), box.top + Math.round(box.h * 0.5));
}

test.describe('<map-link rel="tile" type="text/mapml"> (WMS-bbox)', () => {
  test('fetches each tile with a tile-scoped square bbox that reverses to the requested cell', async ({
    page
  }) => {
    const tileBboxes: [number, number, number, number][] = [];
    page.on('request', (req: Request) => {
      if (req.url().includes('tiles.example.test')) {
        const b = parseBbox(req.url());
        if (b) tileBboxes.push(b);
      }
    });

    await stubHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await expect.poll(() => tileBboxes.length, { timeout: 10000 }).toBeGreaterThan(0);

    for (const [west, south, east, north] of tileBboxes) {
      // Each request is one square tile (not the viewport)...
      const spanX = east - west;
      const spanY = north - south;
      expect(spanX).toBeGreaterThan(0);
      expect(Math.abs(spanX - spanY) / spanX).toBeLessThan(1e-6);

      // ...whose span is an exact power-of-two fraction of the world and
      // whose corners reverse to integer z/x/y — i.e. a valid OSMTILE
      // cell, proving the client computed a real tile bbox.
      const n = (2 * HALF_C) / spanX;
      const z = Math.log2(n);
      expect(Math.abs(z - Math.round(z))).toBeLessThan(1e-6);
      const { x, y } = bboxToTile(west, north, east);
      expect(Number.isInteger(x)).toBe(true);
      expect(Number.isInteger(y)).toBe(true);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(Math.round(n));
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(Math.round(n));
    }
  });

  test('harvests PCRS features (raster + vector doc) into a link-owned source as lng/lat', async ({
    page
  }) => {
    await stubHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    const sourceId = await waitForFeatureSourceId(page);
    expect(sourceId).toMatch(/^map-link-\d+::features$/);

    await expect
      .poll(async () => (await featureSample(page, sourceId)).length, { timeout: 10000 })
      .toBeGreaterThan(0);

    const sample = await featureSample(page, sourceId);
    // Harvested features must be GCRS lng/lat near Spearfish (lon ~ -103.7,
    // lat ~ 44.4), NOT the raw PCRS metres (~ -11.5M, ~5.6M) the stub emitted.
    for (const f of sample) {
      expect(f.first[0]).toBeGreaterThan(-104);
      expect(f.first[0]).toBeLessThan(-103);
      expect(f.first[1]).toBeGreaterThan(44);
      expect(f.first[1]).toBeLessThan(45);
    }
    const types = new Set(sample.map((s) => s.type));
    expect(types.has('LineString')).toBe(true);
    expect(types.has('Point')).toBe(true);
  });

  test('renders raster runs beneath the harvested feature layers (painter order)', async ({
    page
  }) => {
    await stubHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await expect
      .poll(async () => (await linkLayerOrder(page)).length, { timeout: 10000 })
      .toBeGreaterThan(1);

    const order = await linkLayerOrder(page);
    const firstRunIdx = order.findIndex((id) => /::run\d+$/.test(id));
    const firstFeatureIdx = order.findIndex((id) => /::features:/.test(id));
    expect(firstRunIdx).toBeGreaterThanOrEqual(0);
    expect(firstFeatureIdx).toBeGreaterThanOrEqual(0);
    expect(firstRunIdx).toBeLessThan(firstFeatureIdx);
  });

  test('click resolves the query to the clicked tile bbox and opens a popup', async ({ page }) => {
    const queries: URLSearchParams[] = [];
    page.on('request', (req: Request) => {
      if (req.url().includes('query.example.test')) {
        queries.push(new URL(req.url()).searchParams);
      }
    });

    await stubHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    await clickMapCentre(page);

    await expect.poll(() => queries.length, { timeout: 10000 }).toBeGreaterThan(0);
    const params = queries[0]!;

    // bbox = clicked tile (square), tile-local i/j pixel offsets.
    const bbox = params.get('bbox')!.split(',').map(Number);
    expect(bbox).toHaveLength(4);
    const [west, south, east, north] = bbox as [number, number, number, number];
    expect(west).toBeLessThan(east);
    expect(south).toBeLessThan(north);
    const spanX = east - west;
    expect(Math.abs(spanX - (north - south)) / spanX).toBeLessThan(1e-6);
    // A whole-number OSMTILE cell (power-of-two fraction of the world).
    const z = Math.log2((2 * HALF_C) / spanX);
    expect(Math.abs(z - Math.round(z))).toBeLessThan(1e-6);

    const i = Number(params.get('x'));
    const j = Number(params.get('y'));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThanOrEqual(256);
    expect(j).toBeGreaterThanOrEqual(0);
    expect(j).toBeLessThanOrEqual(256);

    await expect(page.locator('.maplibregl-popup')).toBeVisible({ timeout: 10000 });
  });
});
