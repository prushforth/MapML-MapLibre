import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * Raster-tile pipeline tests — the OSMTILE-flavoured port of the upstream
 * MapML.js suites that pin URL-template + tile-fetch correctness:
 *   - test/e2e/layers/staticTileLayer.test.js
 *   - test/e2e/layers/clientTemplatedTileLayer.test.js
 *   - test/e2e/layers/templatedTileLayer.test.js
 *   - test/e2e/core/tms.test.js
 *
 * The upstream tests are tightly bound to features outside the v1 scope
 * (`<map-tile>`, CBMTILE/WGS84 projections, `text/mapml` tile type, Leaflet
 * DOM probes). What ports cleanly is the *spirit*: prove the URL-template
 * engine rewrites author-chosen variable names to MapLibre-native tokens,
 * that the `tms` attribute reverses the y axis at the network layer, that
 * each `<map-link rel="tile">` installs its own renderer source/layer, and
 * that unsupported template inputs warn-and-skip rather than installing a
 * broken layer.
 *
 * Fixture: [demo/raster-tiles.html](../demo/raster-tiles.html).
 */

const FIXTURE = '/demo/raster-tiles.html';

// 1x1 transparent PNG. Returned from intercepted fake-host requests so
// MapLibre treats the tile as loaded and doesn't keep retrying.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const TILE_RE = /^https:\/\/(xyz|tms|badtype|badaxis)\.example\.test\/(\d+)\/(\d+)\/(\d+)\.(?:png|mapml)$/;

interface ParsedTile {
  host: 'xyz' | 'tms' | 'badtype' | 'badaxis';
  z: number;
  a: number; // second URL segment (col or x)
  b: number; // third URL segment (row or y)
}

function parseTileUrl(url: string): ParsedTile | null {
  const m = TILE_RE.exec(url);
  if (!m) return null;
  return {
    host: m[1] as ParsedTile['host'],
    z: Number(m[2]),
    a: Number(m[3]),
    b: Number(m[4])
  };
}

async function stubFakeHosts(page: Page): Promise<void> {
  const handler = (route: Route): Promise<void> =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
  await page.route('**/xyz.example.test/**', handler);
  await page.route('**/tms.example.test/**', handler);
  await page.route('**/badtype.example.test/**', handler);
  await page.route('**/badaxis.example.test/**', handler);
}

async function rasterLayerCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
    };
    return v.renderer.map.getStyle().layers.filter((l) => l.id.startsWith('map-link-')).length;
  });
}

test.describe('raster tile pipeline', () => {
  test('author-named template variables produce correctly-rewritten tile URLs', async ({ page }) => {
    await stubFakeHosts(page);

    const xyzRequests: ParsedTile[] = [];
    page.on('request', (req: Request) => {
      const parsed = parseTileUrl(req.url());
      if (parsed?.host === 'xyz') xyzRequests.push(parsed);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Poll until at least one xyz tile request has fired with valid
    // integer coordinates inside the layer's declared zoom range.
    await expect.poll(() => xyzRequests.length).toBeGreaterThan(0);

    for (const t of xyzRequests) {
      expect.soft(t.z, `zoom out of declared 0..6 range: ${t.z}`).toBeGreaterThanOrEqual(0);
      expect.soft(t.z).toBeLessThanOrEqual(6);
      const max = (1 << t.z) - 1;
      expect.soft(t.a, `col out of [0, ${max}]: ${t.a}`).toBeGreaterThanOrEqual(0);
      expect.soft(t.a).toBeLessThanOrEqual(max);
      expect.soft(t.b, `row out of [0, ${max}]: ${t.b}`).toBeGreaterThanOrEqual(0);
      expect.soft(t.b).toBeLessThanOrEqual(max);
    }
  });

  test('the `tms` attribute inverts the y row in requested tile URLs', async ({ page }) => {
    await stubFakeHosts(page);

    // Collect every tile request from each host as a "z:x:y" string. The
    // two layers cover the same viewport, so after canonicalising the tms
    // y back through the inversion `y_canonical = (2^z - 1) - y_tms`, the
    // canonical tile sets must match the xyz set exactly.
    const xyz = new Set<string>();
    const tms = new Set<string>();
    page.on('request', (req: Request) => {
      const t = parseTileUrl(req.url());
      if (!t) return;
      const key = `${t.z}:${t.a}:${t.b}`;
      if (t.host === 'xyz') xyz.add(key);
      else if (t.host === 'tms') tms.add(key);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Wait for both hosts to have responded with at least a tile each,
    // then give the renderer a beat to settle so the two sets are stable.
    await expect.poll(() => xyz.size).toBeGreaterThan(0);
    await expect.poll(() => tms.size).toBeGreaterThan(0);
    await page.waitForTimeout(500);

    const tmsCanonical = new Set<string>();
    for (const k of tms) {
      const [zStr, xStr, yStr] = k.split(':');
      const z = Number(zStr);
      const x = Number(xStr);
      const y = Number(yStr);
      tmsCanonical.add(`${z}:${x}:${(1 << z) - 1 - y}`);
    }

    // Canonical tile sets must be equal (both layers see the same viewport).
    expect([...tmsCanonical].sort()).toEqual([...xyz].sort());

    // And the raw sets must differ — proves TMS inversion actually happened
    // rather than us picking a viewport whose y range is symmetric under
    // the inversion.
    const symmetric = [...xyz].every((k) => tms.has(k));
    expect(
      symmetric,
      `xyz and tms requested identical raw tile coords; viewport is symmetric ` +
        `under TMS inversion. xyz=${[...xyz].sort().join(',')}`
    ).toBe(false);
  });

  test('at zoom 1, TMS tile URLs cover the world with the expected row segments (upstream tms.test.js parity)', async ({
    page
  }) => {
    // Port of MapML.js `test/e2e/core/tms.test.js`. Upstream loads a
    // WGS84 fixture at map zoom 1 and asserts the DOM tile-group
    // paint order:
    //   1/0/1, 1/0/0, 1/1/1, 1/1/0   (z/col/row)
    //
    // MapLibre paints tiles onto a WebGL canvas, so DOM paint-order
    // isn't observable — but the URL-space claim survives: with the
    // `tms` attribute, the four world-covering tiles at zoom 1 are
    // requested with exactly those {z}/{col}/{row} segments, as a
    // set. (The general "row is inverted for asymmetric viewports"
    // invariant is pinned by the zoom-3 test above; at zoom 1 the
    // world-covering set is symmetric under inversion, so this test
    // matches the upstream expectation literally rather than proving
    // inversion.)
    //
    // Uses map zoom 0 because MapLibre offsets requested tile zoom
    // by +log2(512/tileSize) for 256px raster sources — so map zoom 0
    // requests tile zoom 1 (4 world tiles), matching Leaflet's
    // "map zoom == tile zoom" convention that the upstream test
    // relies on.
    await stubFakeHosts(page);

    const xyzZ1 = new Set<string>();
    const tmsZ1 = new Set<string>();
    page.on('request', (req: Request) => {
      const t = parseTileUrl(req.url());
      if (!t || t.z !== 1) return;
      const key = `${t.z}/${t.a}/${t.b}`;
      if (t.host === 'xyz') xyzZ1.add(key);
      else if (t.host === 'tms') tmsZ1.add(key);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Zoom out to a world-covering view so both rows and both columns
    // of the zoom-1 tile pyramid intersect the viewport.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(0, 0, 0);
    });

    // Wait for the full 2×2 world at zoom 1 to be requested by both
    // hosts. This is the URL-space equivalent of upstream's DOM-
    // ordering assertion: the exact four tile triples are requested.
    const expectedZ1 = ['1/0/0', '1/0/1', '1/1/0', '1/1/1'];
    await expect.poll(() => xyzZ1.size).toBe(4);
    await expect.poll(() => tmsZ1.size).toBe(4);
    expect([...tmsZ1].sort()).toEqual(expectedZ1);
    expect([...xyzZ1].sort()).toEqual(expectedZ1);
  });

  test('each <map-link rel="tile"> installs its own raster source/layer', async ({ page }) => {
    await stubFakeHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Wait until the renderer has installed both layers.
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      const layers = v?.renderer?.map?.getStyle().layers ?? [];
      return layers.filter((l) => l.id.startsWith('map-link-')).length === 2;
    });

    // Each layer has its own source — count distinct sources, too.
    const distinctSources = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { layers: Array<{ id: string; source?: string }> } };
        };
      };
      const sources = new Set<string>();
      for (const l of v.renderer.map.getStyle().layers) {
        if (l.id.startsWith('map-link-') && l.source) sources.add(l.source);
      }
      return sources.size;
    });
    expect(distinctSources).toBe(2);
  });

  test('unsupported tile `type` (application/json) warns and installs no renderer layer', async ({ page }) => {
    await stubFakeHosts(page);

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return (v?.renderer?.map?.getStyle().layers ?? []).filter((l) => l.id.startsWith('map-link-')).length === 2;
    });
    const before = await rasterLayerCount(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="bad-type"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    await expect
      .poll(() => warnings.find((w) => /unsupported type/i.test(w) && /application\/json/.test(w)))
      .toBeTruthy();

    // Give the renderer a microtask to (not) install the layer.
    await page.waitForTimeout(50);
    expect(await rasterLayerCount(page)).toBe(before);

    // And: no badtype.example.test request should have fired.
    const badTypeReqs: string[] = [];
    page.on('request', (req: Request) => {
      if (/badtype\.example\.test/.test(req.url())) badTypeReqs.push(req.url());
    });
    await page.waitForTimeout(100);
    expect(badTypeReqs).toEqual([]);
  });

  test('missing `tref` warns and installs no renderer layer', async ({ page }) => {
    await stubFakeHosts(page);

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return (v?.renderer?.map?.getStyle().layers ?? []).filter((l) => l.id.startsWith('map-link-')).length === 2;
    });
    const before = await rasterLayerCount(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="no-tref"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    await expect.poll(() => warnings.find((w) => /missing `tref`/i.test(w))).toBeTruthy();
    await page.waitForTimeout(50);
    expect(await rasterLayerCount(page)).toBe(before);
  });

  test('unsupported axis/units (gcrs longitude/latitude) warns and installs no renderer layer', async ({ page }) => {
    await stubFakeHosts(page);

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return (v?.renderer?.map?.getStyle().layers ?? []).filter((l) => l.id.startsWith('map-link-')).length === 2;
    });
    const before = await rasterLayerCount(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="bad-axis"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    await expect
      .poll(() => warnings.find((w) => /not yet supported/i.test(w) && /gcrs|longitude|latitude/i.test(w)))
      .toBeTruthy();
    await page.waitForTimeout(50);
    expect(await rasterLayerCount(page)).toBe(before);
  });

  test('omitting `type` defaults to image/* and installs a raster layer', async ({ page }) => {
    // MapML.js's `get type()` returns `image/*` when the attribute is
    // absent, so a plain `<map-link rel="tile">` with just a `tref`
    // must Just Work — no warning, and a new renderer layer.
    await stubFakeHosts(page);
    await page.route('**/notype.example.test/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return (v?.renderer?.map?.getStyle().layers ?? []).filter((l) => l.id.startsWith('map-link-')).length === 2;
    });
    const before = await rasterLayerCount(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="no-type"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // Wait for the new layer to install.
    await expect
      .poll(() => rasterLayerCount(page), { timeout: 5000 })
      .toBe(before + 1);

    // No "unsupported type" warning fired for the no-type link.
    expect(
      warnings.find((w) => /unsupported type/i.test(w) && /notype|"image\/\*"/i.test(w))
    ).toBeUndefined();

    // And the getter reports the image/* default programmatically.
    const reflected = await page.evaluate(() => {
      const link = document
        .querySelector('map-layer[data-testid="lyr-notype"]')
        ?.querySelector('map-link[rel="tile"]') as unknown as { type?: string } | null;
      return link?.type ?? null;
    });
    expect(reflected).toBe('image/*');
  });

  test('bbox-per-tile layer with no <map-input type="zoom"> still installs a layer and fetches tiles (upstream #669 parity)', async ({
    page
  }) => {
    // Port of MapML.js issue #669 / templatedTileLayer.test.js's
    // "Templated tile layer works without <map-input> for zoom level".
    // Upstream asserts the layer survives (stays listed in the layer
    // control) despite the extent declaring no zoom input. Here the
    // renderer-truth equivalent: the bbox-per-tile (WMS GetMap) link
    // installs its own `map-link-*` layer and its `mapmlwmstile://`
    // handler fetches tiles from the fake host — proving zoom is
    // derived from each tile's bbox rather than requiring a
    // `<map-input type="zoom">`.
    await stubFakeHosts(page);
    const nozoomRequests: string[] = [];
    await page.route('**/nozoom.example.test/**', (route: Route) => {
      nozoomRequests.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
    });

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return (v?.renderer?.map?.getStyle().layers ?? []).filter((l) => l.id.startsWith('map-link-')).length === 2;
    });
    const before = await rasterLayerCount(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="no-zoom-input"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // The layer installs even though its extent declares no zoom input.
    await expect
      .poll(() => rasterLayerCount(page), { timeout: 5000 })
      .toBe(before + 1);

    // And it actually fetches tiles from the bbox WMS endpoint.
    await expect.poll(() => nozoomRequests.length, { timeout: 5000 }).toBeGreaterThan(0);

    // Every request carries a well-formed 4-number bbox (the corner
    // tokens were substituted per tile), and no template-evaluation
    // warning fired for the missing zoom input.
    for (const url of nozoomRequests) {
      const bbox = new URL(url).searchParams.get('bbox');
      expect(bbox).not.toBeNull();
      const parts = (bbox ?? '').split(',').map(Number);
      expect(parts).toHaveLength(4);
      expect(parts.every((n) => Number.isFinite(n))).toBe(true);
    }
    expect(
      warnings.find((w) => /nozoom/i.test(w) || /no <map-input/i.test(w))
    ).toBeUndefined();
  });
});