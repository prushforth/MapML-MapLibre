import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Port of MapML.js's
 * [test/e2e/core/announceMovement.test.js](../../MapML.js/test/e2e/core/announceMovement.test.js).
 *
 * `M.options.announceMovement` opts every `<mapml-viewer>` in the page
 * into a live-region `<output>` inside its shadow root that spells out
 * zoom / pan / bounds events for screen-reader users. Out-of-bounds
 * moves also bounce the map back to the previous history entry.
 *
 * Divergences from upstream:
 *   - Upstream tests target both `<mapml-viewer>` and `<web-map>`;
 *     we ship only `<mapml-viewer>` (the `<web-map>` half is SKIP).
 *   - Upstream fixture is CBMTILE (out of v1 scope). We retarget to
 *     an OSMTILE fixture at
 *     [demo/announce-movement.html](../demo/announce-movement.html)
 *     with a narrow UK-shaped `<map-meta name="extent">` so panning
 *     west quickly leaves the layer bounds.
 *   - Upstream uses `page.getByTestId('testviewer').querySelector('output')`
 *     which returns the first `<output>` in the shadow. Our
 *     `MapmlScaleControl` also injects an `<output>` (with a
 *     different class), so the AnnounceMovement output is
 *     `insertBefore`'d as the first child of the shadow root — same
 *     selector still works.
 *
 * The output element is styled visually-hidden (`.mapml-screen-reader-output`
 * in [src/controls/layerControl.css.ts](../src/controls/layerControl.css.ts)),
 * but its `textContent` is what screen readers announce and what the
 * tests read.
 */

const FIXTURE = '/demo/announce-movement.html';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

/** Read the AnnounceMovement `<output>`'s current text. */
async function announcement(page: Page): Promise<string> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const out = v.shadowRoot!.querySelector('output');
    return out?.textContent ?? '';
  });
}

/** Wait until the announcement matches `expected` (via strict equality). */
async function waitForAnnouncement(page: Page, expected: string): Promise<void> {
  await page.waitForFunction(
    (want) => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const out = v.shadowRoot!.querySelector('output');
      return (out?.textContent ?? '') === want;
    },
    expected,
    { timeout: 3000 }
  );
}

async function focusCanvas(page: Page): Promise<void> {
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const canvas = v.shadowRoot!.querySelector<HTMLElement>('.maplibregl-canvas');
    canvas?.focus();
  });
}

/** Wait for the map to finish its initial moveend so history has a baseline entry. */
async function waitForInitialMove(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      historyLength: number;
    };
    return v.historyLength >= 1;
  });
}

test.describe('announceMovement (M.options.announceMovement)', () => {
  test.beforeEach(async ({ page }) => {
    // Stub OSM tile server so the fixture's raster tiles resolve
    // without hitting the real network.
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.locator('mapml-viewer').evaluate(async (host) => {
      const v = host as HTMLElement & { renderer?: { whenReady(): Promise<void> } };
      if (v.renderer) await v.renderer.whenReady();
    });
    await waitForInitialMove(page);
  });

  test('opt-in mounts a `<output class="mapml-screen-reader-output">` in the viewer shadow root', async ({
    page
  }) => {
    // The output is the first shadow-DOM `<output>`, matching MapML.js's
    // selector shape. Has role=status + aria-live=polite + aria-atomic=true
    // (mirrored from MapML.js's `.mapml-screen-reader-output` in mapml.css).
    const shape = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const out = v.shadowRoot!.querySelector('output');
      return {
        exists: out !== null,
        className: out?.className ?? null,
        role: out?.getAttribute('role') ?? null,
        ariaLive: out?.getAttribute('aria-live') ?? null,
        ariaAtomic: out?.getAttribute('aria-atomic') ?? null
      };
    });
    expect(shape.exists).toBe(true);
    expect(shape.className).toBe('mapml-screen-reader-output');
    expect(shape.role).toBe('status');
    expect(shape.ariaLive).toBe('polite');
    expect(shape.ariaAtomic).toBe('true');
  });

  test('regular pan while in bounds announces "zoom level N"', async ({ page }) => {
    await focusCanvas(page);
    // Fixture starts at zoom 1. A single ArrowUp pans up by 80 CSS px,
    // still well inside the UK layer bounds — no bounce, plain
    // "zoom level 1" announcement (matches MapML.js's `amZoom` branch).
    await page.keyboard.press('ArrowUp');
    await waitForAnnouncement(page, 'zoom level 1');
  });

  test('zoom in from initial with `=` announces "zoom level N+1"', async ({ page }) => {
    await focusCanvas(page);
    await page.keyboard.press('=');
    await waitForAnnouncement(page, 'zoom level 2');
  });

  test('reaching min zoom announces "At minimum zoom level, zoom out disabled zoom level 0"', async ({
    page
  }) => {
    await focusCanvas(page);
    // Fixture starts at zoom 1; one Minus press lands us at zoom 0
    // (the layer's declared min via `<map-meta name="zoom">`), so the
    // prefixed boundary announcement fires (`amMinZoom` + `amZoom`).
    await page.keyboard.press('-');
    await waitForAnnouncement(
      page,
      'At minimum zoom level, zoom out disabled zoom level 0'
    );
  });

  test('further zoom-out at min zoom either re-announces cleanly or holds the boundary text', async ({
    page
  }) => {
    await focusCanvas(page);
    await page.keyboard.press('-');
    await waitForAnnouncement(
      page,
      'At minimum zoom level, zoom out disabled zoom level 0'
    );
    // Second Minus: MapLibre may or may not fire `moveend` for a
    // fully-clamped zoom no-op. Both outcomes are acceptable and
    // both preserve the parity intent (screen reader is not
    // silent, and the boundary message does not incorrectly
    // re-fire with a stale prev-zoom):
    //   - moveend fires \u2192 `isDuplicate` branch \u2192 plain "zoom level 0"
    //     (matches MapML.js's `mapZoom !== prevZoom` gate).
    //   - moveend suppressed \u2192 output holds the previous
    //     boundary text (still correct for the current state).
    await page.keyboard.press('-');
    // Small settle to allow any moveend to propagate.
    await page.waitForTimeout(200);
    const text = await announcement(page);
    expect(text === 'zoom level 0' ||
      text === 'At minimum zoom level, zoom out disabled zoom level 0'
    ).toBe(true);
  });

  test('panning past west bounds bounces the map back and announces "Reached west bound, panning west disabled"', async ({
    page
  }) => {
    await focusCanvas(page);
    // Shift-multiplied pan (3x the base 80 CSS px step at zoom 1
    // \u2248 84\u00b0 per press across the world). Just one press moves us far
    // west enough that the viewport east edge sits west of the UK
    // layer's west edge \u2192 out-of-bounds \u2192 bounce back + amWestBound.
    let attempts = 0;
    while (attempts < 8) {
      await page.keyboard.press('Shift+ArrowLeft');
      const t = await announcement(page);
      if (t === 'Reached west bound, panning west disabled') break;
      attempts++;
    }
    expect(await announcement(page)).toBe(
      'Reached west bound, panning west disabled'
    );

    // Map bounced back: center longitude did NOT drift arbitrarily
    // far west. `back()` restored the previous history entry, so
    // the current center is either the initial center or one that
    // was still in-bounds mid-sequence.
    const afterCenter = await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    // Bounced back into the vicinity of the UK layer bounds
    // ([-11, 3] \u00d7 [49, 61]) rather than left at the out-of-bounds
    // far-west position.
    expect(afterCenter.lng).toBeGreaterThan(-90);
    expect(afterCenter.lat).toBeGreaterThan(30);
  });

  test('zooming into an out-of-bounds state bounces back and announces "Zoomed out of bounds, returning to"', async ({
    page
  }) => {
    // Programmatically jump to a state whose zoom AND center differ
    // from the current in-bounds entry, and where the resulting view
    // sits entirely outside the layer bounds. The zoom-vs-pan
    // dispatch inside `#announceMovement` prioritises zoom change
    // (matches MapML.js's ordering), so the amZoomedOut branch
    // fires.
    await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as unknown as {
        renderer: {
          map: {
            jumpTo(opts: { center: [number, number]; zoom: number }): void;
          };
        };
      };
      // Zoom 5 centered at ~ -80\u00b0 lon puts the viewport far west of
      // the layer's [-11, 3] extent; both zoom and center differ
      // from the initial (zoom 1, lon -2) history entry.
      v.renderer.map.jumpTo({ center: [-80, 55], zoom: 5 });
    });
    await waitForAnnouncement(page, 'Zoomed out of bounds, returning to');

    // Bounce restored the initial (in-bounds) state.
    const afterCenter = await page.locator('mapml-viewer').evaluate((el) => {
      const v = el as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number }; getZoom(): number } };
      };
      return {
        lng: v.renderer.map.getCenter().lng,
        lat: v.renderer.map.getCenter().lat,
        zoom: v.renderer.map.getZoom()
      };
    });
    expect(afterCenter.lng).toBeGreaterThan(-90);
    expect(afterCenter.zoom).toBe(1);
  });
});
