import { expect, test } from '@playwright/test';

/**
 * Tests for the initial `opacity` attribute on `<map-layer>` and
 * `<map-extent>`. Mirrors MapML.js's `test/e2e/elements/map-layer/opacity`
 * and `test/e2e/elements/map-extent/opacity` behaviour: the attribute
 * value at parse time must be reflected in
 *   * the element's `.opacity` getter,
 *   * the layer-control opacity slider's `value`, and
 *   * the renderer's per-layer paint property (raster tiles only, for
 *     now — that's all this project renders).
 *
 * Fixture: [demo/opacity-attribute.html](../demo/opacity-attribute.html).
 */

const FIXTURE = '/demo/opacity-attribute.html';

async function openSettings(
  fieldsetSelector: string,
  page: import('@playwright/test').Page
): Promise<void> {
  const viewer = page.locator('mapml-viewer');
  const control = viewer.locator('.mapml-layer-control');
  await control.hover();
  const item = control.locator(fieldsetSelector).first();
  await item
    .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
    .click();
}

test.describe('initial opacity attribute', () => {
  test('<map-layer opacity> is reflected on the element', async ({ page }) => {
    await page.goto(FIXTURE);
    const opacity = await page.evaluate(() => {
      const l = document.querySelector('map-layer') as unknown as { opacity: number };
      return l.opacity;
    });
    expect(opacity).toBeCloseTo(0.4, 5);
  });

  test('<map-extent opacity> is reflected on the element', async ({ page }) => {
    await page.goto(FIXTURE);
    const opacity = await page.evaluate(() => {
      const e = document.querySelector('map-extent') as unknown as { opacity: number };
      return e.opacity;
    });
    expect(opacity).toBeCloseTo(0.7, 5);
  });

  test('<map-layer opacity> is reflected in its layer-control slider', async ({ page }) => {
    await page.goto(FIXTURE);
    await openSettings('fieldset.mapml-layer-item', page);
    const slider = page
      .locator('mapml-viewer')
      .locator('fieldset.mapml-layer-item > .mapml-layer-item-settings')
      .locator(':scope > .mapml-layer-item-opacity input[type="range"]');
    await expect(slider).toBeAttached();
    await expect(slider).toHaveValue('0.4');
  });

  test('<map-extent opacity> is reflected in its extent-control slider', async ({ page }) => {
    await page.goto(FIXTURE);
    await openSettings('fieldset.mapml-layer-item', page);
    // Also open the extent's own settings panel.
    const extentFieldset = page
      .locator('mapml-viewer')
      .locator('fieldset.mapml-layer-extent');
    await extentFieldset
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();
    const slider = extentFieldset
      .locator(':scope > .mapml-layer-item-settings')
      .locator(':scope > .mapml-layer-item-details input[type="range"]');
    await expect(slider).toBeAttached();
    await expect(slider).toHaveValue('0.7');
  });

  test('<map-extent opacity> is applied to the raster layer at parse time', async ({ page }) => {
    await page.goto(FIXTURE);
    // Wait until a `map-link-…` renderer layer is registered, then read its
    // paint property. The <map-extent> is the innermost writer so its value
    // (0.7) wins over the <map-layer>'s 0.4.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const v = document.querySelector('mapml-viewer') as unknown as {
              renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
            };
            const map = v.renderer.map as unknown as {
              getStyle(): { layers: Array<{ id: string; type: string }> };
              getPaintProperty(id: string, prop: string): unknown;
            };
            const raster = map.getStyle().layers.find(
              (l) => l.id.startsWith('map-link-') && l.type === 'raster'
            );
            if (!raster) return null;
            return map.getPaintProperty(raster.id, 'raster-opacity') as number | undefined;
          }),
        { timeout: 5000 }
      )
      .toBeCloseTo(0.7, 5);
  });

  test('setAttribute("opacity", …) after load updates slider and renderer', async ({ page }) => {
    await page.goto(FIXTURE);
    await openSettings('fieldset.mapml-layer-item', page);

    // Change the extent opacity dynamically. Use 0.2 (an exact
    // multiple of the slider's step=0.1) so the input's value
    // round-trips cleanly through the browser's range-snap.
    await page.evaluate(() => {
      const e = document.querySelector('map-extent')!;
      e.setAttribute('opacity', '0.2');
    });

    // The layer + extent settings drawers now persist their expanded
    // state across `notifyLayersChanged` rebuilds (per MapML.js parity
    // \u2014 keeps focus + visibility during interactive controls like
    // `<map-select>`). So we just need to open the nested extent
    // drawer; the layer drawer is still open from the prior call.
    const extentFieldset = page
      .locator('mapml-viewer')
      .locator('fieldset.mapml-layer-extent');
    await extentFieldset
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();
    const slider = extentFieldset
      .locator(':scope > .mapml-layer-item-settings')
      .locator(':scope > .mapml-layer-item-details input[type="range"]');
    await expect(slider).toHaveValue('0.2');

    // Renderer paint property tracks the attribute change.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as unknown as {
            renderer: { map: unknown };
          };
          const map = v.renderer.map as unknown as {
            getStyle(): { layers: Array<{ id: string; type: string }> };
            getPaintProperty(id: string, prop: string): unknown;
          };
          const raster = map.getStyle().layers.find(
            (l) => l.id.startsWith('map-link-') && l.type === 'raster'
          );
          if (!raster) return null;
          return map.getPaintProperty(raster.id, 'raster-opacity') as number | undefined;
        })
      )
      .toBeCloseTo(0.2, 5);
  });
});
