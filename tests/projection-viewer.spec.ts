import { expect, test, type Page } from './hermetic-test';

/**
 * Phase 3 of the non-OSMTILE projections plan: the viewer accepts
 * MapML.js's WGS84, CBMTILE and APSTILE (drawn as projections registered
 * with MapLibre's `addProjection`), keeps `view="globe"` to OSMTILE,
 * stays on whole MapML zoom levels as MapML.js's Leaflet map does
 * (`zoomSnap: 1`), and measures its scale bar in ground distance.
 *
 * Fixture: [demo/projection-viewer.html](../demo/projection-viewer.html),
 * a layer-less 640×480 viewer configured from the query string.
 */

const EPSG: Record<string, string> = {
  WGS84: 'EPSG:4326',
  CBMTILE: 'EPSG:3978',
  APSTILE: 'EPSG:5936'
};

type Probe = HTMLElement & {
  projection: string;
  view: string;
  zoom: number;
  historyLength: number;
  extent: {
    topLeft: { gcrs: { horizontal: number; vertical: number } };
    bottomRight: { gcrs: { horizontal: number; vertical: number } };
  };
  whenReady(): Promise<void>;
  renderer: {
    getZoom(): number;
    isSettlingZoom(): boolean;
    map: {
      getProjection(): { type?: unknown } | undefined;
      getPitch(): number;
      getZoomSnap(): number;
      isMoving(): boolean;
      loaded(): boolean;
      once(e: string, cb: () => void): void;
    };
  };
};

async function open(page: Page, query: string, warnings: string[] = []): Promise<void> {
  page.on('console', (msg) => {
    if (msg.type() === 'warning') warnings.push(msg.text());
  });
  await page.goto(`/demo/projection-viewer.html?${query}`);
  await viewer(page).evaluate(async (el) => {
    const v = el as Probe;
    await v.whenReady();
    if (!v.renderer.map.loaded()) {
      await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
    }
  });
}

const viewer = (page: Page) => page.getByTestId('viewer');

function state(page: Page) {
  return viewer(page).evaluate((el) => {
    const v = el as Probe;
    return {
      projection: v.projection,
      view: v.view,
      zoom: v.zoom,
      rendererZoom: v.renderer.getZoom(),
      type: v.renderer.map.getProjection()?.type,
      pitch: v.renderer.map.getPitch(),
      historyLength: v.historyLength
    };
  });
}

/** Wait until the map has stopped, including any settle onto a level. */
async function settled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      viewer(page).evaluate((el) => {
        const v = el as Probe;
        return !v.renderer.map.isMoving() && !v.renderer.isSettlingZoom();
      })
    )
    .toBe(true);
  // A settling ease starts a tick after the gesture's moveend.
  await page.waitForTimeout(400);
  await expect
    .poll(() => viewer(page).evaluate((el) => (el as Probe).renderer.map.isMoving()))
    .toBe(false);
}

test.describe('viewer projections', () => {
  for (const projection of ['WGS84', 'CBMTILE', 'APSTILE']) {
    test(`projection="${projection}" is drawn as ${EPSG[projection]}`, async ({ page }) => {
      const warnings: string[] = [];
      await open(page, `projection=${projection}`, warnings);
      const s = await state(page);
      expect(s.projection).toBe(projection);
      expect(s.type).toBe(EPSG[projection]);
      expect(s.zoom).toBe(3);
      expect(s.rendererZoom).toBeCloseTo(3, 6);
      expect(warnings.filter((w) => /projection/i.test(w))).toEqual([]);
    });
  }

  test('WGS84 extent is the viewport in degrees, pixel-aligned as MapML.js', async ({ page }) => {
    await open(page, 'projection=WGS84&lat=0&lon=0&zoom=3');
    const extent = await viewer(page).evaluate((el) => (el as Probe).extent);
    // Zoom 3 is 0.087890625°/px: 320 px either side, 240 px above and below.
    expect(extent.topLeft.gcrs.horizontal).toBeCloseTo(-28.125, 9);
    expect(extent.topLeft.gcrs.vertical).toBeCloseTo(21.09375, 9);
    expect(extent.bottomRight.gcrs.horizontal).toBeCloseTo(28.125, 9);
    expect(extent.bottomRight.gcrs.vertical).toBeCloseTo(-21.09375, 9);
  });

  test('an unknown projection still warns and falls back to OSMTILE', async ({ page }) => {
    const warnings: string[] = [];
    await open(page, 'projection=EPSG:2193', warnings);
    expect(warnings.some((w) => /Undefined projection: EPSG:2193/.test(w))).toBe(true);
    const s = await state(page);
    expect(s.projection).toBe('OSMTILE');
    expect(s.type).toBe('mercator');
  });
});

test.describe('view="globe" is OSMTILE only', () => {
  test('a CBMTILE globe view warns and draws a flat map', async ({ page }) => {
    const warnings: string[] = [];
    await open(page, 'projection=CBMTILE&view=globe', warnings);
    expect(warnings.some((w) => /view="globe" needs projection="OSMTILE"/.test(w))).toBe(true);
    const s = await state(page);
    expect(s.view).toBe('map');
    expect(s.type).toBe('EPSG:3978');
  });

  test('assigning view="globe" at runtime keeps the flat map', async ({ page }) => {
    await open(page, 'projection=APSTILE');
    await viewer(page).evaluate((el) => {
      (el as Probe).view = 'globe';
    });
    const s = await state(page);
    expect(s.view).toBe('map');
    expect(s.type).toBe('EPSG:5936');
  });

  test('the view toggle cycles map -> perspective -> map outside OSMTILE', async ({ page }) => {
    await open(page, 'projection=CBMTILE');
    const toggle = viewer(page).locator('.mapml-view-button button');
    await toggle.click();
    await settled(page);
    let s = await state(page);
    expect(s.view).toBe('perspective');
    // A tilted camera works on a registered projection.
    expect(s.pitch).toBeGreaterThan(0);
    expect(s.type).toBe('EPSG:3978');
    await toggle.click();
    await settled(page);
    s = await state(page);
    expect(s.view).toBe('map');
    expect(s.pitch).toBe(0);
  });

  test('OSMTILE keeps globe in the cycle', async ({ page }) => {
    await open(page, 'projection=OSMTILE');
    await viewer(page).locator('.mapml-view-button button').click();
    expect((await state(page)).view).toBe('globe');
  });
});

test.describe('whole MapML zoom levels (Leaflet zoomSnap: 1)', () => {
  test('MapLibre snaps by whole levels where they are whole MapLibre zooms', async ({ page }) => {
    for (const [projection, snap] of [
      ['OSMTILE', 1],
      ['WGS84', 1],
      ['APSTILE', 1],
      ['CBMTILE', 0]
    ] as const) {
      await open(page, `projection=${projection}`);
      const zoomSnap = await viewer(page).evaluate((el) => (el as Probe).renderer.map.getZoomSnap());
      expect(zoomSnap, projection).toBe(snap);
    }
  });

  test('CBMTILE zoom buttons step one MapML level', async ({ page }) => {
    await open(page, 'projection=CBMTILE');
    await viewer(page).getByTestId('zoom-in-button').click();
    await settled(page);
    let s = await state(page);
    expect(s.zoom).toBe(4);
    expect(s.rendererZoom).toBeCloseTo(4, 6);
    await viewer(page).getByTestId('zoom-out-button').click();
    await viewer(page).getByTestId('zoom-out-button').click();
    await settled(page);
    s = await state(page);
    expect(s.zoom).toBe(2);
    expect(s.rendererZoom).toBeCloseTo(2, 6);
  });

  test('CBMTILE keyboard zoom steps one MapML level', async ({ page }) => {
    await open(page, 'projection=CBMTILE');
    await viewer(page).locator('canvas.maplibregl-canvas').focus();
    await page.keyboard.press('=');
    await settled(page);
    const s = await state(page);
    expect(s.zoom).toBe(4);
    expect(s.rendererZoom).toBeCloseTo(4, 6);
  });

  for (const projection of ['CBMTILE', 'OSMTILE']) {
    test(`${projection}: a wheel zoom settles on a whole level, recorded once`, async ({ page }) => {
      await open(page, `projection=${projection}`);
      const box = (await viewer(page).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -120);
      await settled(page);
      const s = await state(page);
      expect(s.rendererZoom).toBeGreaterThan(3.5);
      expect(Math.abs(s.rendererZoom - Math.round(s.rendererZoom))).toBeLessThan(1e-6);
      expect(s.zoom).toBe(Math.round(s.rendererZoom));
      // The in-between view the wheel stopped at isn't a history entry.
      expect(s.historyLength).toBe(2);
    });
  }
});

test.describe('scale bar measures ground distance', () => {
  /** Ground metres per CSS pixel the scale bar reports. */
  async function scaleMetresPerPixel(page: Page): Promise<number> {
    const scale = viewer(page).getByTestId('scale-control');
    await expect(scale).not.toHaveText('');
    const { text, width } = await scale.evaluate((el) => ({
      text: (el.textContent ?? '').replace(/\u00a0/g, ' ').trim(),
      width: el.getBoundingClientRect().width
    }));
    const m = /^([\d.]+)\s*(km|m)$/.exec(text);
    expect(m, text).not.toBeNull();
    return (Number(m![1]) * (m![2] === 'km' ? 1000 : 1)) / width;
  }

  test('WGS84 at the equator: degrees per pixel times 111 km', async ({ page }) => {
    await open(page, 'projection=WGS84&lat=0&lon=0&zoom=3');
    // 0.087890625°/px; a degree of longitude at the equator is ~111.32 km.
    const expected = 0.087890625 * 111320;
    const ratio = (await scaleMetresPerPixel(page)) / expected;
    expect(ratio).toBeGreaterThan(0.97);
    expect(ratio).toBeLessThan(1.03);
  });

  test('CBMTILE on a standard parallel: the zoom resolution in metres', async ({ page }) => {
    // EPSG:3978 is true to scale on 49°N; zoom 3 is 7937.5 m/px.
    await open(page, 'projection=CBMTILE&lat=49&lon=-95&zoom=3');
    const ratio = (await scaleMetresPerPixel(page)) / 7937.5158750317505;
    expect(ratio).toBeGreaterThan(0.97);
    expect(ratio).toBeLessThan(1.03);
  });
});
