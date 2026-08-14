import { expect, test, type Page } from '@playwright/test';

/**
 * `controlslist` / `controlsList` DOMTokenList API.
 *
 * Ports the observable behaviour from upstream
 * `MapML.js/test/e2e/api/mapml-viewer/controlsListApi.test.js` and the
 * `controlslist` sections of `mapml-viewerControls.test.js`.
 *
 * Selectors used to prove control presence/absence:
 *  - Zoom (`nav`)      : `.maplibregl-ctrl-zoom-in`
 *  - Reload            : `.mapml-reload-button`
 *  - Fullscreen        : `.maplibregl-ctrl-fullscreen`
 *  - LayerControl      : `.mapml-layer-control`
 *  - Scale             : `.maplibregl-ctrl-scale`
 *  - Attribution       : `.maplibregl-ctrl-attrib`
 *  - Geolocate         : `.maplibregl-ctrl-geolocate`
 *
 * All selectors run inside the viewer's shadow root because the map
 * container + controls are mounted there.
 */

const FIXTURE = '/demo/controls-list.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

async function setControlsList(page: Page, value: string | null): Promise<void> {
  await page.evaluate((v) => {
    const viewer = document.querySelector('mapml-viewer') as HTMLElement;
    if (v === null) viewer.removeAttribute('controlslist');
    else viewer.setAttribute('controlslist', v);
  }, value);
  // Attribute changes trigger uninstall + async re-install; give MapLibre
  // a chance to add the controls back before assertions run.
  await page.waitForTimeout(50);
}

test.describe('controlslist attribute', () => {
  test('default (no controlslist): geolocate is NOT installed; other defaults are', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Defaults present.
    await expect(viewer.locator('.maplibregl-ctrl-zoom-in')).toHaveCount(1);
    await expect(viewer.locator('.mapml-reload-button')).toHaveCount(1);
    await expect(viewer.locator('.maplibregl-ctrl-fullscreen')).toHaveCount(1);
    await expect(viewer.locator('.mapml-layer-control')).toHaveCount(1);
    await expect(viewer.locator('.maplibregl-ctrl-scale')).toHaveCount(1);
    await expect(viewer.locator('.maplibregl-ctrl-attrib')).toHaveCount(1);
    // Opt-in default: absent.
    await expect(viewer.locator('.maplibregl-ctrl-geolocate')).toHaveCount(0);
  });

  test('controlslist="geolocation" installs the geolocate button', async ({ page }) => {
    await gotoFixture(page);
    await setControlsList(page, 'geolocation');
    const viewer = page.locator('mapml-viewer');
    await expect(viewer.locator('.maplibregl-ctrl-geolocate')).toHaveCount(1);
  });

  test('subtractive tokens hide their controls', async ({ page }) => {
    await gotoFixture(page);
    await setControlsList(page, 'noreload nozoom nolayer nofullscreen noscale');
    const viewer = page.locator('mapml-viewer');
    await expect(viewer.locator('.maplibregl-ctrl-zoom-in')).toHaveCount(0);
    await expect(viewer.locator('.mapml-reload-button')).toHaveCount(0);
    await expect(viewer.locator('.maplibregl-ctrl-fullscreen')).toHaveCount(0);
    await expect(viewer.locator('.mapml-layer-control')).toHaveCount(0);
    await expect(viewer.locator('.maplibregl-ctrl-scale')).toHaveCount(0);
    // Attribution always stays (matches upstream — not in the token set).
    await expect(viewer.locator('.maplibregl-ctrl-attrib')).toHaveCount(1);
    // Opt-in geolocate remains absent since the token wasn't listed.
    await expect(viewer.locator('.maplibregl-ctrl-geolocate')).toHaveCount(0);
  });

  test('controlsList.add("geolocation") reflects to the attribute AND installs the button', async ({ page }) => {
    await gotoFixture(page);
    const attrBefore = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.getAttribute('controlslist')
    );
    expect(attrBefore).toBeNull();

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & { controlsList: { add: (t: string) => void } };
      v.controlsList.add('geolocation');
    });
    await page.waitForTimeout(50);

    const attrAfter = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.getAttribute('controlslist')
    );
    expect(attrAfter).toBe('geolocation');
    await expect(page.locator('mapml-viewer .maplibregl-ctrl-geolocate')).toHaveCount(1);
  });

  test('controlsList.remove("geolocation") hides the button and reflects to the attribute', async ({ page }) => {
    await gotoFixture(page);
    await setControlsList(page, 'geolocation');
    await expect(page.locator('mapml-viewer .maplibregl-ctrl-geolocate')).toHaveCount(1);

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & { controlsList: { remove: (t: string) => void } };
      v.controlsList.remove('geolocation');
    });
    await page.waitForTimeout(50);

    const attr = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.getAttribute('controlslist')
    );
    expect(attr).toBe('');
    await expect(page.locator('mapml-viewer .maplibregl-ctrl-geolocate')).toHaveCount(0);
  });

  test('controlsList.supports() validates against the token domain', async ({ page }) => {
    await gotoFixture(page);
    const result = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & { controlsList: { supports: (t: string) => boolean } };
      return {
        geolocation: v.controlsList.supports('geolocation'),
        noreload: v.controlsList.supports('noreload'),
        search: v.controlsList.supports('search'),
        nope: v.controlsList.supports('nope'),
        empty: v.controlsList.supports('')
      };
    });
    expect(result).toEqual({
      geolocation: true,
      noreload: true,
      search: true,
      nope: false,
      empty: false
    });
  });

  test('controlslist survives toggling `controls` off and on', async ({ page }) => {
    await gotoFixture(page);
    await setControlsList(page, 'geolocation noreload');
    await expect(page.locator('mapml-viewer .maplibregl-ctrl-geolocate')).toHaveCount(1);
    await expect(page.locator('mapml-viewer .mapml-reload-button')).toHaveCount(0);

    // Turn controls off — everything torn down.
    await page.evaluate(() => document.querySelector('mapml-viewer')!.removeAttribute('controls'));
    await page.waitForTimeout(50);
    await expect(page.locator('mapml-viewer .maplibregl-ctrl-geolocate')).toHaveCount(0);
    await expect(page.locator('mapml-viewer .maplibregl-ctrl-zoom-in')).toHaveCount(0);

    // Attribute preserved across the toggle.
    const preserved = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.getAttribute('controlslist')
    );
    expect(preserved).toBe('geolocation noreload');

    // Turn controls back on — token set still honoured.
    await page.evaluate(() => document.querySelector('mapml-viewer')!.setAttribute('controls', ''));
    await page.waitForTimeout(80);
    await expect(page.locator('mapml-viewer .maplibregl-ctrl-geolocate')).toHaveCount(1);
    await expect(page.locator('mapml-viewer .mapml-reload-button')).toHaveCount(0);
  });

  test('controlslist="search" installs the search button', async ({ page }) => {
    await gotoFixture(page);
    await setControlsList(page, 'search');
    const attr = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.getAttribute('controlslist')
    );
    expect(attr).toBe('search');
    await expect(page.locator('mapml-viewer .mapml-search-button')).toHaveCount(1);
  });

  test('controlsList.add("search") reflects to the attribute AND installs the button', async ({
    page
  }) => {
    await gotoFixture(page);
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        controlsList: { add: (t: string) => void };
      };
      v.controlsList.add('search');
    });
    await page.waitForTimeout(50);
    const attr = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.getAttribute('controlslist')
    );
    expect(attr).toBe('search');
    await expect(page.locator('mapml-viewer .mapml-search-button')).toHaveCount(1);
  });

  test('controlsList.remove("search") hides the button and reflects to the attribute', async ({
    page
  }) => {
    await gotoFixture(page);
    await setControlsList(page, 'search');
    await expect(page.locator('mapml-viewer .mapml-search-button')).toHaveCount(1);

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        controlsList: { remove: (t: string) => void };
      };
      v.controlsList.remove('search');
    });
    await page.waitForTimeout(50);
    const attr = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.getAttribute('controlslist')
    );
    expect(attr).toBe('');
    await expect(page.locator('mapml-viewer .mapml-search-button')).toHaveCount(0);
  });
});
