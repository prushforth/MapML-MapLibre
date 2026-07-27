import { expect, test, type Page } from '@playwright/test';

/**
 * Layer / extent context menu tests.
 *
 * Ports the observable behaviour from upstream
 * `MapML.js/test/e2e/core/layerContextMenu.test.js`, swapping the
 * CBMTILE + `<map-layer src=…>` fixtures (out of v1 scope: no CBMTILE
 * support, no remote-document parser yet) for the OSMTILE-based
 * [demo/layer-context-menu.html](../demo/layer-context-menu.html).
 *
 * Zoom-to coverage relies on layer-level `<map-meta name="extent">`,
 * which is the only extent surface currently parsed end-to-end (proj4
 * + CRS axis tables for `<map-input>`-derived bounds is the next big
 * lift \u2014 see tests-migration.md).
 */

const FIXTURE = '/demo/layer-context-menu.html';
const LAYER_MENU = '.mapml-contextmenu.mapml-layer-menu';
const EXTENT_MENU = '.mapml-contextmenu.mapml-extent-menu';
const LAYER_ITEM = (id: string): string => `${LAYER_MENU} button[data-id="${id}"]`;
const EXTENT_ITEM = (id: string): string => `${EXTENT_MENU} button[data-id="${id}"]`;

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE);
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Expand the layer control so its fieldsets are visible / hit-testable.
  await page.locator('mapml-viewer .mapml-layer-control').hover();
}

async function readClipboard(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

test.describe('layer context menu', () => {
  test('right-click on a <map-layer> fieldset shows the layer menu', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    const layerName = viewer.locator('.mapml-layer-item-name', { hasText: 'UK' });
    await layerName.click({ button: 'right' });

    await expect(viewer.locator(LAYER_MENU)).toBeVisible();
    await expect(viewer.locator(LAYER_ITEM('zoom-to-layer'))).toContainText('Zoom To Layer');
    await expect(viewer.locator(LAYER_ITEM('copy-layer'))).toContainText('Copy Layer');
    // First item is focused after opening (matches MapML.js).
    const focusedId = await viewer.evaluate(
      (el) => (el.shadowRoot as ShadowRoot).activeElement?.getAttribute('data-id') ?? null
    );
    expect(focusedId).toBe('zoom-to-layer');
  });

  test('Escape closes the open layer menu', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('.mapml-layer-item-name', { hasText: 'UK' }).click({ button: 'right' });
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();
  });

  test('Z shortcut zooms the viewer to the right-clicked layer\u2019s extent', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Viewer starts at zoom=2 centred at lon 60 (so both layers are
    // in-view and in-zoom-range \u2014 out-of-view layers get flagged
    // `disabled` and their layer-control checkboxes go inert, blocking
    // right-clicks). After Z the map should fit Australia's bbox,
    // clamped to the layer's declared zoom range (min=2, max=6).

    await viewer.locator('.mapml-layer-item-name', { hasText: 'Australia' }).click({ button: 'right' });
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    await page.keyboard.press('z');

    // Menu closes after action.
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();

    // MapLibre's fitBounds picks the natural zoom to fit the bbox,
    // clamped by the extent's `zoom.maxZoom`. The exact value depends
    // on the viewport size, so we assert a viewport-independent range:
    // it must be within the declared range and clearly zoomed in from
    // the initial zoom of 2.
    const after = await viewer.evaluate((el) => {
      const map = (el as unknown as { renderer: { map: { getZoom(): number; getCenter(): { lng: number; lat: number } } } }).renderer.map;
      return { zoom: map.getZoom(), center: map.getCenter() };
    });
    expect(after.zoom).toBeGreaterThan(2);
    expect(after.zoom).toBeLessThanOrEqual(6);
    // Australia's bbox center is around lng \u2248 133.5, lat \u2248 -27.
    expect(after.center.lng).toBeGreaterThan(120);
    expect(after.center.lng).toBeLessThan(150);
    expect(after.center.lat).toBeGreaterThan(-35);
    expect(after.center.lat).toBeLessThan(-15);
  });

  test('L shortcut copies the right-clicked layer\u2019s outerHTML to the clipboard', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-layer-item-name', { hasText: 'UK' }).click({ button: 'right' });
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    await page.keyboard.press('l');
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip.startsWith('<map-layer ')).toBe(true);
    expect(clip).toContain('label="UK"');
    expect(clip).toContain('top-left-longitude=-11');
    expect(clip).toContain('tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"');
    expect(clip.endsWith('</map-layer>')).toBe(true);
  });

  test('right-click on a <map-extent> fieldset shows the extent menu (precedence over layer menu)', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Open the second layer's settings panel to expose its extent fieldset.
    const auFieldset = viewer.locator('fieldset.mapml-layer-item', { hasText: 'Australia' });
    await auFieldset
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();

    const extentName = auFieldset.locator('.mapml-extent-item-name', { hasText: 'OSM tiles' });
    await extentName.click({ button: 'right' });

    await expect(viewer.locator(EXTENT_MENU)).toBeVisible();
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();
    await expect(viewer.locator(EXTENT_ITEM('zoom-to-extent'))).toContainText('Zoom To Sub-layer');
    await expect(viewer.locator(EXTENT_ITEM('copy-extent'))).toContainText('Copy Sub-layer');
  });

  test('extent menu Z zooms to the owning layer\u2019s extent (fallback until per-extent inference lands)', async ({ page }) => {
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

  test('extent menu L copies the extent\u2019s outerHTML to the clipboard', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    const auFieldset = viewer.locator('fieldset.mapml-layer-item', { hasText: 'Australia' });
    await auFieldset
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();
    await auFieldset.locator('.mapml-extent-item-name', { hasText: 'OSM tiles' }).click({ button: 'right' });
    await expect(viewer.locator(EXTENT_MENU)).toBeVisible();

    await page.keyboard.press('l');
    await expect(viewer.locator(EXTENT_MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip.startsWith('<map-extent ')).toBe(true);
    expect(clip).toContain('units="OSMTILE"');
    expect(clip).toContain('label="OSM tiles"');
    expect(clip).toContain('tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"');
    expect(clip.endsWith('</map-extent>')).toBe(true);
  });

  test('clicking the Zoom To item with the mouse runs the same action as the keyboard shortcut', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-layer-item-name', { hasText: 'Australia' }).click({ button: 'right' });
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    await viewer.locator(LAYER_ITEM('zoom-to-layer')).click();
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();

    const zoom = await viewer.evaluate(
      (el) => (el as unknown as { renderer: { map: { getZoom(): number } } }).renderer.map.getZoom()
    );
    expect(zoom).toBeGreaterThan(2);
    expect(zoom).toBeLessThanOrEqual(6);
  });

  test('right-click outside any fieldset does not open the layer/extent menu', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Right-click on the canvas should be picked up by the *main* context
    // menu, not the layer/extent ones.
    await viewer.locator('canvas.maplibregl-canvas').click({ button: 'right' });
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();
    await expect(viewer.locator(EXTENT_MENU)).toBeHidden();
  });
});

/**
 * Arrow-key navigation across the layer / extent menu items. Ports
 * the layer + extent halves of MapML.js's
 * [test/e2e/core/ArrowKeyNavContextMenu.test.js](../../MapML.js/test/e2e/core/ArrowKeyNavContextMenu.test.js).
 *
 * Upstream drives the menu open with Shift+F10 after tab-walking the
 * layer control; we open it via right-click on the target fieldset
 * (established elsewhere in this file). The keyboard-navigation
 * contract itself \u2014 the assertions after the menu is open \u2014 is what
 * the port pins down.
 */
test.describe('layer / extent menu \u2014 arrow-key navigation', () => {
  async function focusedDataId(page: Page): Promise<string | null> {
    return page.evaluate(() => {
      let active: Element | null = document.activeElement;
      while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      return active?.getAttribute('data-id') ?? null;
    });
  }

  test('layer menu: ArrowDown / ArrowUp cycle Zoom To Layer \u2194 Copy Layer with wrap', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('.mapml-layer-item-name', { hasText: 'UK' }).click({ button: 'right' });
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    // First item is focused on open.
    expect(await focusedDataId(page)).toBe('zoom-to-layer');

    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy-layer');

    // Wrap: only two items in the layer menu, so ArrowDown from the
    // last returns to the first.
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('zoom-to-layer');

    // Wrap the other way.
    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('copy-layer');
    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('zoom-to-layer');

    // Tab / Shift+Tab are the same as ArrowDown / ArrowUp (MapML.js
    // parity \u2014 they treat Tab and ArrowDown as equivalent).
    await page.keyboard.press('Tab');
    expect(await focusedDataId(page)).toBe('copy-layer');
    await page.keyboard.press('Shift+Tab');
    expect(await focusedDataId(page)).toBe('zoom-to-layer');
  });

  test('extent menu: ArrowDown / ArrowUp / Tab cycle Zoom To Sub-layer \u2194 Copy Sub-layer with wrap', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Find an extent fieldset and right-click it \u2014 the extent menu
    // wins precedence over the layer menu when both would match.
    // Expand a layer's settings so its extent fieldset is visible.
    const layerSettings = viewer
      .locator('fieldset.mapml-layer-item', { hasText: 'UK' })
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control');
    await layerSettings.click();
    const extentFieldset = viewer.locator('fieldset.mapml-layer-extent').first();
    await extentFieldset.click({ button: 'right' });
    await expect(viewer.locator(EXTENT_MENU)).toBeVisible();

    expect(await focusedDataId(page)).toBe('zoom-to-extent');

    await page.keyboard.press('Tab');
    expect(await focusedDataId(page)).toBe('copy-extent');

    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('zoom-to-extent');

    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy-extent');

    // Wrap.
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('zoom-to-extent');
    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('copy-extent');

    // Escape closes the menu.
    await page.keyboard.press('Escape');
    await expect(viewer.locator(EXTENT_MENU)).toBeHidden();
  });
});
