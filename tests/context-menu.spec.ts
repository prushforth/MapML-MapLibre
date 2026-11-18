import { expect, test, type Page } from './hermetic-test';

/**
 * Context menu keyboard and touch behaviour not yet covered by mapml-test
 * (its test/e2e/core/mapContextMenu.test.js tests the menu's items and
 * actions):
 *   - opens on the ContextMenu key; Shift+F10 toggles it
 *   - Alt+Arrow are map-wide history shortcuts
 *   - the reload control and the menu follow the history
 *   - opens on a long press
 */

const MENU = '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu):not(.mapml-submenu)';
const ITEM = (id: string): string => `${MENU} button[data-id="${id}"]`;

async function pushHistoryEntry(page: Page, lng: number, lat: number, zoom: number): Promise<void> {
  await page.locator('mapml-viewer').evaluate(
    (el, args) =>
      new Promise<void>((resolve) => {
        el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
        const v = el as unknown as {
          renderer: { map: { jumpTo(opts: { center: [number, number]; zoom: number }): void } };
        };
        v.renderer.map.jumpTo({ center: [args.lng, args.lat], zoom: args.zoom });
      }),
    { lng, lat, zoom }
  );
}

async function rightClickCanvas(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').click({ button: 'right' });
}

test.describe('ContextMenu', () => {
  test('Alt+ArrowLeft / Alt+ArrowRight navigate the history ring (map-wide; menu may be closed)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await pushHistoryEntry(page, 10, 20, 3);
    await pushHistoryEntry(page, 30, 40, 5);

    await canvas.focus();

    // Arm a window-side promise that resolves on the next history change,
    // BEFORE pressing the key, to avoid the keypress-vs-evaluate race.
    const armWaiter = async (): Promise<void> => {
      await viewer.evaluate((el) => {
        (window as unknown as { __hc?: Promise<void> }).__hc = new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
        });
      });
    };
    const awaitWaiter = (): Promise<void> =>
      page.evaluate(() => (window as unknown as { __hc: Promise<void> }).__hc);

    await armWaiter();
    await page.keyboard.press('Alt+ArrowLeft');
    await awaitWaiter();
    expect(
      await viewer.evaluate(
        (el) => (el as unknown as { renderer: { map: { getZoom(): number } } }).renderer.map.getZoom()
      )
    ).toBeCloseTo(3, 5);

    await armWaiter();
    await page.keyboard.press('Alt+ArrowRight');
    await awaitWaiter();
    expect(
      await viewer.evaluate(
        (el) => (el as unknown as { renderer: { map: { getZoom(): number } } }).renderer.map.getZoom()
      )
    ).toBeCloseTo(5, 5);
  });

  test('ContextMenu key opens the menu and focuses the first enabled item', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await pushHistoryEntry(page, 10, 20, 3);
    await canvas.focus();
    await page.keyboard.press('ContextMenu');

    await expect(viewer.locator(MENU)).toBeVisible();
    const focusedId = await viewer.evaluate(
      (el) => (el.shadowRoot as ShadowRoot).activeElement?.getAttribute('data-id') ?? null
    );
    expect(focusedId).toBe('back');
  });

  test('top-left Reload control disables when historyIndex returns to 0 (back-to-initial and after reload)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    const reloadBtn = viewer.locator('.mapml-reload-button button');
    await canvas.waitFor();

    await expect(reloadBtn).toBeDisabled();

    await pushHistoryEntry(page, 10, 20, 4);
    await expect(reloadBtn).toBeEnabled();

    // Back to initial → reload control should re-disable, mirroring the menu item.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { back(): void }).back();
        })
    );
    await expect(reloadBtn).toBeDisabled();

    // Re-do via Forward — reload re-enables, then after Reload it goes disabled again.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { forward(): void }).forward();
        })
    );
    await expect(reloadBtn).toBeEnabled();

    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { reload(): void }).reload();
        })
    );
    await expect(reloadBtn).toBeDisabled();
  });

  test('menu-triggered fullscreen targets the viewer host so the FullscreenControl + shadow-DOM menu both stay in sync', async ({ page }) => {
    // Capture which element is asked to go fullscreen by the menu.
    await page.addInitScript(() => {
      (window as unknown as { __fsTarget?: Element | null }).__fsTarget = null;
      Element.prototype.requestFullscreen = function (this: Element): Promise<void> {
        (window as unknown as { __fsTarget: Element }).__fsTarget = this;
        return Promise.resolve();
      };
    });
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await rightClickCanvas(page);
    await viewer.locator(ITEM('fullscreen')).click();

    const sameAsHost = await viewer.evaluate(
      (el) => (window as unknown as { __fsTarget: Element | null }).__fsTarget === el
    );
    expect(sameAsHost).toBe(true);

    // The fullscreen target must own the shadow root that contains the
    // menu — that's what guarantees the menu renders once the browser
    // enters fullscreen on that element.
    const menuInsideTarget = await viewer.evaluate((el) => {
      const menu = (el.shadowRoot as ShadowRoot).querySelector(
        '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu):not(.mapml-submenu)'
      );
      if (!menu) return false;
      const root = menu.getRootNode() as ShadowRoot;
      return root instanceof ShadowRoot && root.host === el;
    });
    expect(menuInsideTarget).toBe(true);
  });

  test('Shift+F10 toggles the menu — second press closes it', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await canvas.focus();
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(MENU)).toBeVisible();
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(MENU)).toBeHidden();
  });

});

// -----------------------------------------------------------------------
// Copy / Paste submenu \u2014 map-level "Copy" opens a Map / Extent /
// Location popup; "Paste" writes the clipboard into the viewer.
// -----------------------------------------------------------------------

const SUBMENU = '.mapml-contextmenu.mapml-submenu';
const SUB_ITEM = (id: string): string => `${SUBMENU} button[data-id="${id}"]`;

// -----------------------------------------------------------------------
// Paste
// -----------------------------------------------------------------------

// -----------------------------------------------------------------------
// View Source
// -----------------------------------------------------------------------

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
