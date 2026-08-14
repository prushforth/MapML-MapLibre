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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const opacity = await page.evaluate(() => {
      const l = document.querySelector('map-layer') as unknown as { opacity: number };
      return l.opacity;
    });
    expect(opacity).toBeCloseTo(0.4, 5);
  });

  test('<map-extent opacity> is reflected on the element', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const opacity = await page.evaluate(() => {
      const e = document.querySelector('map-extent') as unknown as { opacity: number };
      return e.opacity;
    });
    expect(opacity).toBeCloseTo(0.7, 5);
  });

  test('<map-layer opacity> is reflected in its layer-control slider', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openSettings('fieldset.mapml-layer-item', page);
    const slider = page
      .locator('mapml-viewer')
      .locator('fieldset.mapml-layer-item > .mapml-layer-item-settings')
      .locator(':scope > .mapml-layer-item-opacity input[type="range"]');
    await expect(slider).toBeAttached();
    await expect(slider).toHaveValue('0.4');
  });

  test('<map-extent opacity> is reflected in its extent-control slider', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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

  test('<map-extent opacity> composes multiplicatively with <map-layer opacity> at parse time', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    // Layer + extent opacities compose multiplicatively via the
    // LayerGroup tree cascade (matches MapML.js Leaflet's CSS
    // opacity nesting: `layer._container > extent._container >
    // tile-image` where CSS opacity is a product through the DOM).
    // Fixture has layer=0.4, extent=0.7 → effective raster-opacity
    // is 0.4 × 0.7 = 0.28.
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
      .toBeCloseTo(0.28, 5);
  });

  test('setAttribute("opacity", …) after load updates slider and renderer', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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

    // Renderer paint property = layer.opacity × extent.opacity
    // = 0.4 × 0.2 = 0.08 (multiplicative composition).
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
      .toBeCloseTo(0.08, 5);
  });
});

/**
 * Multi-extent parity with MapML.js's `layers/multipleExtentsOpacity.test.js`.
 * A single `<map-layer>` wraps three `<map-extent hidden>` siblings, each
 * with its own `opacity` attribute. The grouped-extents fieldset should
 * stay hidden while every extent is `hidden`, and each extent's own
 * `.opacity` getter should track its parse-time attribute. Un-hiding the
 * extents surfaces per-extent sliders whose `value` matches.
 */
const MULTI_FIXTURE = '/demo/multiple-extents-opacity.html';

test.describe('multiple <map-extent opacity> attributes', () => {
  test('each extent reflects its own parse-time opacity attribute', async ({ page }) => {
    await page.goto(MULTI_FIXTURE, { waitUntil: 'networkidle' });
    const opacities = await page.evaluate(() => {
      const extents = Array.from(
        document.querySelectorAll('map-extent')
      ) as unknown as Array<{ opacity: number }>;
      return extents.map((e) => e.opacity);
    });
    expect(opacities).toHaveLength(3);
    expect(opacities[0]).toBeCloseTo(0.9, 5);
    expect(opacities[1]).toBeCloseTo(0.3, 5);
    expect(opacities[2]).toBeCloseTo(0.2, 5);
  });

  test('grouped-extents fieldset is hidden while every extent is hidden', async ({
    page
  }) => {
    await page.goto(MULTI_FIXTURE, { waitUntil: 'networkidle' });
    await openSettings('fieldset.mapml-layer-item', page);
    const grouped = page
      .locator('mapml-viewer')
      .locator('fieldset.mapml-layer-grouped-extents');
    await expect(grouped).toBeAttached();
    await expect(grouped).toHaveAttribute('hidden', '');
    // No `<map-extent>` fieldsets rendered under the grouped container.
    await expect(
      grouped.locator(':scope > fieldset.mapml-layer-extent')
    ).toHaveCount(0);
  });

  test('un-hiding extents surfaces sliders with per-extent opacity values', async ({
    page
  }) => {
    await page.goto(MULTI_FIXTURE, { waitUntil: 'networkidle' });
    await openSettings('fieldset.mapml-layer-item', page);
    // Un-hide each `<map-extent>` so the grouped-extents fieldset
    // populates with per-extent fieldsets.
    await page.evaluate(() => {
      const layer = document.querySelector('map-layer')!;
      for (const child of Array.from(layer.children)) {
        if (child.tagName === 'MAP-EXTENT') {
          (child as HTMLElement).hidden = false;
        }
      }
    });
    const grouped = page
      .locator('mapml-viewer')
      .locator('fieldset.mapml-layer-grouped-extents');
    await expect(grouped).not.toHaveAttribute('hidden', '');
    const extentFieldsets = grouped.locator(':scope > fieldset.mapml-layer-extent');
    await expect(extentFieldsets).toHaveCount(3);
    // Expand each extent's settings drawer and assert its slider value.
    const expected = ['0.9', '0.3', '0.2'];
    for (let i = 0; i < expected.length; i += 1) {
      const fs = extentFieldsets.nth(i);
      await fs
        .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
        .click();
      const slider = fs
        .locator(':scope > .mapml-layer-item-settings')
        .locator(':scope > .mapml-layer-item-details input[type="range"]');
      await expect(slider).toBeAttached();
      await expect(slider).toHaveValue(expected[i]!);
    }
  });
});
