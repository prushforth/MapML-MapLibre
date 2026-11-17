import { expect, test, type Page } from './hermetic-test';

/**
 * Layer / extent context menu tests.
 *
 * Upstream `MapML.js/test/e2e/core/layerContextMenu.test.js`, and the
 * cases this file had ported from it (menus, labels, Escape, Z / L,
 * Copy's resolved URLs, the hidden-layer regression, mouse vs keyboard
 * focus, arrow-key navigation), now run for every implementation in
 * mapml-test (`test/e2e/core/layerContextMenu.test.js`,
 * `core/ArrowKeyNavContextMenu.test.js`). Left here: an extent whose
 * `<map-input>`s are unbounded, and the Shift+F10 cases from
 * `layerContextMenuKeyboard.test.js`, not yet converted.
 */

const FIXTURE = '/demo/layer-context-menu.html';
const LAYER_MENU = '.mapml-contextmenu.mapml-layer-menu';
const EXTENT_MENU = '.mapml-contextmenu.mapml-extent-menu';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Expand the layer control so its fieldsets are visible / hit-testable.
  await page.locator('mapml-viewer .mapml-layer-control').hover();
}

async function readClipboard(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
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

/**
 * Keyboard-only layer-menu open (Shift+F10) + Enter / Space activation.
 *
 * Ports the observable behaviour from
 * [MapML.js/test/e2e/core/layerContextMenuKeyboard.test.js](../../MapML.js/test/e2e/core/layerContextMenuKeyboard.test.js):
 * with focus inside a layer fieldset (typically the layer's checkbox
 * after tab-walking into the layer control), `Shift+F10` opens the
 * layer context menu on that layer, `Enter` / `Space` activate the
 * currently focused item.
 *
 * Upstream tab-walks the Leaflet-shaped `<a>` control chain to reach
 * the layer control checkbox; the exact chain differs in MapLibre
 * (native `<button>` zoom / reload controls). Rather than pin the
 * MapLibre chain (which is covered by fullscreen / controls-list
 * specs and would drift), we focus the layer-control checkbox
 * directly and exercise the Shift+F10 → menu-open → activation
 * pipeline that MapML.js's test is really validating. Tab-walking
 * *into* the layer control is orthogonal and covered end-to-end by
 * [tests/controls-list.spec.ts](controls-list.spec.ts).
 */
test.describe('layer menu \u2014 Shift+F10 keyboard open + Enter/Space activation', () => {
  async function focusLayerCheckboxByLabel(page: Page, label: string): Promise<void> {
    // Focus the layer-control checkbox inside the matching fieldset.
    // Matches the tab-stop MapML.js's `_focusFirstLayer` shifts to
    // when the panel opens \u2014 the LayerContextMenu's
    // `#focusedLayerFieldset` walks `active.closest('fieldset.mapml-layer-item')`
    // from that same checkbox.
    await page.evaluate((wantLabel) => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      const fieldsets = Array.from(
        sr.querySelectorAll<HTMLFieldSetElement>('fieldset.mapml-layer-item')
      );
      const target = fieldsets.find(
        (fs) =>
          fs.querySelector('.mapml-layer-item-name')?.textContent?.includes(wantLabel) ?? false
      );
      const checkbox = target?.querySelector<HTMLInputElement>(
        'input.leaflet-control-layers-selector'
      );
      checkbox?.focus();
    }, label);
  }

  test('Shift+F10 opens the layer menu and Enter activates Zoom To Layer', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await focusLayerCheckboxByLabel(page, 'Australia');
    await page.keyboard.press('Shift+F10');

    // Menu opens and Zoom To Layer is focused (first item on open,
    // matching the right-click open path).
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();
    const focusedOnOpen = await viewer.evaluate(
      (el) => (el.shadowRoot as ShadowRoot).activeElement?.getAttribute('data-id') ?? null
    );
    expect(focusedOnOpen).toBe('zoom-to-layer');

    // Enter activates the focused Zoom To Layer item.
    await page.keyboard.press('Enter');
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();

    // Map jumps to the Australia bbox \u2014 same assertions as the
    // z-shortcut test above.
    const after = await viewer.evaluate((el) => {
      const map = (el as unknown as {
        renderer: { map: { getZoom(): number; getCenter(): { lng: number; lat: number } } };
      }).renderer.map;
      return { zoom: map.getZoom(), center: map.getCenter() };
    });
    expect(after.zoom).toBeGreaterThan(2);
    expect(after.zoom).toBeLessThanOrEqual(6);
    expect(after.center.lng).toBeGreaterThan(120);
    expect(after.center.lng).toBeLessThan(150);
    expect(after.center.lat).toBeGreaterThan(-35);
    expect(after.center.lat).toBeLessThan(-15);
  });

  test('Shift+F10 + ArrowDown + Space activates Copy Layer', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await focusLayerCheckboxByLabel(page, 'UK');
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    // ArrowDown moves focus from Zoom To Layer \u2192 Copy Layer.
    await page.keyboard.press('ArrowDown');
    const focused = await viewer.evaluate(
      (el) => (el.shadowRoot as ShadowRoot).activeElement?.getAttribute('data-id') ?? null
    );
    expect(focused).toBe('copy-layer');

    // Space activates the focused Copy Layer item (parity with Enter).
    await page.keyboard.press(' ');
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip.startsWith('<map-layer ')).toBe(true);
    expect(clip).toContain('label="UK"');
    expect(clip.endsWith('</map-layer>')).toBe(true);
  });

  test('Shift+F10 + Tab + Enter activates Copy Layer (Tab cycles from Zoom To Layer)', async ({
    page
  }) => {
    // Upstream test 3: Tab from Zoom \u2192 Copy, wrap Copy \u2192 Zoom, wrap
    // Zoom \u2192 Copy again, then Enter activates Copy. Two-item wrap
    // is exercised by the arrow-key describe above; here we pin the
    // Tab-lands-on-Copy \u2192 Enter-activates leg specifically.
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await focusLayerCheckboxByLabel(page, 'UK');
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip.startsWith('<map-layer ')).toBe(true);
    expect(clip).toContain('label="UK"');
  });

  test('Shift+F10 + Shift+Tab + Enter activates Copy Layer (Shift+Tab wraps upward to Copy)', async ({
    page
  }) => {
    // Upstream test 4: Shift+Tab wraps Zoom \u2192 Copy in a two-item
    // menu; Enter activates.
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await focusLayerCheckboxByLabel(page, 'UK');
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(LAYER_MENU)).toBeVisible();

    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(viewer.locator(LAYER_MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip.startsWith('<map-layer ')).toBe(true);
    expect(clip).toContain('label="UK"');
  });
});
