import { expect, test, type Page, type Route } from './hermetic-test';

/**
 * Port of MapML.js `test/e2e/core/mapElement.test.js`: a CBMTILE
 * `<map is="web-map">`'s `extent`, before and after a `zoomTo`, and after
 * Reload; and OSMTILE as the default projection. Expected values are
 * upstream's own (the gcrs ones through proj4's inverse, so compared to
 * 6 places as upstream does). Upstream's last case (the attribution
 * control's role / label) has nothing to do with the projection and is
 * covered by attribution.spec.ts.
 *
 * Fixture: [demo/map-element.html](../demo/map-element.html).
 */

const expectedPCRS = [
  { horizontal: -9373489.01871137, vertical: 11303798.154262971 },
  { horizontal: -5059449.140631609, vertical: 10388337.990009308 }
];
const expectedGCRS = [
  { horizontal: -128.07848522325827, vertical: -3.3883427348651636 },
  { horizontal: -131.75138842058425, vertical: 18.07246131233218 }
];
const expectedFirstTileMatrix = [
  { horizontal: 2.57421875, vertical: 2.8515625 },
  { horizontal: 3.0134698275862073, vertical: 2.944773706896552 }
];
const expectedFirstTCRS = [
  { horizontal: 659, vertical: 730 },
  { horizontal: 771.4482758620691, vertical: 753.8620689655173 }
];

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

type Coord = { horizontal: number; vertical: number };
type Extent = {
  projection: string;
  zoom: { minZoom: number; maxZoom: number };
  topLeft: { pcrs: Coord; gcrs: Coord; tilematrix: Coord[]; tcrs: Coord[] };
};
type MapProbe = HTMLElement & {
  extent: Extent;
  projection: string;
  historyLength: number;
  zoomTo(lat: number, lon: number, zoom: number): void;
  renderer: { map: { once(e: string, cb: () => void): void } };
};

const extentOf = (page: Page): Promise<Extent> =>
  page.getByTestId('firstmap').evaluate((map) => (map as MapProbe).extent);

function expectExtent(extent: Extent, i: number): void {
  expect(extent.projection).toEqual('CBMTILE');
  expect(extent.zoom).toEqual({ minZoom: 0, maxZoom: 3 });
  expect(extent.topLeft.pcrs).toEqual(expectedPCRS[i]);
  expect(extent.topLeft.gcrs.horizontal).toBeCloseTo(expectedGCRS[i]!.horizontal, 6);
  expect(extent.topLeft.gcrs.vertical).toBeCloseTo(expectedGCRS[i]!.vertical, 6);
  expect(extent.topLeft.tilematrix[0]).toEqual(expectedFirstTileMatrix[i]);
  expect(extent.topLeft.tcrs[0]).toEqual(expectedFirstTCRS[i]);
}

test.describe('Playwright Map Element Tests', () => {
  test.describe.configure({ mode: 'serial' });
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await page.route('**/data/cbmt/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
    await page.goto('/demo/map-element.html');
    await page
      .getByTestId('firstmap')
      .evaluate((map) => (map as MapProbe & { whenReady(): Promise<void> }).whenReady());
    // The map's zoom range becomes its layers' once they are ready.
    await expect.poll(async () => (await extentOf(page))?.zoom.maxZoom).toBe(3);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('Initial map element extent', async () => {
    expectExtent(await extentOf(page), 0);
  });

  test("Panned and zoomed initial map's extent", async () => {
    await page.getByTestId('firstmap').evaluate(
      (map) =>
        new Promise<void>((resolve) => {
          const m = map as MapProbe;
          m.renderer.map.once('moveend', () => resolve());
          m.zoomTo(81, -63, 1);
        })
    );
    expectExtent(await extentOf(page), 1);
  });

  test('Reload button takes you back to initial state', async () => {
    const map = page.getByTestId('firstmap');
    await map.getByTestId('reload-control').locator('button').click();
    await expect.poll(() => map.evaluate((m) => (m as MapProbe).historyLength)).toBe(1);
    expectExtent(await extentOf(page), 0);
  });

  test('Default projection, when no projection attribute, is OSMTILE', async () => {
    const projection = await page.getByTestId('secondmap').evaluate((m) => (m as MapProbe).projection);
    expect(projection).toEqual('OSMTILE');
  });
});
