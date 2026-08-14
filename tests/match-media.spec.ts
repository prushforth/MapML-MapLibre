import { expect, test, chromium, type Page } from '@playwright/test';

/**
 * End-to-end tests for `viewer.matchMedia(query)`.
 *
 * Ports MapML.js's `test/e2e/api/matchMedia/` suite (specifically:
 * `prefers-color-scheme.test.js`, `prefers-lang.test.js`,
 * `map-zoom.test.js`, `map-bounding-box.test.js`, and the mapml-viewer
 * subset of `combined-matchMedia.test.js`). The `map-projection`
 * suites are deferred: MapML-MapLibre dispatches
 * `map-projectionchange` on `projection` attribute mutations (so the
 * matcher wire-up is exercised via `map-projectionchange` change
 * events in the unit tests) but does not re-render on a live
 * projection swap, so the DOM-level "layer visible / not visible"
 * assertions upstream ships aren't meaningful yet — see
 * [TODO.md](../TODO.md) for the tracking issue.
 *
 * All specs drive the API directly through
 * `viewer.matchMedia(query).matches` in `page.evaluate`, rather than
 * exercising the `media=` attribute — that attribute is Track C in
 * MapML-MapLibre and is being added on top of this API in a
 * follow-up.
 *
 * Fixture: [demo/match-media.html](../demo/match-media.html).
 */

const FIXTURE = '/demo/match-media.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // `matchMedia` depends on `viewer.extent` for the bbox features;
  // wait for MapLibre's initial move so the extent is populated.
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement & {
      whenReady?: () => Promise<void>;
    };
    return v.whenReady?.();
  });
}

test.describe('viewer.matchMedia — prefers-color-scheme', () => {
  test('matches "light" when the emulated color scheme is light', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await gotoFixture(page);
    const result = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
      };
      return {
        light: v.matchMedia('(prefers-color-scheme: light)').matches,
        dark: v.matchMedia('(prefers-color-scheme: dark)').matches
      };
    });
    expect(result).toEqual({ light: true, dark: false });
  });

  test('matches "dark" when the emulated color scheme is dark', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await gotoFixture(page);
    const result = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
      };
      return {
        light: v.matchMedia('(prefers-color-scheme: light)').matches,
        dark: v.matchMedia('(prefers-color-scheme: dark)').matches
      };
    });
    expect(result).toEqual({ light: false, dark: true });
  });

  test('fires change when the emulated color scheme flips', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await gotoFixture(page);
    // Register the listener and stash the change count on the viewer
    // so we can read it back after the flip.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
      };
      const mql = v.matchMedia('(prefers-color-scheme: dark)');
      const state = { count: 0, matches: mql.matches };
      mql.addEventListener('change', () => {
        state.count += 1;
        state.matches = mql.matches;
      });
      (window as unknown as { __colorSchemeState: typeof state }).__colorSchemeState = state;
    });
    await page.emulateMedia({ colorScheme: 'dark' });
    // Give the listener a tick to run.
    await page.waitForFunction(
      () => (window as unknown as { __colorSchemeState?: { count: number } })
        .__colorSchemeState?.count === 1
    );
    const state = await page.evaluate(
      () =>
        (window as unknown as { __colorSchemeState: { count: number; matches: boolean } })
          .__colorSchemeState
    );
    expect(state).toEqual({ count: 1, matches: true });
  });
});

test.describe('viewer.matchMedia — prefers-lang', () => {
  test('matches (prefers-lang: en) when the browser locale is en-CA', async () => {
    const browser = await chromium.launch();
    const context = await browser.newContext({ locale: 'en-CA' });
    const page = await context.newPage();
    await gotoFixture(page);
    const result = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
      };
      return {
        en: v.matchMedia('(prefers-lang: en)').matches,
        fr: v.matchMedia('(prefers-lang: fr)').matches
      };
    });
    expect(result).toEqual({ en: true, fr: false });
    await context.close();
    await browser.close();
  });

  test('matches (prefers-lang: fr) when the browser locale is fr-CA', async () => {
    const browser = await chromium.launch();
    const context = await browser.newContext({ locale: 'fr-CA' });
    const page = await context.newPage();
    await gotoFixture(page);
    const result = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
      };
      return {
        en: v.matchMedia('(prefers-lang: en)').matches,
        fr: v.matchMedia('(prefers-lang: fr)').matches
      };
    });
    expect(result).toEqual({ en: false, fr: true });
    await context.close();
    await browser.close();
  });
});

test.describe('viewer.matchMedia — map-zoom', () => {
  test('exposes the current integer zoom via (map-zoom: N)', async ({ page }) => {
    await gotoFixture(page);
    // Fixture ships zoom=14, so `(map-zoom: 14)` must match.
    const result = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
      };
      return {
        at14: v.matchMedia('(map-zoom: 14)').matches,
        at13: v.matchMedia('(map-zoom: 13)').matches,
        lessThan15: v.matchMedia('(map-zoom < 15)').matches,
        greaterThan10: v.matchMedia('(map-zoom > 10)').matches
      };
    });
    expect(result).toEqual({
      at14: true,
      at13: false,
      lessThan15: true,
      greaterThan10: true
    });
  });

  test('re-evaluates on programmatic zoomTo and fires change', async ({ page }) => {
    await gotoFixture(page);
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
      };
      const mql = v.matchMedia('(map-zoom < 15)');
      const state = { count: 0, matches: mql.matches };
      mql.addEventListener('change', () => {
        state.count += 1;
        state.matches = mql.matches;
      });
      (window as unknown as { __zoomState: typeof state }).__zoomState = state;
    });
    // Push zoom past the query bracket.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 18);
    });
    await page.waitForFunction(
      () => (window as unknown as { __zoomState?: { matches: boolean } })
        .__zoomState?.matches === false
    );
    const state = await page.evaluate(
      () =>
        (window as unknown as { __zoomState: { count: number; matches: boolean } })
          .__zoomState
    );
    // Zoom moved past the boundary — verdict flipped once, so the
    // listener fired at least once (MapLibre may fire multiple
    // `moveend`s during a `jumpTo`; the listener re-runs only when
    // the boolean flips).
    expect(state.matches).toBe(false);
    expect(state.count).toBeGreaterThanOrEqual(1);
  });
});

test.describe('viewer.matchMedia — bounding-box features', () => {
  test('re-evaluates a bbox-overlap query as the viewer pans', async ({ page }) => {
    await gotoFixture(page);
    // Compute the fixture's initial extent bbox, then build a query
    // matching that bbox and register a listener.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
        extent: {
          topLeft: { pcrs: { horizontal: number; vertical: number } };
          bottomRight: { pcrs: { horizontal: number; vertical: number } };
        } | null;
      };
      const e = v.extent!;
      const tlE = Math.trunc(e.topLeft.pcrs.horizontal);
      const tlN = Math.trunc(e.topLeft.pcrs.vertical);
      const brE = Math.trunc(e.bottomRight.pcrs.horizontal);
      const brN = Math.trunc(e.bottomRight.pcrs.vertical);
      // Standard bbox-overlap:
      //   (xminm < xmaxq) and (xmaxm > xminq) and
      //   (yminm < ymaxq) and (ymaxm > yminq)
      // Substitute the initial view's own corners as the query bbox
      // so the initial matchMedia call returns true.
      const query =
        `(map-top-left-easting < ${brE}) and ` +
        `(map-bottom-right-easting > ${tlE}) and ` +
        `(map-bottom-right-northing < ${tlN}) and ` +
        `(map-top-left-northing > ${brN})`;
      const mql = v.matchMedia(query);
      const state = { initialMatches: mql.matches, matches: mql.matches };
      mql.addEventListener('change', () => {
        state.matches = mql.matches;
      });
      (window as unknown as { __bboxState: typeof state; __bboxQuery: string })
        .__bboxState = state;
      (window as unknown as { __bboxQuery: string }).__bboxQuery = query;
    });

    // Initially the bbox equals the view, so `matches` is true.
    const initial = await page.evaluate(
      () =>
        (window as unknown as { __bboxState: { initialMatches: boolean } })
          .__bboxState.initialMatches
    );
    expect(initial).toBe(true);

    // Pan far away so the view no longer overlaps the recorded bbox.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(0, 0, 13);
    });
    await page.waitForFunction(
      () => (window as unknown as { __bboxState?: { matches: boolean } })
        .__bboxState?.matches === false
    );

    // Pan back — should re-match.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 14);
    });
    await page.waitForFunction(
      () => (window as unknown as { __bboxState?: { matches: boolean } })
        .__bboxState?.matches === true
    );
  });
});

test.describe('viewer.matchMedia — compound queries', () => {
  test('composes projection + zoom + bbox in one query', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await gotoFixture(page);
    const initial = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        matchMedia(q: string): MediaQueryList;
        extent: {
          topLeft: { pcrs: { horizontal: number; vertical: number } };
          bottomRight: { pcrs: { horizontal: number; vertical: number } };
        } | null;
      };
      const e = v.extent!;
      const tlE = Math.trunc(e.topLeft.pcrs.horizontal);
      const tlN = Math.trunc(e.topLeft.pcrs.vertical);
      const brE = Math.trunc(e.bottomRight.pcrs.horizontal);
      const brN = Math.trunc(e.bottomRight.pcrs.vertical);
      const query =
        `(not (prefers-color-scheme: dark)) and ` +
        `(map-projection: osmtile) and (map-zoom < 15) and ` +
        `(map-top-left-easting < ${brE}) and ` +
        `(map-bottom-right-easting > ${tlE}) and ` +
        `(map-bottom-right-northing < ${tlN}) and ` +
        `(map-top-left-northing > ${brN})`;
      return v.matchMedia(query).matches;
    });
    expect(initial).toBe(true);
  });
});
