import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * `<map-link rel="tile">` WMS-per-tile pipeline tests. Covers the
 * shape where each tile URL is a WMS `GetMap` parameterised by a
 * PCRS (or GCRS) bbox, driven by four viewport-corner `<map-input>`s
 * with `position="…"`. The renderer wraps this behind a
 * `mapmlwmstile://` protocol handler that substitutes each tile's
 * bbox at request time.
 *
 * Companion to `wms-image.spec.ts` (single-image variant); flips
 * the WMS-GetMap-per-tile half of upstream `TemplatedTileLayer`
 * from "partially covered" to "covered at OSMTILE".
 */

const FIXTURE = '/demo/wms-tile.html';

// 1x1 transparent PNG. Returned from intercepted fake-host requests so
// MapLibre's raster source decodes without retrying against a real WMS.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

interface ParsedWms {
  host: 'wmstile-pcrs' | 'wmstile-gcrs' | 'wmstile-bad';
  params: URLSearchParams;
}

function parseWmsRequest(url: string): ParsedWms | null {
  const m = /^https:\/\/(wmstile-pcrs|wmstile-gcrs|wmstile-bad)\.example\.test\/wms\?(.*)$/.exec(url);
  if (!m) return null;
  return {
    host: m[1] as ParsedWms['host'],
    params: new URLSearchParams(m[2])
  };
}

async function stubFakeHosts(page: Page): Promise<void> {
  const handler = (route: Route): Promise<void> =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
  await page.route('**/wmstile-pcrs.example.test/**', handler);
  await page.route('**/wmstile-gcrs.example.test/**', handler);
  await page.route('**/wmstile-bad.example.test/**', handler);
}

async function layerIds(page: Page): Promise<string[]> {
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

async function sourceTypes(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: { getStyle(): { sources: Record<string, { type: string }> } };
      };
    };
    const out: Record<string, string> = {};
    for (const [id, spec] of Object.entries(v.renderer.map.getStyle().sources)) {
      if (id.startsWith('map-link-')) out[id] = spec.type;
    }
    return out;
  });
}

test.describe('<map-link rel="tile"> (WMS-per-tile)', () => {
  test('initial tile requests fire with per-tile BBOX in Web Mercator metres', async ({ page }) => {
    await stubFakeHosts(page);

    const pcrsReqs: ParsedWms[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (p?.host === 'wmstile-pcrs') pcrsReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // A raster tile layer fetches multiple tiles per view. Wait for
    // at least a couple so we can compare their bboxes.
    await expect.poll(() => pcrsReqs.length, { timeout: 5000 }).toBeGreaterThanOrEqual(2);

    for (const req of pcrsReqs) {
      // Each request carries a well-formed BBOX and the fixed
      // request boilerplate (SERVICE, VERSION, CRS…).
      expect(req.params.get('SERVICE')).toBe('WMS');
      expect(req.params.get('REQUEST')).toBe('GetMap');
      expect(req.params.get('CRS')).toBe('EPSG:3857');
      const bbox = req.params.get('BBOX');
      expect(bbox).toMatch(/^-?[\d.eE+-]+,-?[\d.eE+-]+,-?[\d.eE+-]+,-?[\d.eE+-]+$/);
      const [xmin, ymin, xmax, ymax] = bbox!.split(',').map(Number) as [
        number,
        number,
        number,
        number
      ];
      // Web Mercator wraps at ±20037508.342789244.
      const LIMIT = 20037509;
      for (const v of [xmin, ymin, xmax, ymax]) {
        expect(Math.abs(v)).toBeLessThan(LIMIT);
      }
      // West < east, south < north — the corner map must be wired
      // in the right order.
      expect(xmin).toBeLessThan(xmax);
      expect(ymin).toBeLessThan(ymax);
    }

    // Distinct tiles get distinct bboxes (per-tile substitution,
    // not viewport-wide constant).
    const uniqueBboxes = new Set(pcrsReqs.map((r) => r.params.get('BBOX')!));
    expect(uniqueBboxes.size).toBeGreaterThan(1);

    // Every tile's bbox is a valid OSMTILE tile: square in PCRS
    // metres, with side length equal to `40075016.686 / 2^z` for
    // some integer z. This is what proves the corner-token
    // substitution + `osmtileTilematrixToPcrs` math is correct.
    for (const req of pcrsReqs) {
      const [w, s, e, n] = req.params.get('BBOX')!.split(',').map(Number) as [
        number,
        number,
        number,
        number
      ];
      const width = e - w;
      const height = n - s;
      expect(width).toBeCloseTo(height, 3);
      const zGuess = Math.log2(40075016.686 / width);
      expect(Math.abs(zGuess - Math.round(zGuess))).toBeLessThan(0.01);
    }
  });

  test('GCRS variant sends per-tile BBOX in longitude/latitude degrees', async ({ page }) => {
    await stubFakeHosts(page);

    const gcrsReqs: ParsedWms[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (p?.host === 'wmstile-gcrs') gcrsReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => gcrsReqs.length, { timeout: 5000 }).toBeGreaterThanOrEqual(2);

    for (const req of gcrsReqs) {
      const bbox = req.params.get('BBOX');
      expect(bbox).toMatch(/^-?[\d.eE+-]+,-?[\d.eE+-]+,-?[\d.eE+-]+,-?[\d.eE+-]+$/);
      const [w, s, e, n] = bbox!.split(',').map(Number) as [
        number,
        number,
        number,
        number
      ];
      // Degrees range — MapLibre clamps Web Mercator latitudes to
      // ±85.05...°.
      expect(w).toBeGreaterThanOrEqual(-180.001);
      expect(e).toBeLessThanOrEqual(180.001);
      expect(s).toBeGreaterThanOrEqual(-85.06);
      expect(n).toBeLessThanOrEqual(85.06);
      expect(w).toBeLessThan(e);
      expect(s).toBeLessThan(n);
    }
  });

  test('moveend triggers fresh tile requests with new bboxes', async ({ page }) => {
    await stubFakeHosts(page);

    const bboxes: string[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (p?.host === 'wmstile-pcrs') {
        const b = p.params.get('BBOX');
        if (b) bboxes.push(b);
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => bboxes.length, { timeout: 5000 }).toBeGreaterThan(0);

    const initialSet = new Set(bboxes);

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { jumpTo: (o: { center: [number, number]; zoom: number }) => void };
        };
      };
      v.renderer.map.jumpTo({ center: [140, -30], zoom: 4 });
    });

    // A new bbox that wasn't in the initial pan will land — the
    // hemisphere flip guarantees it.
    await expect
      .poll(() => bboxes.some((b) => !initialSet.has(b)), { timeout: 5000 })
      .toBeTruthy();
  });

  test('installs a raster tile layer (not image / geojson)', async ({ page }) => {
    await stubFakeHosts(page);

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBeGreaterThanOrEqual(2);

    const types = await sourceTypes(page);
    for (const [id, type] of Object.entries(types)) {
      expect(id).toMatch(/^map-link-/);
      expect(type).toBe('raster');
    }
  });

  test('unsupported input axis/units warn and skip', async ({ page }) => {
    await stubFakeHosts(page);

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Inject a bad-axis extent at runtime and wait for the warning
    // to surface. `axis="northing" units="pcrs"` without a `position`
    // attribute (viewport corner) and without a `value` attribute
    // (static) is neither a tile-index token, nor a bbox corner,
    // nor a static substitution — the evaluator rejects it.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      const layer = document.createElement('map-layer');
      layer.setAttribute('label', 'Bad');
      layer.setAttribute('checked', '');
      layer.innerHTML = `
        <map-extent units="OSMTILE" checked>
          <map-input name="z" type="zoom" min="0" max="18"></map-input>
          <map-input name="bad" type="location" units="pcrs" axis="northing"></map-input>
          <map-link rel="tile" tref="https://wmstile-bad.example.test/wms?N={bad}"></map-link>
        </map-extent>
      `;
      viewer.appendChild(layer);
    });

    await expect
      .poll(() => warnings.find((w) => /rel="tile"/i.test(w)), { timeout: 3000 })
      .toBeTruthy();
  });
});
