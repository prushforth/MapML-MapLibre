import { expect, test, type Page } from './hermetic-test';

/**
 * Layer / extent context menu tests.
 *
 * Upstream `MapML.js/test/e2e/core/layerContextMenu.test.js`, and the
 * cases this file had ported from it (menus, labels, Escape, Z / L,
 * Copy's resolved URLs, the hidden-layer regression, mouse vs keyboard
 * focus, arrow-key navigation), now run for every implementation in
 * mapml-test (`test/e2e/core/layerContextMenu.test.js`,
 * `core/ArrowKeyNavContextMenu.test.js`), as do its Shift+F10 cases
 * (`core/layerContextMenuKeyboard.test.js`). Left here: an extent whose
 * `<map-input>`s are unbounded.
 */

const FIXTURE = '/demo/layer-context-menu.html';
const EXTENT_MENU = '.mapml-contextmenu.mapml-extent-menu';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Expand the layer control so its fieldsets are visible / hit-testable.
  await page.locator('mapml-viewer .mapml-layer-control').hover();
}

test.describe('layer context menu', () => {
  test('extent menu Z falls back to the owning layer\u2019s <map-meta name="extent"> when the extent\u2019s own <map-input>s are unbounded', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    const auFieldset = viewer.locator('fieldset.mapml-layer-item', { hasText: 'Australia' });
    await auFieldset
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();
    await auFieldset.locator('.mapml-extent-item-name', { hasText: 'OSM tiles' }).click({ button: 'right' });
    await expect(viewer.locator(EXTENT_MENU)).toBeVisible();

    await page.keyboard.press('z');
    await expect(viewer.locator(EXTENT_MENU)).toBeHidden();

    const zoom = await viewer.evaluate(
      (el) => (el as unknown as { renderer: { map: { getZoom(): number } } }).renderer.map.getZoom()
    );
    expect(zoom).toBeGreaterThan(2);
    expect(zoom).toBeLessThanOrEqual(6);
  });
});
