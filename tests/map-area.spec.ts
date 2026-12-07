/**
 * `<area is="map-area">` — keyboard access, MapML-MapLibre's own.
 *
 * MapML-MapLibre makes each area a keyboard focus stop (a feature focus
 * proxy named by its `alt`) whose Enter follows its `href`; MapML.js draws
 * areas for the pointer only (mapml-test docs/FINISHING.md, 1d). What areas
 * draw and what a click does is in mapml-test
 * test/e2e/elements/map-area/map-area.test.js.
 */
import { test, expect } from './hermetic-test';

const MAP = '[data-testid="area-map"]';

test.describe('<area is="map-area"> keyboard access', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('https://tile.openstreetmap.org/**', (route) =>
      route.fulfill({ status: 204, body: '' })
    );
    await page.goto('/demo/map-area.html', { waitUntil: 'networkidle' });
    await expect(
      page.locator('.mapml-feature-focus-proxy[aria-label="Rectangular area"]')
    ).toHaveCount(1);
  });

  test('an area is reachable as a keyboard focus proxy', async ({ page }) => {
    const names = await page.evaluate((sel) => {
      const root = (document.querySelector(sel) as HTMLElement & {
        renderRoot: ShadowRoot | null;
      }).renderRoot;
      return Array.from(root?.querySelectorAll('.mapml-feature-focus-proxy') ?? []).map(
        (el) => el.getAttribute('aria-label') ?? el.textContent ?? ''
      );
    }, MAP);
    expect(names.join('|')).toContain('Rectangular area');
  });

  test('activating an area focus proxy follows its href', async ({ page, context }) => {
    const proxy = page.locator('.mapml-feature-focus-proxy[role="link"][aria-label="Rectangular area"]');
    await proxy.focus();
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      proxy.press('Enter')
    ]);
    expect(popup.url()).toBe('https://example.com/rect');
    await popup.close();
  });
});
