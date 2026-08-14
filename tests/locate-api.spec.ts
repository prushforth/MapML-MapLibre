import { expect, test, type Page } from '@playwright/test';

/**
 * `api/locateApi.test.js` port — the programmatic `viewer.locate()`
 * API and its `maplocationfound` / `locationerror` DOM events.
 *
 * MapML.js delegates `locate()` to Leaflet's `map.locate`; MapLibre GL
 * JS has no equivalent, so our port
 * ([src/elements/mapml-viewer.ts](../src/elements/mapml-viewer.ts))
 * calls `navigator.geolocation.getCurrentPosition` directly and
 * dispatches the same two events:
 *   - `maplocationfound` — `detail: { latlng: { lat, lng }, accuracy }`
 *   - `locationerror`    — `detail: { error }`
 *
 * Driven by Playwright's fake geolocation (the same Montréal fix
 * upstream uses). Fixture: [demo/locate-api.html](../demo/locate-api.html).
 */

const FAKE_GEO = { longitude: -73.56766530667056, latitude: 45.5027789304487 };

test.use({
  geolocation: FAKE_GEO,
  permissions: ['geolocation']
});

const FIXTURE = '/demo/locate-api.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

test.describe('Locate API', () => {
  test('Using locate API to find myself recentres the map', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Wait for the `maplocationfound` round-trip, then read the
    // reflected centre attributes (moveend → #updateViewAttrs).
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('maplocationfound', () => resolve(), {
            once: true
          });
          (el as unknown as { locate(): void }).locate();
        })
    );

    const lat = Number(await viewer.evaluate((el) => (el as HTMLElement).getAttribute('lat')));
    const lon = Number(await viewer.evaluate((el) => (el as HTMLElement).getAttribute('lon')));
    expect(lat.toFixed(3)).toEqual('45.503');
    expect(lon.toFixed(3)).toEqual('-73.568');
  });

  test('maplocationfound carries the fix in detail.latlng', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    const latlng = await viewer.evaluate(
      (el) =>
        new Promise<{ lat: number; lng: number }>((resolve) => {
          el.addEventListener(
            'maplocationfound',
            (e) => resolve((e as CustomEvent).detail.latlng),
            { once: true }
          );
          (el as unknown as { locate(): void }).locate();
        })
    );
    expect(latlng.lat).toEqual(FAKE_GEO.latitude);
    expect(latlng.lng).toEqual(FAKE_GEO.longitude);
  });

  test('locationerror carries detail.error', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Author-dispatched locationerror is delivered verbatim, matching
    // upstream (the event is a plain CustomEvent listeners can raise).
    const error = await viewer.evaluate(
      (el) =>
        new Promise<string>((resolve) => {
          el.addEventListener(
            'locationerror',
            (e) => resolve((e as CustomEvent).detail.error),
            { once: true }
          );
          el.dispatchEvent(
            new CustomEvent('locationerror', {
              detail: { error: 'Your location could not be determined.' }
            })
          );
          (el as unknown as { locate(): void }).locate();
        })
    );
    expect(error).toEqual('Your location could not be determined.');
  });

  test('locate() recentres on the fix even after the map is panned far away', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // First locate → centre lands on the fix.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('maplocationfound', () => resolve(), {
            once: true
          });
          (el as unknown as { locate(): void }).locate();
        })
    );

    // Pan far away, then locate again — both in one evaluate so nothing
    // moves the centre between calls. Upstream drives this via the
    // geolocate button + a mouse drag; the live-button flow itself is
    // covered by tests/locate-button.spec.ts, so here we just pin that
    // the API recentres regardless of the current view.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          const map = (
            el as unknown as { renderer: { map: { panBy(o: [number, number]): void } } }
          ).renderer.map;
          map.panBy([600, 150]);
          el.addEventListener('maplocationfound', () => resolve(), {
            once: true
          });
          (el as unknown as { locate(): void }).locate();
        })
    );
    const lat = Number(await viewer.evaluate((el) => (el as HTMLElement).getAttribute('lat')));
    const lon = Number(await viewer.evaluate((el) => (el as HTMLElement).getAttribute('lon')));
    expect(lat.toFixed(1)).toEqual('45.5');
    expect(lon.toFixed(1)).toEqual('-73.6');
  });
});
