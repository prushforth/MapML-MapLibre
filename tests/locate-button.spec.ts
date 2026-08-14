import { expect, test, type Page } from '@playwright/test';

/**
 * `mapml-viewer/locateButton.test.js` port — end-to-end geolocate
 * control behaviour.
 *
 * Upstream (MapML.js) asserts the full click-through experience:
 *   1. Clicking the geolocate button drives the map to the fake
 *      geolocation and stamps a "My current location, shown on map"
 *      tooltip on the marker.
 *   2. Repeated clicks cycle the button title through Off → On.
 *   3. Panning the map away from the tracked location transitions to
 *      the BACKGROUND (last-known) state.
 *
 * The complementary *localised strings* surface — button title +
 * user-location dot label + permanent popup text across the five
 * bundled languages — is already covered end-to-end by the
 * `locale — geolocate control` block in
 * [tests/i18n.spec.ts](tests/i18n.spec.ts). That block simulates
 * MapLibre's state transitions by flipping the `.maplibregl-ctrl-
 * geolocate-{active,background}` classes directly (deterministic in
 * CI). This spec instead exercises the **real** MapLibre state
 * machine driven by Playwright's fake geolocation, so we know the
 * click path itself works end-to-end.
 *
 * Fixture: [demo/controls-list.html](../demo/controls-list.html)
 * (an OSMTILE viewer with one layer; `controlslist="geolocation"`
 * is flipped on at test time). Upstream's CBMTILE fixture isn't
 * portable — v1 is OSMTILE-only — but nothing in the geolocate
 * flow depends on the projection.
 */

const FIXTURE = '/demo/controls-list.html';

// Same Montréal fix upstream uses, so anyone diffing the two tests
// side-by-side sees the same numbers land in the same slots.
const FAKE_GEO = { longitude: -73.56766530667056, latitude: 45.5027789304487 };

test.use({
  geolocation: FAKE_GEO,
  permissions: ['geolocation']
});

async function gotoFixtureWithGeolocateEnabled(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Opt into the geolocate control (default is off per controlslist
  // semantics). MapLibre's `_finishSetupUI` is async — wait until the
  // button is in the shadow root before returning.
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    v.setAttribute('controlslist', 'geolocation');
  });
  await page.locator('mapml-viewer button.maplibregl-ctrl-geolocate').waitFor();
}

test.describe('geolocate button — end-to-end state transitions', () => {
  test('clicking the button drives the map to the fake fix and shows the "current location" popup', async ({
    page
  }) => {
    await gotoFixtureWithGeolocateEnabled(page);
    const viewer = page.locator('mapml-viewer');
    const btn = viewer.locator('button.maplibregl-ctrl-geolocate');

    // Initial title = Off. Our MapmlGeolocateControl observer sets
    // this from the empty class list; MapLibre also sets the same
    // value via the `GeolocateControl.FindMyLocation` locale key.
    await expect(btn).toHaveAttribute(
      'title',
      'Show my location - location tracking off'
    );

    await btn.click();

    // ACTIVE_LOCK: MapLibre adds the class once the fake fix arrives;
    // our MutationObserver flips the button title in the same tick.
    await expect(btn).toHaveClass(/maplibregl-ctrl-geolocate-active/, {
      timeout: 5000
    });
    await expect(btn).toHaveAttribute(
      'title',
      'Show my location - location tracking on'
    );

    // Map center has flown / fit-bounded to the fake fix.
    // (Upstream reads `viewer.lat/lon`; we don't reflect the current
    // centre onto attributes yet — see TODO.md — so read it from the
    // renderer directly.) MapLibre's `fitBounds` animates, so poll
    // until the ease settles at the target rather than sampling
    // mid-flight.
    const readCenter = async (): Promise<{ lng: number; lat: number }> =>
      viewer.evaluate((el) => {
        const map = (
          el as unknown as {
            renderer: { map: { getCenter(): { lng: number; lat: number } } };
          }
        ).renderer.map;
        const c = map.getCenter();
        return { lng: c.lng, lat: c.lat };
      });
    await expect
      .poll(async () => Math.abs((await readCenter()).lat - FAKE_GEO.latitude), {
        timeout: 5000
      })
      .toBeLessThan(0.01);
    await expect
      .poll(async () => Math.abs((await readCenter()).lng - FAKE_GEO.longitude), {
        timeout: 5000
      })
      .toBeLessThan(0.01);

    // Permanent popup pinned to the user-location dot, carrying the
    // localised current-location text. MapML.js gets this from
    // Leaflet's `bindTooltip(text, { permanent: true })`; our port
    // realises it with a `maplibregl.Popup` in
    // src/controls/MapmlGeolocateControl.ts.
    const popup = viewer.locator('.maplibregl-popup.mapml-user-location-popup');
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('My current location, shown on map');
    // No close-X (matches Leaflet-tooltip semantics — `closeButton:
    // false` in the Popup options).
    await expect(popup.locator('.maplibregl-popup-close-button')).toHaveCount(0);

    // User-location dot inherited the same localised label and is a
    // keyboard tab stop (matches Leaflet Marker `keyboard: true`).
    const dot = viewer.locator('.maplibregl-user-location-dot');
    await expect(dot).toHaveAttribute(
      'aria-label',
      'My current location, shown on map'
    );
    await expect(dot).toHaveAttribute('tabindex', '0');
  });

  test('second click deactivates tracking, flips title back to Off, and tears down the popup', async ({
    page
  }) => {
    await gotoFixtureWithGeolocateEnabled(page);
    const viewer = page.locator('mapml-viewer');
    const btn = viewer.locator('button.maplibregl-ctrl-geolocate');

    // Click once → active.
    await btn.click();
    await expect(btn).toHaveClass(/maplibregl-ctrl-geolocate-active/, {
      timeout: 5000
    });
    await expect(btn).toHaveAttribute(
      'title',
      'Show my location - location tracking on'
    );

    // Click again → off. MapLibre strips both state classes.
    await btn.click();
    await expect(btn).not.toHaveClass(/maplibregl-ctrl-geolocate-active/);
    await expect(btn).not.toHaveClass(/maplibregl-ctrl-geolocate-background/);
    await expect(btn).toHaveAttribute(
      'title',
      'Show my location - location tracking off'
    );

    // Popup gone with tracking.
    await expect(
      viewer.locator('.maplibregl-popup.mapml-user-location-popup')
    ).toHaveCount(0);
  });

  test('panning away from the tracked location transitions to BACKGROUND (last-known) state', async ({
    page
  }) => {
    await gotoFixtureWithGeolocateEnabled(page);
    const viewer = page.locator('mapml-viewer');
    const btn = viewer.locator('button.maplibregl-ctrl-geolocate');

    // Enter ACTIVE_LOCK.
    await btn.click();
    await expect(btn).toHaveClass(/maplibregl-ctrl-geolocate-active/, {
      timeout: 5000
    });

    // Programmatically pan the map. MapLibre's GeolocateControl
    // listens on `movestart` and transitions ACTIVE_LOCK → BACKGROUND
    // whenever the move source is not itself. `panBy` fires movestart
    // without the internal `geolocateSource` flag, so it takes the
    // same code path a user drag would. Upstream drives this with a
    // real mouse drag; we use the programmatic route for CI
    // determinism (same state class transition either way).
    await viewer.evaluate((el) => {
      const map = (
        el as unknown as {
          renderer: { map: { panBy(offset: [number, number]): void } };
        }
      ).renderer.map;
      map.panBy([300, 300]);
    });

    // BACKGROUND: button title + dot label swap, permanent popup goes
    // away (MapML.js's non-permanent tooltip is hover-only in this
    // state; our port drops it entirely).
    await expect(btn).toHaveClass(/maplibregl-ctrl-geolocate-background/);
    await expect(btn).toHaveAttribute(
      'title',
      'Show my location - last known location shown'
    );
    const dot = viewer.locator('.maplibregl-user-location-dot');
    await expect(dot).toHaveAttribute(
      'aria-label',
      'My last known location, shown on map'
    );
    await expect(
      viewer.locator('.maplibregl-popup.mapml-user-location-popup')
    ).toHaveCount(0);
  });
});
