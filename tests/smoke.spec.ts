import { expect, test } from './hermetic-test';

/**
 * What stays of MapML-MapLibre's smoke tests: a MapLibre `moveend` that
 * doesn't change the view adds no history (MapLibre fires one for a no-op
 * jump; MapML.js's `_addToHistory` has no such check), and the viewer-level
 * `<map-meta>`s, which MapML.js doesn't read (mapml-test docs/FINISHING.md,
 * 1d). The rest moved to mapml-test (port tests batch 10, and earlier).
 */

test.describe('history + reload', () => {
  test('moveend that does not change the view is not recorded as a new history entry', async ({ page }) => {
    // Regression target: MapLibre fires `moveend` even when a programmatic
    // jump is a no-op (e.g. clamped at min zoom). Without dedup, every
    // such no-op would enable the reload button spuriously.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const initialLength = await viewer.evaluate(
      (el) => (el as unknown as { historyLength: number }).historyLength
    );
    expect(initialLength).toBe(1);

    // Issue a jumpTo to the *current* center/zoom. moveend fires but no
    // movement happened.
    await viewer.evaluate(async (el) => {
      const v = el as unknown as {
        renderer: {
          map: {
            getCenter(): { lng: number; lat: number };
            getZoom(): number;
            jumpTo(opts: { center: [number, number]; zoom: number }): void;
            once(name: string, cb: () => void): void;
          };
        };
      };
      const c = v.renderer.map.getCenter();
      const z = v.renderer.map.getZoom();
      await new Promise<void>((resolve) => {
        v.renderer.map.once('moveend', () => resolve());
        v.renderer.map.jumpTo({ center: [c.lng, c.lat], zoom: z });
      });
    });

    const afterLength = await viewer.evaluate(
      (el) => (el as unknown as { historyLength: number }).historyLength
    );
    expect(afterLength).toBe(1);

    await expect(viewer.locator('.mapml-reload-button button')).toBeDisabled();
  });
});

test.describe('<map-meta>', () => {
  test('viewer-level <map-meta name="extent"> drives the initial view via fitBounds', async ({ page }) => {
    // Source: MapML.js test/e2e/core/mapElement.test.js
    //   "Initial map element extent" (GCRS variant — see TODO.md for the
    //   PCRS variant which needs proj4 + the CRS axis tables).
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Swap in a viewer that declares its initial view via <map-meta>
    // (and crucially, no lat/lon/zoom attributes).
    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.style.width = '500px';
      v.style.height = '400px';
      v.innerHTML =
        '<map-meta name="extent" content="' +
        'top-left-longitude=-100,top-left-latitude=50,' +
        'bottom-right-longitude=-50,bottom-right-latitude=20"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // The fitted view's centre should match the bbox centre (±a couple
    // of degrees; fitBounds picks the highest integer zoom that contains
    // the bbox, which can offset the centre slightly).
    const view = await viewer.evaluate(
      (el) =>
        new Promise<{ lng: number; lat: number; zoom: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getCenter(): { lng: number; lat: number };
                getZoom(): number;
              };
            };
          };
          void v.whenReady().then(() => {
            // Settle one animation frame after whenReady so any
            // fitBounds dispatched in #initialView has flushed.
            requestAnimationFrame(() => {
              const c = v.renderer.map.getCenter();
              resolve({ lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() });
            });
          });
        })
    );

    // The fitted view's longitude should be the bbox centre (-75); the
    // latitude lands somewhere inside the bbox but not on its arithmetic
    // mean — fitBounds centres in Mercator-projected space, which skews
    // northward for bboxes that don't straddle the equator.
    expect(view.lng).toBeCloseTo(-75, 0);
    expect(view.lat).toBeGreaterThan(20);
    expect(view.lat).toBeLessThan(50);
    // Zoom should be > 0 (a 50°×30° bbox in a 500×400 viewport fits at
    // roughly zoom 2–3; exact value is MapLibre's call).
    expect(view.zoom).toBeGreaterThan(1);
    expect(view.zoom).toBeLessThan(5);
  });

  test('explicit lat/lon/zoom attributes win over <map-meta name="extent">', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.setAttribute('lat', '0');
      v.setAttribute('lon', '0');
      v.setAttribute('zoom', '0');
      v.style.width = '500px';
      v.style.height = '400px';
      v.innerHTML =
        '<map-meta name="extent" content="' +
        'top-left-longitude=-100,top-left-latitude=50,' +
        'bottom-right-longitude=-50,bottom-right-latitude=20"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const view = await viewer.evaluate(
      (el) =>
        new Promise<{ lng: number; lat: number; zoom: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getCenter(): { lng: number; lat: number };
                getZoom(): number;
              };
            };
          };
          void v.whenReady().then(() => {
            requestAnimationFrame(() => {
              const c = v.renderer.map.getCenter();
              resolve({ lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() });
            });
          });
        })
    );

    // The explicit lat/lon attributes win; the meta extent must not
    // have been applied. MapLibre may clamp our requested zoom=0 up to
    // the minimum viewable zoom for the viewport (about 0.49 for 500×400),
    // so we only assert that we're still at “globe”-ish zoom.
    expect(view.lng).toBeCloseTo(0, 5);
    expect(view.lat).toBeCloseTo(0, 5);
    expect(view.zoom).toBeLessThan(1);
  });

  test('a PCRS-flavoured <map-meta name="extent"> is honoured (upstream-parity CS dispatch)', async ({ page }) => {
    // MapML.js's `Util.getBoundsFromMeta` dispatches on the axis in the
    // first `top-left-<axis>` key and accepts GCRS / PCRS / TCRS /
    // TILEMATRIX uniformly. This test asserts that PCRS-flavoured
    // content is fit-to-bounds rather than warned-and-ignored.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.style.width = '500px';
      v.style.height = '400px';
      // Roughly the OSMTILE projection extent in PCRS meters (±HALF_C).
      // Author supplies top-left = NW (min-x, max-y) and
      // bottom-right = SE (max-x, min-y); the parser normalises.
      v.innerHTML =
        '<map-meta name="extent" content="' +
        'top-left-easting=-7786477,top-left-northing=7928344,' +
        'bottom-right-easting=7148753,bottom-right-northing=-927808"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // The viewer should have moved off the world-centred default view
    // to fit the declared PCRS extent (roughly North-America-wide).
    const view = await viewer.evaluate(
      (el) =>
        new Promise<{ lng: number; lat: number; zoom: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getCenter(): { lng: number; lat: number };
                getZoom(): number;
              };
            };
          };
          void v.whenReady().then(() => {
            requestAnimationFrame(() => {
              const c = v.renderer.map.getCenter();
              resolve({ lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() });
            });
          });
        })
    );
    // Fit-bounds of a wide PCRS extent at 500×400 px should still land
    // at some positive zoom and non-zero centre. If the PCRS branch
    // were still ignored, the viewer would sit at the [0,0,0] default.
    expect(view.zoom).toBeGreaterThan(0);
    expect(Math.abs(view.lat) + Math.abs(view.lng)).toBeGreaterThan(0);
  });

  test('viewer-level <map-meta name="zoom"> sets the renderer\'s min/max zoom bounds', async ({ page }) => {
    // The parser supports `min=N,max=M`; the viewer must forward that
    // to MapLibre as `minZoom`/`maxZoom` at construction time so that
    // out-of-range zoom requests are clamped to the author-declared
    // range. Cross-check: an explicit `zoom="0"` attribute below the
    // declared `min=3` should be lifted to 3 by MapLibre's clamping.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.setAttribute('lat', '0');
      v.setAttribute('lon', '0');
      v.setAttribute('zoom', '0');
      v.style.width = '500px';
      v.style.height = '400px';
      v.innerHTML = '<map-meta name="zoom" content="min=3,max=6"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const bounds = await viewer.evaluate(
      (el) =>
        new Promise<{ min: number; max: number; current: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getMinZoom(): number;
                getMaxZoom(): number;
              };
              getZoom(): number;
              toMapmlZoom(z: number): number;
            };
          };
          // As MapML zooms: MapLibre's own scale is one less for OSMTILE.
          const r = v.renderer;
          void v.whenReady().then(() =>
            requestAnimationFrame(() => {
              resolve({
                min: r.toMapmlZoom(r.map.getMinZoom()),
                max: r.toMapmlZoom(r.map.getMaxZoom()),
                current: r.getZoom()
              });
            })
          );
        })
    );

    expect(bounds.min).toBe(3);
    expect(bounds.max).toBe(6);
    // zoom="0" is below min=3; MapLibre clamps to 3.
    expect(bounds.current).toBe(3);
  });
});
