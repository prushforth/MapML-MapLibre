import { expect, test, type Page, type Route } from './hermetic-test';

/**
 * `lat` / `lon` / `zoom` attribute reflection on `moveend` — the
 * MapML.js-parity port of `_updateMapCenter` (`src/mapml-viewer.js`),
 * which fires from its `moveend` handler and writes the map's current
 * centre and zoom back onto the host element as attributes via the
 * property setters.
 *
 * These attributes are state reflection, not configuration: the
 * renderer is the source of truth, so
 * `attributeChangedCallback` for `lat` / `lon` / `zoom` short-circuits
 * (author `setAttribute('lat', …)` does not move the map — matches
 * MapML.js).
 */

const FIXTURE = '/demo/';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function waitForReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

/**
 * Programmatically move the map to (lon, lat, zoom) via
 * `map.jumpTo`, and resolve once MapLibre has fired the `moveend`
 * event (and therefore our reflection handler has run). Returns
 * synchronously to Playwright once the promise inside the page
 * resolves.
 */
async function jumpAndAwaitMoveend(
  page: Page,
  lon: number,
  lat: number,
  zoom: number
): Promise<void> {
  await page.evaluate(
    async ({ lon, lat, zoom }) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            once(e: string, cb: () => void): void;
            jumpTo(o: { center: [number, number]; zoom: number }): void;
          };
          toNativeZoom(z: number): number;
        };
      };
      // `zoom` is a MapML zoom; MapLibre's own zoom scale is the renderer's.
      await new Promise<void>((resolve) => {
        v.renderer.map.once('moveend', () => resolve());
        v.renderer.map.jumpTo({ center: [lon, lat], zoom: v.renderer.toNativeZoom(zoom) });
      });
    },
    { lon, lat, zoom }
  );
}

test.describe('lat / lon / zoom attribute reflection', () => {
  test.beforeEach(async ({ page }) => {
    // Stub OSM tile server so the fixture loads without hitting the network.
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
  });

  test('initial attributes are preserved on load (no premature reflection)', async ({ page }) => {
    // Fixture markup: <mapml-viewer projection="OSMTILE" lat="54" lon="-91" zoom="2" controls>
    // MapML.js's `_createMap` runs `_addToHistory()` but NOT
    // `_updateMapCenter()` at init, so the author's authored values
    // remain in the attributes until the first real moveend. We
    // match that behaviour.
    const attrs = await page.locator('mapml-viewer').evaluate((el) => ({
      lat: el.getAttribute('lat'),
      lon: el.getAttribute('lon'),
      zoom: el.getAttribute('zoom')
    }));
    expect(attrs).toEqual({ lat: '54', lon: '-91', zoom: '2' });
  });

  test('moveend reflects the new centre and zoom back to attributes', async ({ page }) => {
    await jumpAndAwaitMoveend(page, 12.34, 45.67, 5);

    const attrs = await page.locator('mapml-viewer').evaluate((el) => ({
      lat: el.getAttribute('lat'),
      lon: el.getAttribute('lon'),
      zoom: el.getAttribute('zoom')
    }));
    // MapML.js reflects the raw MapLibre centre (full-precision
    // stringified). Verify the numeric round-trip rather than string
    // equality, since MapLibre may normalise the value.
    expect(Number(attrs.lat)).toBeCloseTo(45.67, 6);
    expect(Number(attrs.lon)).toBeCloseTo(12.34, 6);
    // Zoom is set through the property setter, which `parseInt`-clamps
    // to an integer (matches MapML.js's `set zoom(val)` semantics).
    expect(attrs.zoom).toBe('5');
  });

  test('a fractional zoom lands on the nearest whole level (Leaflet zoomSnap: 1)', async ({
    page
  }) => {
    // MapML.js's Leaflet map snaps every zoom to a whole level
    // (`_limitZoom` rounds), so a jump to 4.7 shows — and reflects — 5.
    await jumpAndAwaitMoveend(page, 0, 0, 4.7);
    const zoomAttr = await page.locator('mapml-viewer').evaluate((el) => el.getAttribute('zoom'));
    expect(zoomAttr).toBe('5');
  });

  test('the zoom setter truncates a fractional value to its integer part', async ({ page }) => {
    // MapML.js's `set zoom(val)` runs `parseInt(val, 10)` before writing
    // the attribute, so 4.7 → "4".
    const zoomAttr = await page.locator('mapml-viewer').evaluate((el) => {
      (el as HTMLElement & { zoom: number }).zoom = 4.7;
      return el.getAttribute('zoom');
    });
    expect(zoomAttr).toBe('4');
  });

  test('viewer.lat / viewer.lon / viewer.zoom getters return numeric attribute values', async ({
    page
  }) => {
    await jumpAndAwaitMoveend(page, -75, 45, 6);
    const props = await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as HTMLElement & { lat: number; lon: number; zoom: number };
      return { lat: v.lat, lon: v.lon, zoom: v.zoom };
    });
    expect(typeof props.lat).toBe('number');
    expect(typeof props.lon).toBe('number');
    expect(typeof props.zoom).toBe('number');
    expect(props.lat).toBeCloseTo(45, 6);
    expect(props.lon).toBeCloseTo(-75, 6);
    expect(props.zoom).toBe(6);
  });

  test('setting viewer.lat / viewer.lon / viewer.zoom writes attributes without moving the map', async ({
    page
  }) => {
    // MapML.js's setters mirror to attributes only — they do NOT
    // move the map. Author drives the map via `viewer.zoomTo(...)`.
    // The `attributeChangedCallback` swallows `lat` / `lon` / `zoom`
    // changes so there's no side-effect from the reflection either.
    const beforeCenter = await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as unknown as {
        renderer: { map: { getCenter(): { lat: number; lng: number }; getZoom(): number } };
      };
      const c = v.renderer.map.getCenter();
      return { lat: c.lat, lon: c.lng, zoom: v.renderer.map.getZoom() };
    });

    await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as HTMLElement & { lat: number; lon: number; zoom: number };
      v.lat = 33;
      v.lon = 44;
      v.zoom = 7;
    });

    const attrs = await page.locator('mapml-viewer').evaluate((el) => ({
      lat: el.getAttribute('lat'),
      lon: el.getAttribute('lon'),
      zoom: el.getAttribute('zoom')
    }));
    expect(attrs).toEqual({ lat: '33', lon: '44', zoom: '7' });

    // Map centre unchanged (setters do not drive the renderer).
    const afterCenter = await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as unknown as {
        renderer: { map: { getCenter(): { lat: number; lng: number }; getZoom(): number } };
      };
      const c = v.renderer.map.getCenter();
      return { lat: c.lat, lon: c.lng, zoom: v.renderer.map.getZoom() };
    });
    expect(afterCenter.lat).toBeCloseTo(beforeCenter.lat, 6);
    expect(afterCenter.lon).toBeCloseTo(beforeCenter.lon, 6);
    expect(afterCenter.zoom).toBeCloseTo(beforeCenter.zoom, 6);
  });

  test('viewer.zoom setter drops out-of-range values (MapML.js parity)', async ({ page }) => {
    // `set zoom(val)` in MapML.js: `if (!isNaN(parsed) && parsed >= 0 && parsed <= 25)`.
    // Values outside [0, 25] are silently dropped — the existing
    // attribute is left untouched.
    await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as HTMLElement & { zoom: number };
      v.zoom = 7;
    });
    const before = await page
      .locator('mapml-viewer')
      .evaluate((el) => el.getAttribute('zoom'));
    expect(before).toBe('7');

    await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as HTMLElement & { zoom: number | string };
      v.zoom = -1;
      v.zoom = 26;
      v.zoom = 'not-a-number';
    });
    const after = await page.locator('mapml-viewer').evaluate((el) => el.getAttribute('zoom'));
    expect(after).toBe('7');
  });

  test('setAttribute("lat"/"lon"/"zoom") does not trigger recursive reflection', async ({
    page
  }) => {
    // Regression: the `attributeChangedCallback` short-circuit for
    // these attributes means author-driven `setAttribute` writes are
    // silent no-ops (they don't move the map, and they don't feed back
    // through the callback). We assert the observable symptoms: no
    // console errors from the mutation, and the attribute holds
    // exactly what the author wrote.
    //
    // To keep this test deterministic under full-suite load: settle
    // the map at a known view first (so any in-flight moveend has
    // fired before we start), then do the author writes and read
    // immediately without yielding to the event loop.
    await jumpAndAwaitMoveend(page, 0, 0, 5);

    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    const attrs = await page.locator('mapml-viewer').evaluate((el) => {
      el.setAttribute('lat', '10');
      el.setAttribute('lon', '20');
      el.setAttribute('zoom', '3');
      return {
        lat: el.getAttribute('lat'),
        lon: el.getAttribute('lon'),
        zoom: el.getAttribute('zoom')
      };
    });
    expect(attrs).toEqual({ lat: '10', lon: '20', zoom: '3' });
    expect(errors).toEqual([]);
  });
});
