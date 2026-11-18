import { expect, test, type Page } from './hermetic-test';

/**
 * Context menu touch behaviour not yet covered by mapml-test (its
 * test/e2e/core/mapContextMenu.test.js and mapContextMenuKeyboard.test.js
 * test the menu's items, actions and keys); it belongs to its
 * core/touchDevice.test.js:
 *   - opens on a long press
 */

const MENU = '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu):not(.mapml-submenu)';
const ITEM = (id: string): string => `${MENU} button[data-id="${id}"]`;
const SUBMENU = '.mapml-contextmenu.mapml-submenu';

async function rightClickCanvas(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').click({ button: 'right' });
}

/**
 * Long-press (touch) opens the map-level context menu. MapLibre only
 * fires its `contextmenu` map event from a native DOM `contextmenu`,
 * which the browser suppresses on the canvas during touch gestures, so
 * the menu detects the long-press itself (see `#bindToCanvas` in
 * src/controls/ContextMenu.ts). Ports the intent of MapML.js's
 * test/e2e/core/touchDevice.test.js, which gets long-press from
 * Leaflet's TapHold handler.
 */
test.describe('ContextMenu long-press (touch)', () => {
  test.use({ hasTouch: true });

  // Dispatch a single-finger touchstart at the canvas centre and,
  // optionally, a follow-up touchmove, returning the press point.
  async function pressCanvas(
    page: Page,
    moveBy?: { dx: number; dy: number }
  ): Promise<void> {
    await page.locator('mapml-viewer').evaluate((el, move) => {
      const container = (el as HTMLElement).shadowRoot!.querySelector(
        '.maplibregl-canvas-container'
      ) as HTMLElement;
      const rect = container.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const mk = (cx: number, cy: number): Touch =>
        new Touch({ identifier: 1, target: container, clientX: cx, clientY: cy });
      const start = mk(x, y);
      container.dispatchEvent(
        new TouchEvent('touchstart', {
          bubbles: true,
          cancelable: true,
          touches: [start],
          targetTouches: [start],
          changedTouches: [start]
        })
      );
      if (move) {
        const moved = mk(x + move.dx, y + move.dy);
        container.dispatchEvent(
          new TouchEvent('touchmove', {
            bubbles: true,
            cancelable: true,
            touches: [moved],
            targetTouches: [moved],
            changedTouches: [moved]
          })
        );
      }
    }, moveBy ?? null);
  }

  test('a long-press on the canvas opens the map context menu', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const menu = viewer.locator(MENU);

    await expect(menu).toBeHidden();
    await pressCanvas(page);
    // The 600ms long-press timer fires while the finger is still down.
    await expect(menu).toBeVisible({ timeout: 3000 });
  });

  test('a pan (touchmove beyond tolerance) does not open the menu', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const menu = viewer.locator(MENU);

    await expect(menu).toBeHidden();
    await pressCanvas(page, { dx: 60, dy: 0 });
    // Wait past the long-press threshold; the move should have cancelled it.
    await page.waitForTimeout(900);
    await expect(menu).toBeHidden();
  });

  test('a synthesized touch hover on Copy does not pre-open the submenu (tap opens it)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);
    const submenu = viewer.locator(SUBMENU);
    await expect(submenu).toBeHidden();

    // A real touch tap synthesizes a `pointerenter` (pointerType
    // 'touch') *before* the click. That must not open the submenu — if
    // it did, the click would land on the newly-positioned `copy-map`
    // and copy to the clipboard instead of opening the submenu.
    await viewer.locator(ITEM('copy')).dispatchEvent('pointerenter', { pointerType: 'touch' });
    await expect(submenu).toBeHidden();

    // Tapping Copy opens the submenu via its click handler.
    await viewer.locator(ITEM('copy')).tap();
    await expect(submenu).toBeVisible();
  });
});
