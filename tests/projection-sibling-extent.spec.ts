import { expect, test, type Page, type Route } from './hermetic-test';

/**
 * Sibling `<map-extent>`s offering the same content in two projections:
 * the one in the viewer's projection is enabled, the other disabled
 * (MapML.js `map-extent._validateDisabled` / `_projectionMatch`).
 *
 * The fixture's viewer is `projection="CBMTILE"`, which the viewer draws
 * (as EPSG:3978 registered with MapLibre), so the `units="CBMTILE"`
 * extent is the one that matches and the `units="OSMTILE"` one is
 * disabled. Before CBMTILE was drawable the viewer degraded to OSMTILE
 * and this spec asserted the reverse.
 *
 * Fixture:
 * [demo/projection-sibling-extent.html](../demo/projection-sibling-extent.html).
 */

const FIXTURE = '/demo/projection-sibling-extent.html';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function ready(page: Page): Promise<void> {
  await page.route('**/maps-cartes.services.geo.ca/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
  await page.goto(FIXTURE);
  await page.locator('mapml-viewer').evaluate(async (el) => {
    const v = el as unknown as { whenReady(): Promise<void>; whenLayersReady(): Promise<unknown> };
    await v.whenReady();
    await v.whenLayersReady();
  });
}

const isDisabled = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => el.hasAttribute('disabled'));

test.describe('sibling extents in two projections', () => {
  test('the viewer keeps its CBMTILE projection', async ({ page }) => {
    await ready(page);
    const projection = await page
      .locator('mapml-viewer')
      .evaluate((el) => (el as unknown as { projection: string }).projection);
    expect(projection).toBe('CBMTILE');
  });

  test('the CBMTILE extent, matching the viewer, is enabled', async ({ page }) => {
    await ready(page);
    await expect.poll(() => isDisabled(page, 'map-extent[data-testid="ext-cbmt"]')).toBe(false);
  });

  test('the OSMTILE extent, not matching the viewer, is disabled', async ({ page }) => {
    await ready(page);
    await expect.poll(() => isDisabled(page, 'map-extent[data-testid="ext-osm"]')).toBe(true);
  });

  test('the layer stays enabled because an extent in its projection remains', async ({ page }) => {
    await ready(page);
    await expect.poll(() => isDisabled(page, 'map-layer[data-testid="lyr-cbmt"]')).toBe(false);
  });
});
