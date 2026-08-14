import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * `<map-link rel="image">` pipeline tests — the MapLibre-native
 * counterpart to MapML.js's `test/e2e/layers/templatedImageLayer.test.js`.
 *
 * The upstream test binds to CBMTILE (non-OSMTILE, out of v1 scope) and
 * to Leaflet's `.mapml-image-container` DOM. What ports cleanly is the
 * *behaviour*: prove that the rel="image" template engine substitutes
 * the current viewport's bbox / width / height, that a fresh request
 * fires on every `moveend`, that PCRS and GCRS variants both resolve
 * their expected coordinate ranges, that the MapLibre `type: "image"`
 * source is what's installed, and that unsupported inputs
 * warn-and-skip rather than installing a broken layer.
 *
 * Fixture: [demo/wms-image.html](../demo/wms-image.html).
 */

const FIXTURE = '/demo/wms-image.html';

// 1x1 transparent PNG. Returned from intercepted fake-host requests so
// MapLibre's image source loads without retrying against a real WMS.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

interface ParsedWms {
  host: 'wms-pcrs' | 'wms-gcrs' | 'bad-axis';
  params: URLSearchParams;
}

function parseWmsRequest(url: string): ParsedWms | null {
  const m = /^https:\/\/(wms-pcrs|wms-gcrs|bad-axis)\.example\.test\/wms\?(.*)$/.exec(url);
  if (!m) return null;
  return {
    host: m[1] as ParsedWms['host'],
    params: new URLSearchParams(m[2])
  };
}

async function stubFakeHosts(page: Page): Promise<void> {
  const handler = (route: Route): Promise<void> =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
  await page.route('**/wms-pcrs.example.test/**', handler);
  await page.route('**/wms-gcrs.example.test/**', handler);
  await page.route('**/bad-axis.example.test/**', handler);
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
        map: {
          getStyle(): { sources: Record<string, { type: string }> };
        };
      };
    };
    const out: Record<string, string> = {};
    for (const [id, spec] of Object.entries(v.renderer.map.getStyle().sources)) {
      if (id.startsWith('map-link-')) out[id] = spec.type;
    }
    return out;
  });
}

test.describe('<map-link rel="image"> (WMS-shaped)', () => {
  test('initial request fires with viewport bbox + CSS-pixel WIDTH/HEIGHT', async ({ page }) => {
    await stubFakeHosts(page);

    const pcrsReqs: ParsedWms[] = [];
    const gcrsReqs: ParsedWms[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (!p) return;
      if (p.host === 'wms-pcrs') pcrsReqs.push(p);
      else if (p.host === 'wms-gcrs') gcrsReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await expect.poll(() => pcrsReqs.length).toBeGreaterThan(0);
    await expect.poll(() => gcrsReqs.length).toBeGreaterThan(0);

    const firstPcrs = pcrsReqs[0]!;
    const firstGcrs = gcrsReqs[0]!;

    // WIDTH / HEIGHT are the viewport CSS pixel dimensions.
    const viewportSize = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return { w: v.clientWidth, h: v.clientHeight };
    });
    expect(Number(firstPcrs.params.get('WIDTH'))).toBe(viewportSize.w);
    expect(Number(firstPcrs.params.get('HEIGHT'))).toBe(viewportSize.h);
    expect(Number(firstGcrs.params.get('WIDTH'))).toBe(viewportSize.w);
    expect(Number(firstGcrs.params.get('HEIGHT'))).toBe(viewportSize.h);

    // Every request carries a real BBOX.
    expect(firstPcrs.params.get('BBOX')).toMatch(/^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$/);
    expect(firstGcrs.params.get('BBOX')).toMatch(/^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$/);
  });

  test('PCRS variant sends BBOX in Web Mercator metres', async ({ page }) => {
    await stubFakeHosts(page);

    const pcrsReqs: ParsedWms[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (p?.host === 'wms-pcrs') pcrsReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => pcrsReqs.length).toBeGreaterThan(0);

    const [xmin, ymin, xmax, ymax] = pcrsReqs[0]!.params
      .get('BBOX')!
      .split(',')
      .map(Number) as [number, number, number, number];

    // Web Mercator wraps at ±20037508.342789244. Any real bbox at any
    // valid zoom falls inside this range with room to spare.
    const LIMIT = 20037509;
    for (const v of [xmin, ymin, xmax, ymax]) {
      expect(Math.abs(v)).toBeLessThan(LIMIT);
    }
    // West < east, south < north.
    expect(xmin).toBeLessThan(xmax);
    expect(ymin).toBeLessThan(ymax);

    // The fixture centers at lat=45, lon=-75. In Web Mercator that's
    // roughly (-8348961.8, 5621521.5). Assert we're at least in the
    // right hemisphere so a bug that inverts x/y or lat/lon fails
    // loudly.
    expect(xmin).toBeLessThan(0); // west of prime meridian
    expect(xmax).toBeLessThan(0); // still west of prime meridian at zoom 4
    expect(ymin).toBeGreaterThan(0); // northern hemisphere
    expect(ymax).toBeGreaterThan(0);
  });

  test('GCRS variant sends BBOX in longitude/latitude degrees', async ({ page }) => {
    await stubFakeHosts(page);

    const gcrsReqs: ParsedWms[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (p?.host === 'wms-gcrs') gcrsReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => gcrsReqs.length).toBeGreaterThan(0);

    const [west, south, east, north] = gcrsReqs[0]!.params
      .get('BBOX')!
      .split(',')
      .map(Number) as [number, number, number, number];

    // Degrees are bounded: lon ±180, lat ±85 (Web Mercator projection
    // limit — MapLibre clamps latitudes beyond that).
    expect(west).toBeGreaterThanOrEqual(-180);
    expect(east).toBeLessThanOrEqual(180);
    expect(south).toBeGreaterThanOrEqual(-85.06);
    expect(north).toBeLessThanOrEqual(85.06);
    expect(west).toBeLessThan(east);
    expect(south).toBeLessThan(north);

    // Fixture centre (-75, 45) must be inside the bbox.
    expect(west).toBeLessThan(-75);
    expect(east).toBeGreaterThan(-75);
    expect(south).toBeLessThan(45);
    expect(north).toBeGreaterThan(45);
  });

  test('moveend triggers a fresh request with a new bbox', async ({ page }) => {
    await stubFakeHosts(page);

    const requestBboxes: string[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (p?.host === 'wms-pcrs') {
        const bbox = p.params.get('BBOX');
        if (bbox) requestBboxes.push(bbox);
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => requestBboxes.length).toBeGreaterThan(0);
    const initialBbox = requestBboxes[0];

    // Pan the map to a completely different centre.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { jumpTo: (o: { center: [number, number]; zoom: number }) => void } };
      };
      v.renderer.map.jumpTo({ center: [10, 60], zoom: 5 });
    });

    // Wait for a new request with a different bbox.
    await expect
      .poll(() => requestBboxes.find((b) => b !== initialBbox), { timeout: 3000 })
      .toBeTruthy();
  });

  test('installs a MapLibre `type: "image"` source, not raster/geojson', async ({ page }) => {
    await stubFakeHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBe(2);

    const types = await sourceTypes(page);
    const values = Object.values(types);
    expect(values).toHaveLength(2);
    for (const t of values) {
      expect(t).toBe('image');
    }
  });

  test('removing a <map-layer> tears down the image source', async ({ page }) => {
    await stubFakeHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBe(2);

    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-pcrs"]')?.remove();
    });

    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBe(1);
    const types = await sourceTypes(page);
    // The GCRS variant's source stays; the PCRS one is gone.
    expect(Object.keys(types)).toHaveLength(1);
  });

  test('license link surfaces in the attribution popover', async ({ page }) => {
    await stubFakeHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBe(2);

    // Force the compact <details> open — MapLibre keeps the popover
    // collapsed by default, so `.maplibregl-ctrl-attrib-inner` is
    // hidden until the summary button is toggled. The control lives
    // in the viewer's shadow root (matches how other attribution
    // tests reach it).
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const details = v?.shadowRoot?.querySelector<HTMLDetailsElement>(
        '.maplibregl-ctrl-attrib'
      );
      if (details) {
        details.open = true;
        details.classList.add('maplibregl-compact-show');
      }
    });

    // The attribution popover now includes the sacred Maps4HTML
    // prefix + every registered source's attribution. Our license
    // link's href surfaces verbatim; matching on it keeps the
    // assertion stable regardless of MapLibre's own prefix
    // formatting.
    const attributionHtml = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      return (
        v?.shadowRoot?.querySelector('.maplibregl-ctrl-attrib-inner')?.innerHTML ??
        null
      );
    });
    expect(attributionHtml).toContain('example.test/license');
  });

  test('unsupported <map-input> shape (tilematrix column on rel="image") warns and installs no layer', async ({ page }) => {
    await stubFakeHosts(page);

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBe(2);
    const before = (await layerIds(page)).length;

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="bad-axis"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    await expect
      .poll(() =>
        warnings.find(
          (w) => /rel="image"/i.test(w) && /not a recognised/i.test(w)
        )
      )
      .toBeTruthy();

    await page.waitForTimeout(100);
    expect((await layerIds(page)).length).toBe(before);

    // And no bad-axis request should ever fire.
    const badReqs: string[] = [];
    page.on('request', (req: Request) => {
      if (/bad-axis\.example\.test/.test(req.url())) badReqs.push(req.url());
    });
    await page.waitForTimeout(100);
    expect(badReqs).toEqual([]);
  });

  test('globe view clamps image-source latitudes to the Web Mercator limit', async ({
    page
  }) => {
    await stubFakeHosts(page);

    // MapLibre's image source rejects corner latitudes beyond the Web
    // Mercator projection limit (±85.05112878°) with
    // "x=…, y=…, z=… outside of bounds". The globe (and very wide
    // mercator views) reports getBounds() latitudes up to ±90°, so the
    // rel="image" pipeline must clamp its GCRS corners before handing
    // them to MapLibre. This reproduces the reported crash and asserts
    // the clamp keeps it from happening.
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(String(err.message)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    const gcrsReqs: ParsedWms[] = [];
    page.on('request', (req: Request) => {
      const p = parseWmsRequest(req.url());
      if (p?.host === 'wms-gcrs') gcrsReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBe(2);

    // Switch to the globe and zoom right out; getBounds() now spans past
    // ±85° latitude.
    await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { once: (e: string, cb: () => void) => void } };
        setView: (o: { view: string; zoom: number }) => void;
      };
      await new Promise<void>((res) => {
        v.renderer.map.once('moveend', res);
        v.setView({ view: 'globe', zoom: 0 });
      });
    });

    // A fresh GCRS request must have fired for the wide view.
    await expect.poll(() => gcrsReqs.length).toBeGreaterThan(1);

    const latest = gcrsReqs[gcrsReqs.length - 1]!;
    const [, south, , north] = latest.params
      .get('BBOX')!
      .split(',')
      .map(Number) as [number, number, number, number];

    // Corner latitudes are clamped to the Mercator limit even though the
    // globe's own bounds run to ±90°.
    expect(north).toBeLessThanOrEqual(85.06);
    expect(south).toBeGreaterThanOrEqual(-85.06);

    // Give MapLibre a beat to finish loading the image source and run
    // setCoordinates; the out-of-bounds throw (if any) surfaces async.
    await page.waitForTimeout(200);
    expect(
      errors.filter((e) => /outside of bounds/i.test(e))
    ).toEqual([]);
  });

  test('missing `tref` warns and installs no image layer', async ({ page }) => {
    await stubFakeHosts(page);

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => layerIds(page).then((ids) => ids.length)).toBe(2);
    const before = (await layerIds(page)).length;

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="no-tref"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    await expect
      .poll(() =>
        warnings.find((w) => /rel="image"/i.test(w) && /missing `tref`/i.test(w))
      )
      .toBeTruthy();

    await page.waitForTimeout(50);
    expect((await layerIds(page)).length).toBe(before);
  });
});
