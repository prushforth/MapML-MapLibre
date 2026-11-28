import { expect, test, type Page, type Request, type Route } from './hermetic-test';

/**
 * Tile-shaped WMS `<map-link rel="query">` pipeline test.
 *
 * GeoServer's tiled MapML output declares the bbox corners with
 * `units="tilematrix"`, which redefines them as scoped to the *tile
 * being requested* rather than the whole viewport. The same four
 * corner tokens feed both the `rel="tile"` GetMap-per-tile image
 * request and the `rel="query"` GetFeatureInfo request; the query
 * additionally sends tile-local `x={i}`/`y={j}` pixel offsets
 * (0..255 within the clicked tile).
 *
 * This asserts a click resolves the query tref against the *clicked
 * tile's* PCRS bbox (a single square tile), not the viewport bbox,
 * and opens a popup with the returned feature.
 *
 * Fixture: [demo/wms-tile-query.html](../demo/wms-tile-query.html).
 */

const FIXTURE = '/demo/wms-tile-query.html';

/** OSMTILE half-circumference, meters (matches src/core/crs.ts). */
const HALF_C = Math.PI * 6378137;

// 1x1 transparent PNG so the tile raster source decodes without a real WMS.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const FEATURE_BODY = `<mapml->
  <map-body>
    <map-feature>
      <map-featurecaption>Tasmania boundary</map-featurecaption>
      <map-properties><p>name: Tasmania boundary</p></map-properties>
    </map-feature>
  </map-body>
</mapml->`;

function parseQueryRequest(url: string): URLSearchParams | null {
  const m = /^https:\/\/wmsquery\.example\.test\/[^?]+\?(.*)$/.exec(url);
  return m ? new URLSearchParams(m[1]) : null;
}

async function stubHosts(page: Page): Promise<void> {
  await page.route('**/wmstile.example.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
  await page.route('**/wmsquery.example.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/mapml', body: FEATURE_BODY })
  );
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

async function clickMapCentre(page: Page): Promise<void> {
  const box = await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const r = v.getBoundingClientRect();
    return { left: r.left, top: r.top, w: r.width, h: r.height };
  });
  await page.mouse.click(box.left + Math.round(box.w * 0.5), box.top + Math.round(box.h * 0.5));
}

test.describe('<map-link rel="query"> tile-shaped (units="tilematrix")', () => {
  test('click resolves the bbox to the clicked tile (single square tile), with tile-local i/j', async ({
    page
  }) => {
    await stubHosts(page);

    const queries: URLSearchParams[] = [];
    page.on('request', (req: Request) => {
      const p = parseQueryRequest(req.url());
      if (p) queries.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    await clickMapCentre(page);

    await expect.poll(() => queries.length).toBeGreaterThan(0);
    const params = queries[0]!;

    // bbox = {txmin},{tymin},{txmax},{tymax} = west,south,east,north.
    const bbox = params.get('bbox')!.split(',').map(Number);
    expect(bbox).toHaveLength(4);
    const [west, south, east, north] = bbox as [number, number, number, number];
    for (const v of bbox) expect(Number.isFinite(v)).toBe(true);
    expect(west).toBeLessThan(east);
    expect(south).toBeLessThan(north);

    // A single tile is square: east-west == north-south.
    const spanX = east - west;
    const spanY = north - south;
    expect(spanX).toBeGreaterThan(0);
    expect(Math.abs(spanX - spanY) / spanX).toBeLessThan(1e-6);

    // ...and equals exactly one tile's span at the map's integer zoom
    // (worldSpan / 2^zoom) — proving it's tile-scoped, not viewport.
    const zoom = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { getZoom(): number };
      };
      return Math.round(v.renderer.getZoom());
    });
    const expectedTileSpan = (2 * HALF_C) / Math.pow(2, zoom);
    expect(Math.abs(spanX - expectedTileSpan) / expectedTileSpan).toBeLessThan(1e-6);

    // The clicked tile bbox is far smaller than the viewport bbox.
    const viewSpanX = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getBounds(): { getWest(): number; getEast(): number } } };
      };
      const b = v.renderer.map.getBounds();
      return b.getEast() - b.getWest();
    });
    // Viewport is many degrees wide; one tile at z5 is < 1/32 of the world.
    expect(viewSpanX).toBeGreaterThan(1);

    // Tile-local pixel offsets: 0..255 within the clicked tile.
    const i = Number(params.get('x'));
    const j = Number(params.get('y'));
    expect(Number.isInteger(i)).toBe(true);
    expect(Number.isInteger(j)).toBe(true);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(256);
    expect(j).toBeGreaterThanOrEqual(0);
    expect(j).toBeLessThan(256);
  });

  test('the returned feature opens a popup', async ({ page }) => {
    await stubHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    await clickMapCentre(page);

    const properties = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & { shadowRoot: ShadowRoot };
      for (let n = 0; n < 60; n++) {
        const iframe = v.shadowRoot.querySelector<HTMLIFrameElement>(
          '.mapml-feature-content-popup .mapml-popup-content iframe'
        );
        if (iframe) return iframe.srcdoc;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(properties).toContain('name: Tasmania boundary');
  });
});
