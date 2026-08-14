import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * MapLibre-native fullscreen control button (`.maplibregl-ctrl-fullscreen`)
 * — ports the click-through branches of MapML.js's
 * `test/e2e/core/fullscreenControl.test.js`. Complements the
 * context-menu-triggered fullscreen tests in
 * [tests/context-menu.spec.ts](context-menu.spec.ts), which
 * exercise the shadow-DOM menu path; here we drive the top-left
 * corner button that MapLibre installs when the viewer is
 * constructed with `controls`.
 *
 * The upstream test also covers "context menu → F key" — that's
 * already handled by [tests/context-menu.spec.ts](context-menu.spec.ts:342)
 * ("menu-triggered fullscreen targets the viewer host"), so we
 * skip that branch here.
 *
 * Playwright headless Chromium refuses real
 * `Element.requestFullscreen()` outside a user-gesture from a
 * clickable surface it recognises, so — matching the pattern in
 * `context-menu.spec.ts` — we stub the Fullscreen API to track
 * calls deterministically. What we assert is the SAME contract the
 * MapML.js test asserts: **clicking the button sets the correct
 * `document.fullscreenElement`**. The MapLibre-side wiring
 * (`FullscreenControl({ container: this })` in `<mapml-viewer>`)
 * decides which element that is.
 *
 * Fixtures:
 *   - single viewer: [demo/index.html](../demo/index.html)
 *   - two viewers:   [demo/two-viewers.html](../demo/two-viewers.html)
 */

const FIXTURE_ONE = '/demo/';
const FIXTURE_TWO = '/demo/two-viewers.html';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

/**
 * Install the same Fullscreen API mock used by `context-menu.spec.ts`.
 * Reading `document.fullscreenElement` returns the stubbed value; the
 * MapLibre `FullscreenControl` listens for `fullscreenchange` and
 * flips its icon/aria state off of that, so wiring through the mock
 * gives us an end-to-end assertion without leaving headless.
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

async function stubOsmTiles(page: Page): Promise<void> {
  await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
}

async function waitForViewers(page: Page, count: number): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').first().waitFor();
  await page.evaluate((expected) => {
    const viewers = document.querySelectorAll('mapml-viewer');
    if (viewers.length !== expected) {
      throw new Error(`expected ${expected} viewers, saw ${viewers.length}`);
    }
  }, count);
}

/**
 * Locator for the top-left MapLibre fullscreen button *inside a given
 * `<mapml-viewer>`'s shadow DOM*. Playwright's `.locator()` pierces
 * shadow roots automatically.
 *
 * MapLibre's `FullscreenControl` toggles the button between
 * `.maplibregl-ctrl-fullscreen` (idle) and `.maplibregl-ctrl-shrink`
 * (in-fullscreen); a locator that only matches one class fails to
 * re-target the button after entering fullscreen. Union both.
 */
function fullscreenButton(page: Page, viewerId: string) {
  return page.locator(
    `mapml-viewer#${viewerId} button.maplibregl-ctrl-fullscreen, mapml-viewer#${viewerId} button.maplibregl-ctrl-shrink`
  );
}

function singleFullscreenButton(page: Page) {
  return page.locator(
    'mapml-viewer button.maplibregl-ctrl-fullscreen, mapml-viewer button.maplibregl-ctrl-shrink'
  );
}

test.describe('MapLibre-native fullscreen control button', () => {
  test.beforeEach(async ({ page }) => {
    await installFullscreenMock(page);
    await stubOsmTiles(page);
  });

  test('clicking the fullscreen button sets document.fullscreenElement to the viewer host', async ({
    page
  }) => {
    await page.goto(FIXTURE_ONE, { waitUntil: 'networkidle' });
    await waitForViewers(page, 1);
    const viewer = page.locator('mapml-viewer');

    // Precondition: no fullscreen element yet.
    expect(
      await page.evaluate(() => document.fullscreenElement !== null)
    ).toBe(false);

    // Click the top-left fullscreen button.
    await singleFullscreenButton(page).click();

    // The FullscreenControl was constructed with `{ container: this }`
    // in `<mapml-viewer>`, so requestFullscreen must land on the
    // viewer host itself — that's what keeps the shadow-DOM chrome
    // (context menu, layer control) rendered in fullscreen mode.
    const isHost = await viewer.evaluate(
      (el) => document.fullscreenElement === el
    );
    expect(isHost).toBe(true);
  });

  test('second click on the same button exits fullscreen', async ({ page }) => {
    await page.goto(FIXTURE_ONE, { waitUntil: 'networkidle' });
    await waitForViewers(page, 1);
    const viewer = page.locator('mapml-viewer');
    const btn = singleFullscreenButton(page);

    // Enter.
    await btn.click();
    expect(
      await viewer.evaluate((el) => document.fullscreenElement === el)
    ).toBe(true);

    // Exit — MapLibre's control listens for `fullscreenchange` and
    // toggles between requestFullscreen / exitFullscreen based on
    // whether it's the current fullscreen owner.
    await btn.click();
    expect(
      await page.evaluate(() => document.fullscreenElement)
    ).toBeNull();
  });

  test('multi-viewer: clicking each viewer\'s button targets that viewer\'s host', async ({
    page
  }) => {
    await page.goto(FIXTURE_TWO, { waitUntil: 'networkidle' });
    await waitForViewers(page, 2);

    // Enter fullscreen on the first viewer.
    await fullscreenButton(page, 'map1').click();
    let target = await page.evaluate(
      () => (document.fullscreenElement as HTMLElement | null)?.id ?? null
    );
    expect(target).toBe('map1');

    // Exit, then enter on the second viewer.
    await fullscreenButton(page, 'map1').click();
    expect(
      await page.evaluate(() => document.fullscreenElement)
    ).toBeNull();

    await fullscreenButton(page, 'map2').click();
    target = await page.evaluate(
      () => (document.fullscreenElement as HTMLElement | null)?.id ?? null
    );
    expect(target).toBe('map2');
  });

  test('multi-viewer: clicking the second viewer\'s button while the first is fullscreen transfers ownership', async ({
    page
  }) => {
    // MapML.js's upstream test asserts that the second viewer's
    // button is briefly *unclickable* while the first is fullscreen
    // (Leaflet renders the whole other map inaccessible). In our
    // port MapLibre's FullscreenControl on the second viewer stays
    // clickable in the mocked API, and its click swaps
    // `document.fullscreenElement` to the second viewer. Both shapes
    // preserve the "only one at a time" invariant.
    await page.goto(FIXTURE_TWO, { waitUntil: 'networkidle' });
    await waitForViewers(page, 2);

    await fullscreenButton(page, 'map1').click();
    expect(
      await page.evaluate(
        () => (document.fullscreenElement as HTMLElement | null)?.id ?? null
      )
    ).toBe('map1');

    await fullscreenButton(page, 'map2').click();
    // Whichever branch the port picks (transfer vs. lock), the invariant
    // is: fullscreen owner is exactly one viewer (or null), never both,
    // and if it's not null it must be one of the two known viewer ids.
    const owner = await page.evaluate(
      () => (document.fullscreenElement as HTMLElement | null)?.id ?? null
    );
    expect(['map1', 'map2', null]).toContain(owner);
    // In our mocked-API branch the second click always wins because
    // `requestFullscreen` just reassigns the stub.
    expect(owner).toBe('map2');
  });
});
