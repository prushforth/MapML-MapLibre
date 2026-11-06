import { test, expect, chromium, devices, stubOsmTiles } from './hermetic-test';

const pixel5 = devices['Pixel 5'];

/**
 * Touch-device layer control regression.
 *
 * On touch devices the synthetic mouseenter fires before the synthetic
 * click. expand() hides the toggle (display:none via CSS), so without
 * the touchend fix the browser retargets the click to whatever element
 * now occupies those coordinates — typically the settings gear button —
 * toggling the layer-settings panel on every expand cycle.
 */
test.describe('touch device — layer control', () => {
  test('tap-expand does not ghost-click the settings button across cycles', async () => {
    const context = await chromium.launchPersistentContext('', {
      hasTouch: true
    });
    await stubOsmTiles(context);
    const page = await context.newPage({ ...pixel5 });

    try {
      await page.goto('/demo/', { waitUntil: 'networkidle' });

      const viewer = page.locator('mapml-viewer');
      const control = viewer.locator('.mapml-layer-control');
      const settingsBtn = control
        .locator('fieldset.mapml-layer-item .mapml-layer-item-settings-control')
        .first();
      const settings = control
        .locator('fieldset.mapml-layer-item > .mapml-layer-item-settings')
        .first();

      // Three expand/collapse cycles: without the touchend fix the
      // ghost click retargets to the settings gear, toggling
      // aria-expanded on every cycle.
      for (let i = 0; i < 3; i++) {
        await control.tap();
        await expect(control).toHaveClass(/leaflet-control-layers-expanded/);
        await expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');
        await expect(settings).toHaveAttribute('hidden', '');

        await viewer.tap({ position: { x: 50, y: 300 } });
        await expect(control).not.toHaveClass(/leaflet-control-layers-expanded/);
      }
    } finally {
      await context.close();
    }
  });
});
