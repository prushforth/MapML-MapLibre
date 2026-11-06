import { expect, test, type Page } from '@playwright/test';

/**
 * Tests for the projection-mismatch "disabled" accessibility feature on
 * `<map-layer>` and `<map-extent>`. Mirrors the observable parts of the
 * upstream MapML.js `_validateDisabled` behaviour in
 * `MapML.js/src/{map-layer,map-extent}.js`:
 *
 *   1. A `<map-extent>` whose `units` don't match the viewer's
 *      `projection` reflects a `disabled` attribute (author-visible).
 *   2. A `<map-layer>` whose every `<map-extent>` (hidden or not) is
 *      disabled reflects a `disabled` attribute; a layer with at
 *      least one enabled extent stays enabled.
 *   3. The layer control marks disabled fieldsets:
 *      - class `mapml-layer-item-disabled` on the fieldset (we
 *        deliberately don't use `aria-disabled` on the outer fieldset
 *        because ARIA disabled semantics cascade to descendants,
 *        including the remove/settings buttons we want to keep
 *        reachable),
 *      - the layer/extent-name label rendered in italic,
 *      - the toggle checkbox and opacity slider disabled
 *        (both native `disabled` and `aria-disabled="true"`).
 *   4. Buttons (remove / settings) stay enabled — MapML.js keeps
 *      those reachable so the context menu contract holds.
 *   5. Flipping `units` at runtime re-evaluates disabled state.
 *
 * Fixture: [demo/disabled-layers.html](../demo/disabled-layers.html) —
 * three `<map-layer>`s: fully-enabled OSMTILE, mixed OSMTILE+CBMTILE,
 * and all-CBMTILE.
 */

const FIXTURE = '/demo/disabled-layers.html';

async function openControl(page: Page): Promise<void> {
  const viewer = page.locator('mapml-viewer');
  await viewer.locator('canvas.maplibregl-canvas').waitFor();
  await viewer.locator('.mapml-layer-control').hover();
}

test.describe('map-extent disabled (projection mismatch)', () => {
  test('OSMTILE extent under an OSMTILE viewer is enabled', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const disabled = await page.evaluate(() => {
      const e = document.querySelector('map-extent[data-testid="ext-enabled"]');
      return e?.hasAttribute('disabled');
    });
    expect(disabled).toBe(false);
  });

  test('CBMTILE extent under an OSMTILE viewer is disabled', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const disabled = await page.evaluate(() => {
      const e = document.querySelector('map-extent[data-testid="ext-cbm-only"]');
      return e?.hasAttribute('disabled');
    });
    expect(disabled).toBe(true);
  });

  test('flipping units back to OSMTILE re-enables the extent', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    await page.evaluate(() => {
      const e = document.querySelector('map-extent[data-testid="ext-cbm-only"]');
      e?.setAttribute('units', 'OSMTILE');
    });
    // Author-visible reflection happens synchronously in
    // attributeChangedCallback, so no waitFor is needed.
    const disabled = await page.evaluate(() => {
      const e = document.querySelector('map-extent[data-testid="ext-cbm-only"]');
      return e?.hasAttribute('disabled');
    });
    expect(disabled).toBe(false);
  });

  test('author-set disabled attribute is overwritten by validation', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    // Try to force an enabled extent into the disabled state; the
    // next validation pass should remove the attribute again.
    await page.evaluate(() => {
      const e = document.querySelector('map-extent[data-testid="ext-enabled"]');
      e?.setAttribute('disabled', '');
    });
    // Wait for the microtask that triggers the re-validation.
    await page.waitForFunction(() => {
      const e = document.querySelector('map-extent[data-testid="ext-enabled"]');
      return e?.hasAttribute('disabled') === false;
    });
  });
});

test.describe('map-layer disabled (all-extents-disabled)', () => {
  test('layer with an all-enabled extent stays enabled', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const disabled = await page.evaluate(() => {
      const l = document.querySelector('map-layer[data-testid="lyr-enabled"]');
      return l?.hasAttribute('disabled');
    });
    expect(disabled).toBe(false);
  });

  test('layer with a mix of enabled and disabled extents stays enabled', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const disabled = await page.evaluate(() => {
      const l = document.querySelector('map-layer[data-testid="lyr-mixed"]');
      return l?.hasAttribute('disabled');
    });
    expect(disabled).toBe(false);
  });

  test('layer whose only extent is disabled becomes disabled', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const disabled = await page.evaluate(() => {
      const l = document.querySelector('map-layer[data-testid="lyr-all-cbm"]');
      return l?.hasAttribute('disabled');
    });
    expect(disabled).toBe(true);
  });

  test('re-enabling the last extent flips the layer back to enabled', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    await page.evaluate(() => {
      const e = document.querySelector('map-extent[data-testid="ext-cbm-only"]');
      e?.setAttribute('units', 'OSMTILE');
    });
    await page.waitForFunction(() => {
      const l = document.querySelector('map-layer[data-testid="lyr-all-cbm"]');
      return l?.hasAttribute('disabled') === false;
    });
  });
});

test.describe('layer control disabled styling', () => {
  test('disabled layer fieldset gets mapml-layer-item-disabled + italic label', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const viewer = page.locator('mapml-viewer');
    // Layer entries are rendered in document order; index 2 is the
    // all-CBMTILE (disabled) layer.
    const fieldset = viewer
      .locator('.mapml-layer-control fieldset.mapml-layer-item')
      .nth(2);
    await expect(fieldset).toHaveClass(/mapml-layer-item-disabled/);
    const label = fieldset.locator('label.mapml-layer-item-toggle').first();
    // Inline style set by getLayerControlHTML mirroring MapML.js's
    // toggleLayerControlDisabled.
    await expect(label).toHaveCSS('font-style', 'italic');
  });

  test('disabled layer fieldset has a disabled checkbox but enabled buttons', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const viewer = page.locator('mapml-viewer');
    const fieldset = viewer
      .locator('.mapml-layer-control fieldset.mapml-layer-item')
      .nth(2);
    await expect(
      fieldset.locator(':scope > .mapml-layer-item-properties input[type="checkbox"]')
    ).toBeDisabled();
    // Remove and settings buttons stay enabled (MapML.js parity —
    // context menu / settings drawer remain reachable).
    await expect(
      fieldset.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-remove-control')
    ).toBeEnabled();
    await expect(
      fieldset.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
    ).toBeEnabled();
  });

  test('enabled layer fieldset has no disabled marker and normal styling', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const viewer = page.locator('mapml-viewer');
    const fieldset = viewer
      .locator('.mapml-layer-control fieldset.mapml-layer-item')
      .nth(0);
    await expect(fieldset).not.toHaveClass(/mapml-layer-item-disabled/);
    await expect(
      fieldset.locator(':scope > .mapml-layer-item-properties input[type="checkbox"]')
    ).toBeEnabled();
  });

  test('disabled sub-layer (extent) inside an enabled layer is marked disabled', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await openControl(page);
    const viewer = page.locator('mapml-viewer');
    // Open the mixed layer's settings drawer so the extent fieldsets render.
    const mixedLayer = viewer
      .locator('.mapml-layer-control fieldset.mapml-layer-item')
      .nth(1);
    await mixedLayer
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();
    // The CBMTILE sub-layer is the second extent inside this layer.
    const cbmExtent = mixedLayer.locator('fieldset.mapml-layer-extent').nth(1);
    await expect(cbmExtent).toHaveClass(/mapml-layer-item-disabled/);
    await expect(cbmExtent.locator('input[type="checkbox"]').first()).toBeDisabled();
    // Sibling OSMTILE extent stays enabled.
    const osmExtent = mixedLayer.locator('fieldset.mapml-layer-extent').nth(0);
    await expect(osmExtent).not.toHaveClass(/mapml-layer-item-disabled/);
    await expect(osmExtent.locator('input[type="checkbox"]').first()).toBeEnabled();
  });
});
