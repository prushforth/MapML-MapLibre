import { expect, test, type Page, type Route } from './hermetic-test';

/**
 * MapML.js's arrow-key pan bindings on the map canvas. The crosshair
 * (keyboard-query centre reticle) tests that were here, its visibility and
 * the Space/Enter query at it, moved to mapml-test
 * test/e2e/core/reticle.test.js (the port of MapML.js's), which also covers
 * them on MapML.js and MapML-OpenLayers.
 */

const FIXTURE = '/demo/wms-query.html';

const EMPTY_FC = JSON.stringify({
  type: 'FeatureCollection',
  features: []
});

/**
 * Route both fixture backends to empty FeatureCollection responses, so
 * the pan tests make no network requests and open no popup.
 */
async function stubEmpty(page: Page): Promise<void> {
  const empty = (route: Route): Promise<void> =>
    route.fulfill({
      status: 200,
      contentType: 'application/geo+json',
      body: EMPTY_FC
    });
  await page.route('**/q-mapij.example.test/**', empty);
  await page.route('**/q-gcrs.example.test/**', empty);
}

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

async function focusCanvas(page: Page): Promise<void> {
  // MapLibre's canvas has `tabindex="0"`. Focus it directly rather
  // than through Tab so the test is deterministic across host-page
  // tab-order variation.
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const canvas = v.shadowRoot!.querySelector<HTMLElement>('.maplibregl-canvas');
    canvas?.focus();
  });
}

/**
 * Arrow-key pan bindings. MapLibre's default keyboard handler is
 * disabled at renderer init so we can install the MapML.js parity
 * bindings on the viewer's canvas `keydown`:
 *
 *   - Arrow: pan by 80 CSS px (Leaflet default `keyboardPanDelta`).
 *   - Shift + Arrow: pan by 3\u00d7 the base step (bigger jump).
 *   - Ctrl  + Arrow: pan by 1/5 the base step (finer nudge).
 *   - `=`/`+`: zoom in; `-`/`_`: zoom out. Shift multiplies the
 *     zoom delta by 3.
 *
 * MapLibre's stock Shift+Arrow (change bearing / pitch) is
 * intentionally shadowed \u2014 authors who want tilt/rotate use the
 * NavigationControl compass or the API instead.
 */
test.describe('keyboard pan bindings (MapML.js parity)', () => {
  async function centreAfterKeydown(
    page: Page,
    press: () => Promise<void>
  ): Promise<{ before: { lng: number; lat: number }; after: { lng: number; lat: number } }> {
    const before = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    // Register a `moveend` listener BEFORE pressing the key so we
    // can't miss the event even when `panBy` completes synchronously
    // (duration: 0). Using `map.once('idle', \u2026)` after the fact was
    // flaky in the full suite \u2014 the idle event can fire before the
    // listener is attached when several tests share the page.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { once(e: string, cb: () => void): void } };
      };
      (window as unknown as { __panPromise: Promise<void> }).__panPromise =
        new Promise<void>((resolve) => {
          v.renderer.map.once('moveend', () => resolve());
        });
    });
    await press();
    await page.evaluate(() =>
      (window as unknown as { __panPromise: Promise<void> }).__panPromise
    );
    const after = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    return { before, after };
  }

  test('plain ArrowRight pans by the base step', async ({ page }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const { before, after } = await centreAfterKeydown(page, () =>
      page.keyboard.press('ArrowRight')
    );
    expect(after.lng).toBeGreaterThan(before.lng);
    // Lat should not change for a horizontal pan (within floating-
    // point tolerance).
    expect(Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
  });

  test('Shift+ArrowRight pans by a *larger* step than plain ArrowRight (MapML.js parity: 3\u00d7)', async ({
    page
  }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const plain = await centreAfterKeydown(page, () =>
      page.keyboard.press('ArrowRight')
    );
    // Reset to the same starting view so the two pans are comparable.
    await page.evaluate((start) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { setCenter(c: [number, number]): void } };
      };
      v.renderer.map.setCenter([start.lng, start.lat]);
    }, plain.before);
    const shift = await centreAfterKeydown(page, () =>
      page.keyboard.press('Shift+ArrowRight')
    );

    const plainDelta = plain.after.lng - plain.before.lng;
    const shiftDelta = shift.after.lng - shift.before.lng;
    expect(shiftDelta).toBeGreaterThan(plainDelta);
    // Ratio should be very close to 3 (Leaflet's Shift multiplier),
    // allowing for a small Mercator-projection non-linearity across
    // 240 vs. 80 CSS pixels.
    expect(shiftDelta / plainDelta).toBeGreaterThan(2.5);
    expect(shiftDelta / plainDelta).toBeLessThan(3.5);
  });

  test('Ctrl+ArrowRight pans by a *smaller* step than plain ArrowRight (MapML.js parity: 1/5)', async ({
    page
  }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const plain = await centreAfterKeydown(page, () =>
      page.keyboard.press('ArrowRight')
    );
    await page.evaluate((start) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { setCenter(c: [number, number]): void } };
      };
      v.renderer.map.setCenter([start.lng, start.lat]);
    }, plain.before);
    const ctrl = await centreAfterKeydown(page, () =>
      page.keyboard.press('Control+ArrowRight')
    );

    const plainDelta = plain.after.lng - plain.before.lng;
    const ctrlDelta = ctrl.after.lng - ctrl.before.lng;
    expect(ctrlDelta).toBeGreaterThan(0);
    expect(ctrlDelta).toBeLessThan(plainDelta);
    // Ratio should be very close to 1/5 (0.2).
    expect(plainDelta / ctrlDelta).toBeGreaterThan(4);
    expect(plainDelta / ctrlDelta).toBeLessThan(6);
  });

  test('Shift+ArrowUp does NOT tilt the map (MapLibre default is shadowed)', async ({
    page
  }) => {
    // MapLibre's stock keyboard handler binds Shift+Arrow to
    // pitch/bearing changes. Our replacement pans instead. Assert
    // pitch stays 0 after Shift+ArrowUp.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const initialPitch = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getPitch(): number; once(e: string, cb: () => void): void } };
      };
      (window as unknown as { __pitchPromise: Promise<void> }).__pitchPromise =
        new Promise<void>((resolve) => {
          v.renderer.map.once('idle', () => resolve());
        });
      return v.renderer.map.getPitch();
    });

    await page.keyboard.press('Shift+ArrowUp');
    // Give MapLibre a full render frame — if our handler panned
    // instead of pitching, moveend fires and idle follows. If (bug)
    // MapLibre's stock handler applied a pitch change, idle also
    // follows. Either way idle settles the assertion.
    await page.evaluate(() =>
      Promise.race([
        (window as unknown as { __pitchPromise: Promise<void> }).__pitchPromise,
        new Promise<void>((r) => setTimeout(r, 300))
      ])
    );

    const finalPitch = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getPitch(): number } };
      };
      return v.renderer.map.getPitch();
    });
    expect(finalPitch).toBe(initialPitch);
  });

  test('`=`/`+` zooms in; `-`/`_` zooms out; Shift+`=` zooms in by 3', async ({
    page
  }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const readZoom = async (): Promise<number> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getZoom(): number } };
        };
        return v.renderer.map.getZoom();
      });
    const armZoomEnd = async (): Promise<void> => {
      await page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { once(e: string, cb: () => void): void } };
        };
        (window as unknown as { __zoomPromise: Promise<void> }).__zoomPromise =
          new Promise<void>((resolve) => {
            v.renderer.map.once('zoomend', () => resolve());
          });
      });
    };
    const awaitZoomEnd = async (): Promise<void> => {
      await page.evaluate(() =>
        (window as unknown as { __zoomPromise: Promise<void> }).__zoomPromise
      );
    };

    const z0 = await readZoom();
    await armZoomEnd();
    await page.keyboard.press('=');
    await awaitZoomEnd();
    const z1 = await readZoom();
    expect(Math.round(z1 - z0)).toBe(1);

    await armZoomEnd();
    await page.keyboard.press('-');
    await awaitZoomEnd();
    const z2 = await readZoom();
    expect(Math.round(z2 - z1)).toBe(-1);

    await armZoomEnd();
    await page.keyboard.press('Shift+=');
    await awaitZoomEnd();
    const z3 = await readZoom();
    expect(Math.round(z3 - z2)).toBe(3);
  });
});
