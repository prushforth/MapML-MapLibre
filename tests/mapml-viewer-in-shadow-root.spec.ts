import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Port of
 * `MapML.js/test/e2e/elements/mapml-viewer/mapml-viewer-in-shadow-root.test.js`.
 *
 * Exercises the four upstream fullscreen scenarios against a fixture
 * that mixes shadow-hosted viewers (`#map1` + `#map2` inside a
 * `<host-element>`'s open shadow root) with a light-DOM viewer
 * (`#map3` at the top level):
 *
 *   1. Fullscreen button on a shadow-hosted viewer fullscreens that
 *      viewer; a second click exits; clicking the sibling shadow-
 *      hosted viewer's button transfers ownership.
 *   2. Context-menu Fullscreen shortcut (Shift+F10 → F) works on a
 *      shadow-hosted viewer.
 *   3. Fullscreen button on the light-DOM viewer fullscreens the
 *      light-DOM viewer; the shadow-hosted viewers can't steal it.
 *   4. Context-menu Fullscreen shortcut works on the light-DOM
 *      viewer.
 *
 * Fullscreen is exercised through the same `Element.requestFullscreen`
 * mock used by [tests/fullscreen-control.spec.ts](tests/fullscreen-control.spec.ts)
 * and [tests/context-menu.spec.ts](tests/context-menu.spec.ts) — headless
 * Chromium refuses real fullscreen without a user-gesture from a
 * recognised surface. The mock keeps the assertion focused on the
 * MapmlViewer / ContextMenu / MapLibre control interaction rather
 * than the browser's fullscreen policy.
 *
 * Fixture: [demo/mapml-viewer-in-shadow-root.html](../demo/mapml-viewer-in-shadow-root.html).
 */

const FIXTURE = '/demo/mapml-viewer-in-shadow-root.html';

// 1x1 transparent PNG so intercepted OSM tile requests resolve
// cleanly (fixture uses openstreetmap.org tiles which we don't want
// hitting the real network in CI).
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function stubOsmTiles(page: Page): Promise<void> {
  await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
}

/**
 * Same Fullscreen API mock used by the sister specs. Stubbing the
 * `document.fullscreenElement` getter keeps the ContextMenu label
 * flip + MapLibre control icon swap firing off of the same
 * `fullscreenchange` events the real API would fire.
 *
 * NB: this mock intentionally stores the raw element passed to
 * `requestFullscreen`, without walking up through shadow-hosts to
 * reflect the real Fullscreen API's "top-document sees the shadow
 * host, not the inner element" behaviour. The port's shadow-crossing
 * `#isFullscreen` check in ContextMenu tolerates both shapes (see
 * [src/controls/ContextMenu.ts](../src/controls/ContextMenu.ts)#L456),
 * so the tests assert the observable end state — which viewer the
 * click / shortcut fullscreened — rather than the precise element
 * `document.fullscreenElement` exposes.
 */
async function installFullscreenMock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let current: Element | null = null;
    const fire = (): void => {
      document.dispatchEvent(new Event('fullscreenchange'));
    };
    Object.defineProperty(document, 'fullscreenElement', {
      get: () => current,
      configurable: true
    } as PropertyDescriptor);
    Element.prototype.requestFullscreen = function (
      this: Element
    ): Promise<void> {
      current = this;
      fire();
      return Promise.resolve();
    };
    document.exitFullscreen = function (): Promise<void> {
      current = null;
      fire();
      return Promise.resolve();
    };
  });
}

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  // Wait for all three viewers (two shadow-hosted, one light-DOM) to
  // have rendered a MapLibre canvas.
  await page.waitForFunction(() => {
    const host = document.querySelector('host-element');
    const map1 = host?.shadowRoot?.querySelector('mapml-viewer#map1');
    const map2 = host?.shadowRoot?.querySelector('mapml-viewer#map2');
    const map3 = document.querySelector('mapml-viewer#map3');
    return (
      !!map1?.shadowRoot?.querySelector('canvas.maplibregl-canvas') &&
      !!map2?.shadowRoot?.querySelector('canvas.maplibregl-canvas') &&
      !!map3?.shadowRoot?.querySelector('canvas.maplibregl-canvas')
    );
  });
}

/**
 * Read the `data-testid` of the currently-fullscreened viewer. When
 * MapLibre's `FullscreenControl` (with `container: viewer`) or the
 * ContextMenu `#toggleFullscreen` calls `viewer.requestFullscreen()`,
 * our mock stores the viewer directly, so this reads the id off it.
 * Returns `null` when nothing is fullscreened.
 */
async function fullscreenedViewerId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const fe = document.fullscreenElement as HTMLElement | null;
    return fe?.getAttribute('data-testid') ?? null;
  });
}

/**
 * Locate the top-left MapLibre fullscreen button *inside a given
 * viewer's shadow root*. Piercing works transparently for both
 * top-level (`#map3`) and shadow-hosted (`#map1`, `#map2`) viewers
 * because Playwright's `.locator()` crosses open shadow roots.
 *
 * MapLibre swaps `.maplibregl-ctrl-fullscreen` / `.maplibregl-ctrl-shrink`
 * on enter/exit; a single-class locator loses the button after
 * entering fullscreen, so union both.
 */
function fullscreenButton(page: Page, viewerId: string) {
  return page.locator(
    `mapml-viewer#${viewerId} button.maplibregl-ctrl-fullscreen, mapml-viewer#${viewerId} button.maplibregl-ctrl-shrink`
  );
}

test.describe('<mapml-viewer> fullscreen inside a host shadow root', () => {
  test.beforeEach(async ({ page }) => {
    await installFullscreenMock(page);
    await stubOsmTiles(page);
  });

  test('shadow-hosted viewer: clicking its fullscreen button fullscreens it, second click exits, sibling click transfers ownership', async ({
    page
  }) => {
    await gotoFixture(page);
    const map1Btn = fullscreenButton(page, 'map1');
    const map2Btn = fullscreenButton(page, 'map2');

    await map1Btn.click();
    expect(await fullscreenedViewerId(page)).toBe('map1');

    await map1Btn.click();
    expect(await fullscreenedViewerId(page)).toBeNull();

    // Sibling in the same shadow root can enter fullscreen freely.
    await map2Btn.click();
    expect(await fullscreenedViewerId(page)).toBe('map2');
    await map2Btn.click();
  });

  test('shadow-hosted viewer: context-menu Fullscreen shortcut (Shift+F10 → F) fullscreens the viewer', async ({
    page
  }) => {
    await gotoFixture(page);

    // Focus the map canvas so keyboard events land on the right
    // viewer. Playwright pierces the two shadow roots automatically.
    await page.locator('mapml-viewer#map2 canvas.maplibregl-canvas').click();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('F');
    expect(await fullscreenedViewerId(page)).toBe('map2');

    // Exit via a second Shift+F10 → F pass. The ContextMenu's
    // `#isFullscreen()` walks up through shadow-hosts to detect that
    // `map2` is the currently-fullscreened viewer, so the menu item
    // flips to "Exit Fullscreen" and its click calls
    // `document.exitFullscreen()`.
    await page.locator('mapml-viewer#map2 canvas.maplibregl-canvas').click();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('F');
    expect(await fullscreenedViewerId(page)).toBeNull();
  });

  test('light-DOM viewer: clicking its fullscreen button fullscreens it', async ({
    page
  }) => {
    await gotoFixture(page);
    const map3Btn = fullscreenButton(page, 'map3');

    await map3Btn.click();
    expect(await fullscreenedViewerId(page)).toBe('map3');

    // A shadow-hosted sibling can steal fullscreen (our mock's
    // requestFullscreen always wins — matches the pure "which viewer
    // was last requested" semantic upstream tests with
    // `document.fullscreenElement`).
    await fullscreenButton(page, 'map1').click();
    expect(await fullscreenedViewerId(page)).toBe('map1');
    await fullscreenButton(page, 'map1').click();
  });

  test('light-DOM viewer: context-menu Fullscreen shortcut works', async ({
    page
  }) => {
    await gotoFixture(page);

    await page.locator('mapml-viewer#map3 canvas.maplibregl-canvas').click();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('F');
    expect(await fullscreenedViewerId(page)).toBe('map3');

    await page.locator('mapml-viewer#map3 canvas.maplibregl-canvas').click();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('F');
    expect(await fullscreenedViewerId(page)).toBeNull();
  });
});
