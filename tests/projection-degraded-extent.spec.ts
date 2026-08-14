import { expect, test, type Page } from '@playwright/test';

/**
 * Regression test: graceful degradation via sibling `<map-extent>`s
 * when the viewer requests an unsupported projection.
 *
 * The fixture's viewer is authored `projection="CBMTILE"`, which
 * MapLibre can't render, so the effective projection degrades to
 * `OSMTILE`. The single `<map-layer>` offers the same content twice:
 * `units="CBMTILE"` (un-renderable) and `units="OSMTILE"` (the drawable
 * fallback).
 *
 * Before the fix, `#projectionMatch()` compared `units` against the raw
 * `projection` **attribute** (`CBMTILE`), so the un-renderable CBMTILE
 * extent stayed enabled and the drawable OSMTILE extent was disabled →
 * blank map. After the fix it compares against the viewer's effective
 * `projection` (the degraded `OSMTILE`), so the OSMTILE extent wins.
 *
 * Fixture:
 * [demo/projection-degraded-extent.html](../demo/projection-degraded-extent.html).
 */

const FIXTURE = '/demo/projection-degraded-extent.html';

async function ready(page: Page): Promise<void> {
  const viewer = page.locator('mapml-viewer');
  await viewer.locator('canvas.maplibregl-canvas').waitFor();
}

test.describe('degraded-projection sibling extent selection', () => {
  test('viewer degrades CBMTILE to the effective OSMTILE projection', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await ready(page);
    const effective = await page.evaluate(
      () =>
        (document.querySelector('mapml-viewer') as unknown as {
          projection: string;
        }).projection
    );
    expect(effective).toBe('OSMTILE');
  });

  test('the un-renderable CBMTILE extent is disabled', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await ready(page);
    const disabled = await page.evaluate(() =>
      document
        .querySelector('map-extent[data-testid="ext-cbmt"]')
        ?.hasAttribute('disabled')
    );
    expect(disabled).toBe(true);
  });

  test('the drawable OSMTILE fallback extent stays enabled', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await ready(page);
    const disabled = await page.evaluate(() =>
      document
        .querySelector('map-extent[data-testid="ext-osm"]')
        ?.hasAttribute('disabled')
    );
    expect(disabled).toBe(false);
  });

  test('the layer stays enabled because a drawable extent remains', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await ready(page);
    const disabled = await page.evaluate(() =>
      document
        .querySelector('map-layer[data-testid="lyr-cbmt"]')
        ?.hasAttribute('disabled')
    );
    expect(disabled).toBe(false);
  });
});
