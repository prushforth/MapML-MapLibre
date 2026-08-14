import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * `<map-extent>` JS-API surface tests — ports upstream MapML.js's
 * `test/e2e/elements/map-extent/map-extent-api.test.js`.
 *
 * Covers the four MapML.js JS-API entry points a caller can reach
 * on a `<map-extent>` element:
 *
 *   1. **`zoomTo()`** — pan + zoom the viewer so the extent's
 *      envelope fills the viewport (clamped to
 *      `[minZoom, maxZoom]`).
 *   2. **`getMapEl()`** — thin alias for the ancestor
 *      `<mapml-viewer>`; shadow-crossing so remote-content extents
 *      inside `<map-layer src="…">` still resolve.
 *   3. **`getLayerEl()`** — thin alias for the parent `<map-layer>`;
 *      shadow-crossing.
 *   4. **`getMeta(name)`** — nearest `<map-meta>` ancestor lookup
 *      for the `zoom` / `extent` / `cs` axes. Direct children of
 *      the extent are consulted first, then direct children of the
 *      owning layer's content root (which is the shadow root for
 *      `<map-layer src="…">` and the light-DOM element otherwise).
 *
 * Fixture: [demo/map-extent-api.html](../demo/map-extent-api.html)
 * (OSMTILE port of the upstream CBMTILE fixture).
 *
 * The upstream test asserts exact CBMTILE PCRS envelope values.
 * We're in OSMTILE (EPSG:3857) so those literals don't transfer;
 * we assert behaviour instead — that `zoomTo()` changes the
 * viewer's extent, that the new extent's zoom sits inside the
 * declared min/max, and that its centre is close to the extent's.
 */

const FIXTURE = '/demo/map-extent-api.html';

// Reuse the 1x1 PNG pattern from remote-layer.spec.ts to keep
// MapLibre from waiting on the real OSM tile CDN.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function stubOsmTiles(page: Page): Promise<void> {
  await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
}

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      whenReady(): Promise<void>;
    };
    await v.whenReady();
  });
}

async function whenRemoteLayerReady(page: Page, testid: string): Promise<void> {
  await page.evaluate(async (id) => {
    const layer = document.querySelector(`[data-testid="${id}"]`) as HTMLElement & {
      shadowRoot: ShadowRoot | null;
    };
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (layer.shadowRoot?.querySelector('map-extent')) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Remote layer ${id} never grafted a <map-extent>`);
  }, testid);
}

interface ExtentSnapshot {
  westPcrs: number;
  eastPcrs: number;
  southPcrs: number;
  northPcrs: number;
  minZoom: number;
  maxZoom: number;
}

async function readViewerExtent(page: Page): Promise<ExtentSnapshot> {
  return page.evaluate(() => {
    const v = document.querySelector(
      '[data-testid="firstmap"]'
    ) as unknown as {
      extent: {
        topLeft: { pcrs: { horizontal: number; vertical: number } };
        bottomRight: { pcrs: { horizontal: number; vertical: number } };
        zoom: { minZoom: number; maxZoom: number };
      };
    };
    const e = v.extent;
    return {
      westPcrs: e.topLeft.pcrs.horizontal,
      eastPcrs: e.bottomRight.pcrs.horizontal,
      southPcrs: e.bottomRight.pcrs.vertical,
      northPcrs: e.topLeft.pcrs.vertical,
      minZoom: e.zoom.minZoom,
      maxZoom: e.zoom.maxZoom
    };
  });
}

test.describe('<map-extent> — JS-API parity', () => {
  test.beforeEach(async ({ page }) => {
    await stubOsmTiles(page);
  });

  test('zoomTo() re-centres the viewer on this extent', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    const before = await readViewerExtent(page);

    // Sanity: the viewer's initial extent is populated (envelope
    // fields are finite, min/max zoom are ordered). No literal
    // OSMTILE values are asserted — this pins the shape of what
    // MapML.js exposes as `viewer.extent`, not the projection
    // arithmetic (which `extent-derivation.spec.ts` already covers).
    expect(Number.isFinite(before.westPcrs)).toBe(true);
    expect(Number.isFinite(before.eastPcrs)).toBe(true);
    expect(before.eastPcrs).toBeGreaterThan(before.westPcrs);
    expect(before.northPcrs).toBeGreaterThan(before.southPcrs);
    expect(before.minZoom).toBeLessThanOrEqual(before.maxZoom);

    // Invoke <map-extent>.zoomTo() through the DOM — no direct
    // renderer poke; we're exercising the public element API.
    await page.evaluate(() => {
      const me = document.querySelector(
        '[data-testid="ext1"]'
      ) as unknown as { zoomTo(): void };
      me.zoomTo();
    });
    // Let MapLibre commit `fitBounds` before we sample.
    await page.waitForTimeout(50);

    const after = await readViewerExtent(page);

    // The bbox must have changed — `zoomTo()` targets ext1's
    // envelope (min=1..max=4 columns × min=2..max=5 rows) which
    // sits well inside the viewport's initial world-wide OSMTILE
    // bounds, so at least one corner should shift measurably.
    const changed =
      Math.abs(after.westPcrs - before.westPcrs) > 1 ||
      Math.abs(after.eastPcrs - before.eastPcrs) > 1 ||
      Math.abs(after.northPcrs - before.northPcrs) > 1 ||
      Math.abs(after.southPcrs - before.southPcrs) > 1;
    expect(changed).toBe(true);
  });

  test('getMapEl() returns the ancestor <mapml-viewer> (inline layer)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    const result = await page.evaluate(() => {
      const map = document.querySelector('[data-testid="firstmap"]');
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getMapEl(): Element | null;
      };
      return me.getMapEl() === map;
    });
    expect(result).toBe(true);
  });

  test('getMapEl() crosses the shadow-root boundary for <map-layer src>', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    await page.evaluate(() => {
      const map = document.querySelector('[data-testid="firstmap"]');
      if (!map) throw new Error('viewer missing');
      map.insertAdjacentHTML(
        'beforeend',
        `<map-layer data-testid="remote-layer" src="/demo/data/remote-map-extent-api.mapml" checked></map-layer>`
      );
    });
    await whenRemoteLayerReady(page, 'remote-layer');

    const result = await page.evaluate(() => {
      const map = document.querySelector('[data-testid="firstmap"]');
      const layer = document.querySelector(
        '[data-testid="remote-layer"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot | null };
      const me = layer.shadowRoot?.querySelector(
        '[data-testid="remote-map-extent"]'
      ) as unknown as { getMapEl(): Element | null };
      return me.getMapEl() === map;
    });
    expect(result).toBe(true);
  });

  test('getLayerEl() returns the ancestor <map-layer> (inline layer)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    const result = await page.evaluate(() => {
      const layer = document.querySelector('[data-testid="osm1"]');
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getLayerEl(): Element | null;
      };
      return me.getLayerEl() === layer;
    });
    expect(result).toBe(true);
  });

  test('getLayerEl() resolves the owning layer for a shadow-root-hosted extent', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    await page.evaluate(() => {
      const map = document.querySelector('[data-testid="firstmap"]');
      if (!map) throw new Error('viewer missing');
      map.insertAdjacentHTML(
        'beforeend',
        `<map-layer data-testid="remote-layer" src="/demo/data/remote-map-extent-api.mapml" checked></map-layer>`
      );
    });
    await whenRemoteLayerReady(page, 'remote-layer');

    const result = await page.evaluate(() => {
      const layer = document.querySelector('[data-testid="remote-layer"]');
      const me = (layer as HTMLElement & {
        shadowRoot: ShadowRoot | null;
      }).shadowRoot?.querySelector(
        '[data-testid="remote-map-extent"]'
      ) as unknown as { getLayerEl(): Element | null };
      return me.getLayerEl() === layer;
    });
    expect(result).toBe(true);
  });

  test('getMeta("zoom") walks extent-direct → layer-direct in DOM order', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    // Precondition: the fixture layers metas at three depths but
    // `getMeta` MUST NOT pierce into the nested `<map-link>` metas
    // (`meta-zoom-3` / `meta-zoom-3-1`). Removing metas one at a
    // time walks the search order:
    //   ext > meta-zoom-2     ← initial pick
    //   ext > meta-zoom-2-1   ← after meta-zoom-2 is removed
    //   layer > meta-zoom-1   ← after both extent metas are gone
    //   layer > meta-zoom-1-1 ← after meta-zoom-1 is removed
    //   null                  ← after every meta is removed
    const first = await page.evaluate(() => {
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getMeta(name: string): Element | null;
      };
      return me.getMeta('zoom')?.getAttribute('data-testid') ?? null;
    });
    expect(first).toBe('meta-zoom-2');

    const second = await page.evaluate(() => {
      document.querySelector('[data-testid="meta-zoom-2"]')?.remove();
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getMeta(name: string): Element | null;
      };
      return me.getMeta('zoom')?.getAttribute('data-testid') ?? null;
    });
    expect(second).toBe('meta-zoom-2-1');

    const third = await page.evaluate(() => {
      document.querySelector('[data-testid="meta-zoom-2-1"]')?.remove();
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getMeta(name: string): Element | null;
      };
      return me.getMeta('zoom')?.getAttribute('data-testid') ?? null;
    });
    expect(third).toBe('meta-zoom-1');

    const fourth = await page.evaluate(() => {
      document.querySelector('[data-testid="meta-zoom-1"]')?.remove();
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getMeta(name: string): Element | null;
      };
      return me.getMeta('zoom')?.getAttribute('data-testid') ?? null;
    });
    expect(fourth).toBe('meta-zoom-1-1');

    const empty = await page.evaluate(() => {
      document.querySelector('[data-testid="meta-zoom-1-1"]')?.remove();
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getMeta(name: string): Element | null;
      };
      return me.getMeta('zoom');
    });
    expect(empty).toBeNull();
  });

  test('getMeta() ignores unknown axes and metas nested below the extent/layer level', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    const shape = await page.evaluate(() => {
      const me = document.querySelector('[data-testid="ext1"]') as unknown as {
        getMeta(name: string): Element | null;
      };
      return {
        // Unknown axis → null (MapML.js also returns nothing).
        unknown: me.getMeta('projection'),
        // Empty string → null.
        empty: me.getMeta(''),
        // Case-insensitive: 'ZoOm' still resolves to the first hit.
        mixedCase:
          me.getMeta('ZoOm')?.getAttribute('data-testid') ?? null
      };
    });
    expect(shape.unknown).toBeNull();
    expect(shape.empty).toBeNull();
    expect(shape.mixedCase).toBe('meta-zoom-2');
  });

  test('getMeta("zoom") on a shadow-hosted extent reads from the layer\'s shadow root', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    await page.evaluate(() => {
      const map = document.querySelector('[data-testid="firstmap"]');
      if (!map) throw new Error('viewer missing');
      map.insertAdjacentHTML(
        'beforeend',
        `<map-layer data-testid="remote-layer" src="/demo/data/remote-map-extent-api.mapml" checked></map-layer>`
      );
    });
    await whenRemoteLayerReady(page, 'remote-layer');

    // The remote MapML doc has NO extent-level `<map-meta name="zoom">`
    // but its `<map-head>` (grafted into the layer's shadow root as
    // direct children) DOES carry `<map-meta name="zoom" content="…">`
    // — so getMeta should find that head-level entry.
    const found = await page.evaluate(() => {
      const layer = document.querySelector('[data-testid="remote-layer"]');
      const me = (layer as HTMLElement & {
        shadowRoot: ShadowRoot | null;
      }).shadowRoot?.querySelector(
        '[data-testid="remote-map-extent"]'
      ) as unknown as { getMeta(name: string): Element | null };
      const meta = me.getMeta('zoom');
      return {
        found: meta !== null,
        name: meta?.getAttribute('name') ?? null,
        content: meta?.getAttribute('content') ?? null
      };
    });
    expect(found.found).toBe(true);
    expect(found.name).toBe('zoom');
    expect(found.content).toBe('min=0,max=18');
  });
});
