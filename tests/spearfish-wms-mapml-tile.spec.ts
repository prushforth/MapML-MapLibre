import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { expect, test, type Page, type Request } from './hermetic-test';

/**
 * Real-data offline test for the WMS-bbox `text/mapml` tile pipeline,
 * captured from a live GeoServer's "Spearfish not cached" layer.
 *
 * Unlike [wms-tile-mapml.spec.ts](./wms-tile-mapml.spec.ts) (which stubs
 * synthetic per-tile documents), this replays the *actual* GeoServer
 * responses — the `<map-layer src>` GetMap document, every per-tile
 * bbox `text/mapml` document (raster `<map-tile>` + `<map-feature>`s),
 * the DEM raster PNGs, and the GetFeatureInfo query — from a committed
 * HAR, so it needs no network and no GeoServer at run time.
 *
 * Recording (do this once, with GeoServer up on :8080 serving the
 * `spearfish-not-cached` layer):
 *
 *     RECORD_HAR=1 npx playwright test tests/spearfish-wms-mapml-tile.spec.ts
 *
 * That writes tests/fixtures/spearfish-wms-mapml-tile.har (+ an
 * attachments folder for the binary PNG bodies). Commit both. Every
 * subsequent run replays offline. If the HAR is absent the test skips.
 *
 * Fixture: [demo/spearfish-wms-mapml-tile-src.html](../demo/spearfish-wms-mapml-tile-src.html).
 */

const FIXTURE = '/demo/spearfish-wms-mapml-tile-src.html';

const HERE = dirname(fileURLToPath(import.meta.url));
const HAR_PATH = join(HERE, 'fixtures', 'spearfish-wms-mapml-tile.har');

/** Everything the demo fetches from GeoServer lives under this origin. */
const GEOSERVER_GLOB = 'http://localhost:8080/**';

const RECORD = process.env.RECORD_HAR === '1';

async function waitForMapReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      v.renderer.map.once('idle', done);
      setTimeout(done, 3000);
    });
  });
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

async function featureCount(page: Page, sourceId: string): Promise<number> {
  return page.evaluate((id: string) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getSource(id: string): { _data?: unknown } | undefined } };
    };
    const src = v.renderer.map.getSource(id) as
      | { _data?: { geojson?: { features?: unknown[] }; features?: unknown[] } }
      | undefined;
    const fc = (src?._data?.geojson ?? src?._data) as { features?: unknown[] } | undefined;
    return (fc?.features ?? []).length;
  }, sourceId);
}

/** Ordered link style-layer ids (raster runs + feature composite). */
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

test.describe('Spearfish WMS-bbox text/mapml tiles (recorded GeoServer)', () => {
  test.skip(
    !RECORD && !existsSync(HAR_PATH),
    'No recorded HAR yet — run `RECORD_HAR=1 npx playwright test tests/spearfish-wms-mapml-tile.spec.ts` with GeoServer up.'
  );

  test.beforeEach(async ({ page }) => {
    // RECORD: forward to live GeoServer and save. REPLAY: serve from HAR,
    // aborting any request the recording didn't capture (offline).
    await page.routeFromHAR(HAR_PATH, {
      url: GEOSERVER_GLOB,
      ...(RECORD
        ? { update: true, updateContent: 'attach' as const, updateMode: 'minimal' as const }
        : { notFound: 'abort' as const })
    });
  });

  test('renders raster runs + harvested features and answers a query, all offline', async ({
    page
  }) => {
    // Capture the tile document requests to prove the bbox-per-tile form.
    const tileDocs: string[] = [];
    page.on('request', (req: Request) => {
      const u = req.url();
      if (u.includes('localhost:8080') && /format=text%2Fmapml|format=text\/mapml/i.test(u)) {
        tileDocs.push(u);
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Features harvested from the per-tile documents.
    const sourceId = await waitForFeatureSourceId(page);
    expect(sourceId).toMatch(/^map-link-\d+::features$/);
    await expect
      .poll(() => featureCount(page, sourceId), { timeout: 10000 })
      .toBeGreaterThan(0);

    // Raster runs sit below the feature composite (painter order).
    const order = await linkLayerOrder(page);
    const firstRunIdx = order.findIndex((id) => /::run\d+$/.test(id));
    const firstFeatureIdx = order.findIndex((id) => /::features:/.test(id));
    expect(firstRunIdx).toBeGreaterThanOrEqual(0);
    expect(firstFeatureIdx).toBeGreaterThanOrEqual(0);
    expect(firstRunIdx).toBeLessThan(firstFeatureIdx);

    // At least one per-tile document was a bbox GetMap (WMS-bbox form).
    expect(tileDocs.some((u) => /bbox=/i.test(u))).toBe(true);

    // Query the DEM: click centre → GetFeatureInfo → popup. The recording
    // predates MapML.js scale parity, when the click was resolved against
    // the zoom-11 tile containing it; its GetFeatureInfo entry was
    // retargeted to the zoom-12 tile (the fixture's zoom) that the click
    // now resolves to, at the same ground point (x,y 126,185 at z11 =
    // 253,114 at z12). Re-record with GeoServer to refresh it.
    await clickMapCentre(page);
    await expect(page.locator('.maplibregl-popup')).toBeVisible({ timeout: 10000 });
  });
});
