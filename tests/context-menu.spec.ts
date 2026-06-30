import { expect, test, type Page } from '@playwright/test';

/**
 * Context menu (MVP):
 *   - opens on right-click + ContextMenu/Shift+F10 keys
 *   - Back/Forward/Reload reflect history state and use locale labels
 *   - keyboard semantics match MapML.js: only Ctrl+R / Alt+Arrow are map-wide;
 *     single-letter shortcuts (F, T) work only while the menu is open
 *   - Toggle Controls hides every MapLibre corner except attribution
 */

const MENU = '.mapml-contextmenu';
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
  test('right-click on the canvas opens the menu; Escape closes it', async ({ page }) => {
    await page.goto('/demo/');
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const menu = viewer.locator(MENU);

    await expect(menu).toBeHidden();
    await rightClickCanvas(page);
    await expect(menu).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });

  test('menu uses MapML locale labels (English: Back / Forward / Reload / View fullscreen / Toggle Controls)', async ({ page }) => {
    await page.goto('/demo/');
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    await expect(viewer.locator(ITEM('back'))).toContainText('Back');
    await expect(viewer.locator(ITEM('forward'))).toContainText('Forward');
    await expect(viewer.locator(ITEM('reload'))).toContainText('Reload');
    await expect(viewer.locator(ITEM('fullscreen'))).toContainText('View fullscreen');
    await expect(viewer.locator(ITEM('toggle-controls'))).toContainText('Toggle Controls');

    // Shortcut hints stay English (policy match with MapML.js).
    await expect(viewer.locator(`${ITEM('back')} kbd`)).toHaveText('Alt+Left Arrow');
    await expect(viewer.locator(`${ITEM('reload')} kbd`)).toHaveText('Ctrl+R');
  });

  test('Back/Forward/Reload items are disabled on a fresh viewer (history ring has one entry)', async ({ page }) => {
    await page.goto('/demo/');
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    for (const id of ['back', 'forward', 'reload']) {
      const item = viewer.locator(ITEM(id));
      await expect(item).toBeVisible();
      await expect(item).toBeDisabled();
    }
  });

  test('Back becomes enabled after a moveend pushes a second history entry; clicking Back rewinds', async ({ page }) => {
    await page.goto('/demo/');
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await pushHistoryEntry(page, 10, 20, 3);
    await rightClickCanvas(page);
    await expect(viewer.locator(ITEM('back'))).toBeEnabled();

    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          const root = el.shadowRoot as ShadowRoot;
          root.querySelector<HTMLButtonElement>('.mapml-contextmenu button[data-id="back"]')?.click();
        })
    );

    await expect(viewer.locator(MENU)).toBeHidden();

    await rightClickCanvas(page);
    await expect(viewer.locator(ITEM('back'))).toBeDisabled();
    await expect(viewer.locator(ITEM('forward'))).toBeEnabled();
  });

  test('Alt+ArrowLeft / Alt+ArrowRight navigate the history ring (map-wide; menu may be closed)', async ({ page }) => {
    await page.goto('/demo/');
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

  test('Single-letter shortcut "T" is inert when the menu is closed (matches MapML.js)', async ({ page }) => {
    await page.goto('/demo/');
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
    await canvas.focus();
    await page.keyboard.press('t');
    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
  });

  test('Toggle Controls (via menu) hides every MapLibre corner except the attribution control', async ({ page }) => {
    await page.goto('/demo/');
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-top-right .mapml-layer-control')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-left .maplibregl-ctrl-scale')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-geolocate')).toBeVisible();

    await rightClickCanvas(page);
    await viewer.locator(ITEM('toggle-controls')).click();
    await expect(viewer.locator(MENU)).toBeHidden();

    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeHidden();
    await expect(viewer.locator('.maplibregl-ctrl-top-right')).toBeHidden();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-left')).toBeHidden();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-geolocate')).toBeHidden();

    await rightClickCanvas(page);
    await viewer.locator(ITEM('toggle-controls')).click();
    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-geolocate')).toBeVisible();
  });

  test('ContextMenu key opens the menu and focuses the first enabled item', async ({ page }) => {
    await page.goto('/demo/');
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
});
