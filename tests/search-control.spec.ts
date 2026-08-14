import { expect, test, type Page } from '@playwright/test';

/**
 * `MapmlSearchControl` — Phase 2 (default GeoJSON handler).
 *
 * Structural port of MapML.js's `test/e2e/core/searchDefault.test.js`
 * (button state, panel open/close, Enter → search → navigate + render).
 * Later phases layer on:
 *
 *   - Phase 3 (typeahead) → `searchSuggestions.test.js` port.
 *   - Phase 4 (aria-disabled state observer) → `searchDisabled.test.js`
 *     port.
 *   - Phase 5 (custom `mapsearch` / `mapsuggestions` events) →
 *     `searchCustomHandler.test.js` port.
 *
 * Selectors run under the viewer's shadow root because the button
 * lives in the top-left MapLibre control well and the panel is
 * appended to `map.getContainer()` — both are shadow children.
 *
 * Fixture: [demo/search-control.html](../demo/search-control.html).
 *
 * The `map-link rel="search"` tref in the fixture points at Komoot's
 * Photon geocoder (`https://photon.komoot.io/api/?q={searchTerms}…`).
 * The tests intercept every request to that host with `page.route()`
 * and serve canned Photon-shaped GeoJSON so nothing hits the live
 * endpoint. The default handler already knows how to read Photon's
 * response — `properties.extent` (`[w, s, e, n]`) drives
 * `map.fitBounds`, and `properties.{name, city, county, state,
 * country}` are composed into the result label by
 * `#formatResultName`.
 */

const FIXTURE = '/demo/search-control.html';

/**
 * Canned Photon-flavoured GeoJSON payload — one feature for downtown
 * Ottawa. Photon puts the display-friendly locality name in
 * `properties.name`, adds locality context (`city` / `state` /
 * `country`), and stores the search-result bounding box in
 * `properties.extent` (`[west, south, east, north]`).
 */
const OTTAWA_PHOTON = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-75.6919, 45.4215] },
      properties: {
        name: 'Ottawa',
        city: 'Ottawa',
        state: 'Ontario',
        country: 'Canada',
        extent: [-75.77, 45.53, -75.5, 45.32]
      }
    }
  ]
};

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

async function mockSearchResponse(page: Page, body: unknown): Promise<void> {
  await page.route('**/photon.komoot.io/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body)
    })
  );
}

test.describe('MapmlSearchControl — Phase 2 (default handler)', () => {
  test('the button appears when controlslist="search" is set', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    await expect(viewer.locator('.mapml-search-button')).toHaveCount(1);
  });

  test('the button is absent when the token is not present', async ({ page }) => {
    await gotoFixture(page);
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      v.setAttribute('controlslist', '');
    });
    const viewer = page.locator('mapml-viewer');
    await expect(viewer.locator('.mapml-search-button')).toHaveCount(0);
  });

  test('button title + aria-label + input placeholder come from the locale', async ({ page }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    const btn = viewer.locator('.mapml-search-button');
    await expect(btn).toHaveAttribute('title', 'Search');
    await expect(btn).toHaveAttribute('aria-label', 'Search');
    // The panel is hidden until we open it; the input still exists.
    await btn.click();
    const panel = viewer.locator('.mapml-search-panel');
    await expect(panel).toHaveClass(/mapml-search-panel-open/);
    const input = viewer.locator('.mapml-search-input');
    // `Search…` uses U+2026 HORIZONTAL ELLIPSIS to match the locale bundle.
    await expect(input).toHaveAttribute('placeholder', 'Search\u2026');
    const closeBtn = viewer.locator('.mapml-search-close');
    await expect(closeBtn).toHaveAttribute('title', 'Close search');
  });

  test('clicking the button opens the panel; the close button and Escape both close it', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    const btn = viewer.locator('.mapml-search-button');
    const panel = viewer.locator('.mapml-search-panel');
    const input = viewer.locator('.mapml-search-input');
    const closeBtn = viewer.locator('.mapml-search-close');

    await btn.click();
    await expect(panel).toHaveClass(/mapml-search-panel-open/);
    await expect(input).toBeFocused();

    // Close button.
    await closeBtn.click();
    await expect(panel).not.toHaveClass(/mapml-search-panel-open/);

    // Reopen and close via Escape.
    await btn.click();
    await expect(panel).toHaveClass(/mapml-search-panel-open/);
    await input.press('Escape');
    await expect(panel).not.toHaveClass(/mapml-search-panel-open/);
  });

  test('Enter in the input performs a GeoJSON search, renders results, and drives navigation', async ({
    page
  }) => {
    await mockSearchResponse(page, OTTAWA_PHOTON);
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    await input.fill('Ottawa');
    await input.press('Enter');

    const results = viewer.locator('.mapml-search-result');
    await expect(results).toHaveCount(1);
    // Photon: `name` + `city`/`state`/`country` — but `#formatResultName`
    // dedupes `city` when it equals `name`, so the label is
    // "Ottawa, Ontario, Canada".
    await expect(results.first()).toHaveText('Ottawa, Ontario, Canada');

    // `properties.extent` (Photon's bbox slot) drove `fitBounds` — the
    // map centre should land inside the requested bounds.
    const center = await viewer.evaluate((el) => {
      const map = (
        el as unknown as {
          renderer: { map: { getCenter(): { lng: number; lat: number } } };
        }
      ).renderer.map;
      const c = map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    expect(center.lng).toBeGreaterThan(-75.77);
    expect(center.lng).toBeLessThan(-75.5);
    expect(center.lat).toBeGreaterThan(45.32);
    expect(center.lat).toBeLessThan(45.53);
  });

  test('point-only feature (no bbox) uses jumpTo with default zoom 14', async ({ page }) => {
    await mockSearchResponse(page, {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-73.5673, 45.5017] },
          properties: { name: 'Montréal', state: 'Quebec', country: 'Canada' }
        }
      ]
    });
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    await input.fill('Montréal');
    await input.press('Enter');

    await expect(viewer.locator('.mapml-search-result')).toHaveCount(1);
    const state = await viewer.evaluate((el) => {
      const map = (
        el as unknown as {
          renderer: {
            map: {
              getCenter(): { lng: number; lat: number };
              getZoom(): number;
            };
          };
        }
      ).renderer.map;
      const c = map.getCenter();
      return { lng: c.lng, lat: c.lat, zoom: map.getZoom() };
    });
    expect(state.lng).toBeCloseTo(-73.5673, 1);
    expect(state.lat).toBeCloseTo(45.5017, 1);
    expect(state.zoom).toBeCloseTo(14, 0);
  });

  test('clicking a search result re-issues a search with the result name', async ({ page }) => {
    let requestCount = 0;
    await page.route('**/photon.komoot.io/**', (route) => {
      requestCount += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(OTTAWA_PHOTON)
      });
    });
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    await input.fill('Ott');
    await input.press('Enter');
    await expect(viewer.locator('.mapml-search-result')).toHaveCount(1);
    expect(requestCount).toBe(1);

    await viewer.locator('.mapml-search-result').first().click();
    // The input value updates to the formatted name and a second search runs.
    await expect(input).toHaveValue('Ottawa, Ontario, Canada');
    await expect
      .poll(() => requestCount, { timeout: 2_000 })
      .toBe(2);
  });

  test('search no-ops when no checked layer advertises rel="search"', async ({ page }) => {
    let requestCount = 0;
    await page.route('**/photon.komoot.io/**', (route) => {
      requestCount += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(OTTAWA_PHOTON)
      });
    });
    await gotoFixture(page);
    // Remove the search link so the walk yields zero handles. The
    // Phase 4 observer picks up the mutation and flips the button
    // to `aria-disabled="true"`, so we can't just `click()` \u2014 assert
    // the disabled state instead (which is the whole contract we're
    // verifying: no search links \u21d2 no click surface \u21d2 no fetches).
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-layer > map-link[rel="search"]'
      );
      link?.remove();
    });
    const viewer = page.locator('mapml-viewer');
    const btn = viewer.locator('.mapml-search-button');
    await expect(btn).toHaveAttribute('aria-disabled', 'true');
    // Force the click through the disabled guard to prove the
    // internal `#doSearch` early-returns and doesn't fetch anyway.
    await btn.click({ force: true });
    await page.waitForTimeout(200);
    expect(requestCount).toBe(0);
    await expect(viewer.locator('.mapml-search-result')).toHaveCount(0);
  });
});

/**
 * Multi-feature Photon response used by the Phase 3 suggestions cases.
 * Three localities the user might get while typing `Paris`.
 */
const PARIS_SUGGESTIONS = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [2.3488, 48.8534] },
      properties: {
        name: 'Paris',
        state: 'Île-de-France',
        country: 'France',
        extent: [2.224122, 48.902156, 2.469922, 48.815576]
      }
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-95.5555, 33.6609] },
      properties: {
        name: 'Paris',
        city: 'Paris',
        state: 'Texas',
        country: 'United States'
      }
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-84.253, 38.209] },
      properties: {
        name: 'Paris',
        city: 'Paris',
        state: 'Kentucky',
        country: 'United States'
      }
    }
  ]
};

test.describe('MapmlSearchControl — Phase 3 (suggestions typeahead)', () => {
  test('typing 2+ characters fires a debounced suggestions fetch and renders results without navigating', async ({
    page
  }) => {
    let requestCount = 0;
    let lastUrl = '';
    await page.route('**/photon.komoot.io/**', (route) => {
      requestCount += 1;
      lastUrl = route.request().url();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(PARIS_SUGGESTIONS)
      });
    });
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    // Snapshot centre before typing so we can assert it didn't move.
    const before = await viewer.evaluate((el) => {
      const map = (
        el as unknown as {
          renderer: { map: { getCenter(): { lng: number; lat: number } } };
        }
      ).renderer.map;
      const c = map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });

    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    // `type` sends one keystroke at a time; each schedules and cancels
    // the 300 ms debounce so exactly one fetch fires after the final key.
    await input.type('paris', { delay: 30 });

    // Three suggestions render.
    await expect(viewer.locator('.mapml-search-result')).toHaveCount(3);
    // Debounce collapsed the five keystrokes into a single fetch.
    expect(requestCount).toBe(1);
    // The URL hit the suggestions link (`limit=5`), not the search link
    // (`limit=10`). The demo fixture puts the two on the same Photon
    // endpoint but with distinct query strings.
    expect(lastUrl).toContain('limit=5');
    expect(lastUrl).toContain('q=paris');

    // Suggestions never navigate — the map centre is unchanged.
    const after = await viewer.evaluate((el) => {
      const map = (
        el as unknown as {
          renderer: { map: { getCenter(): { lng: number; lat: number } } };
        }
      ).renderer.map;
      const c = map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    expect(after.lng).toBeCloseTo(before.lng, 6);
    expect(after.lat).toBeCloseTo(before.lat, 6);
  });

  test('single-character input is ignored and clears any prior results', async ({ page }) => {
    let requestCount = 0;
    await page.route('**/photon.komoot.io/**', (route) => {
      requestCount += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(PARIS_SUGGESTIONS)
      });
    });
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    // Prime the panel with a real query first.
    await input.type('paris', { delay: 30 });
    await expect(viewer.locator('.mapml-search-result')).toHaveCount(3);
    expect(requestCount).toBe(1);

    // Now shrink the query below 2 chars — no new fetch, results cleared.
    await input.fill('p');
    await page.waitForTimeout(400);
    await expect(viewer.locator('.mapml-search-result')).toHaveCount(0);
    expect(requestCount).toBe(1);
  });

  test('Enter cancels a pending suggestions fetch and runs a search instead', async ({ page }) => {
    // Delay the response so a suggestions fetch is still pending when
    // Enter fires. `route.fulfill` resolves synchronously by default;
    // wrap it in a promise timeout to hold the response open.
    let requestUrls: string[] = [];
    await page.route('**/photon.komoot.io/**', async (route) => {
      requestUrls.push(route.request().url());
      // Hold suggestions responses; let search responses through fast.
      const isSearch = route.request().url().includes('limit=10');
      if (!isSearch) await new Promise((r) => setTimeout(r, 1_500));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'FeatureCollection',
          features: [PARIS_SUGGESTIONS.features[0]]
        })
      });
    });
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    await input.type('paris', { delay: 30 });
    // Enter immediately after typing — the pending suggestion fetch
    // (or its debounce) should be cancelled and a search fetch fired.
    await input.press('Enter');

    // We eventually see exactly one search result rendered.
    await expect(viewer.locator('.mapml-search-result')).toHaveCount(1);
    // And a search request (`limit=10`) was made.
    expect(requestUrls.some((u) => u.includes('limit=10'))).toBe(true);
  });

  test('IME composition suppresses fetches until compositionend', async ({ page }) => {
    let requestCount = 0;
    await page.route('**/photon.komoot.io/**', (route) => {
      requestCount += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(PARIS_SUGGESTIONS)
      });
    });
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('.mapml-search-button').click();

    // Simulate an IME composition entirely in the browser: start, fill,
    // and *don't* end composition — the input handler should not fetch.
    const midComposition = await viewer.evaluate(() => {
      const input = (
        document.querySelector('mapml-viewer') as HTMLElement
      ).shadowRoot!.querySelector<HTMLInputElement>('.mapml-search-input')!;
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      input.value = 'パリ';
      input.dispatchEvent(new InputEvent('input', { data: 'パリ' }));
      return input.value;
    });
    expect(midComposition).toBe('パリ');
    // Allow the debounce window to elapse.
    await page.waitForTimeout(400);
    expect(requestCount).toBe(0);

    // Ending composition should fire exactly one debounced fetch.
    await viewer.evaluate(() => {
      const input = (
        document.querySelector('mapml-viewer') as HTMLElement
      ).shadowRoot!.querySelector<HTMLInputElement>('.mapml-search-input')!;
      input.dispatchEvent(new CompositionEvent('compositionend', { data: 'パリ' }));
    });
    await expect.poll(() => requestCount, { timeout: 2_000 }).toBe(1);
  });
});

test.describe('MapmlSearchControl — Phase 4 (aria-disabled observer)', () => {
  test('button starts enabled when a checked layer advertises rel="search"', async ({ page }) => {
    await gotoFixture(page);
    const btn = page.locator('mapml-viewer').locator('.mapml-search-button');
    await expect(btn).toHaveAttribute('aria-disabled', 'false');
  });

  test('unchecking the only search layer disables the button', async ({ page }) => {
    await gotoFixture(page);
    const btn = page.locator('mapml-viewer').locator('.mapml-search-button');
    await expect(btn).toHaveAttribute('aria-disabled', 'false');
    await page.evaluate(() => {
      const layer = document.querySelector('map-layer[checked]');
      layer?.removeAttribute('checked');
    });
    await expect(btn).toHaveAttribute('aria-disabled', 'true');
  });

  test('re-checking a search layer re-enables the button', async ({ page }) => {
    await gotoFixture(page);
    const btn = page.locator('mapml-viewer').locator('.mapml-search-button');
    await page.evaluate(() => {
      const layer = document.querySelector('map-layer[checked]');
      layer?.removeAttribute('checked');
    });
    await expect(btn).toHaveAttribute('aria-disabled', 'true');
    await page.evaluate(() => {
      const layer = document.querySelector('map-layer');
      layer?.setAttribute('checked', '');
    });
    await expect(btn).toHaveAttribute('aria-disabled', 'false');
  });

  test('removing all rel="search" links disables the button', async ({ page }) => {
    await gotoFixture(page);
    const btn = page.locator('mapml-viewer').locator('.mapml-search-button');
    await expect(btn).toHaveAttribute('aria-disabled', 'false');
    await page.evaluate(() => {
      document
        .querySelectorAll('map-layer > map-link[rel="search"]')
        .forEach((n) => n.remove());
    });
    await expect(btn).toHaveAttribute('aria-disabled', 'true');
  });

  test('adding a new checked layer with rel="search" enables the button', async ({ page }) => {
    await gotoFixture(page);
    // Uncheck the pre-existing layer so we start disabled.
    await page.evaluate(() => {
      document
        .querySelectorAll('map-layer[checked]')
        .forEach((l) => l.removeAttribute('checked'));
    });
    const btn = page.locator('mapml-viewer').locator('.mapml-search-button');
    await expect(btn).toHaveAttribute('aria-disabled', 'true');

    // Splice a brand-new inline layer with a search link into the viewer.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      const layer = document.createElement('map-layer');
      layer.setAttribute('label', 'Late Layer');
      layer.setAttribute('checked', '');
      const link = document.createElement('map-link');
      link.setAttribute('rel', 'search');
      link.setAttribute('tref', 'https://photon.komoot.io/api?q={searchTerms}');
      layer.appendChild(link);
      viewer.appendChild(layer);
    });
    await expect(btn).toHaveAttribute('aria-disabled', 'false');
  });

  test('open panel auto-closes when the observer flips the button to disabled', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    const btn = viewer.locator('.mapml-search-button');
    const panel = viewer.locator('.mapml-search-panel');

    await btn.click();
    await expect(panel).toHaveClass(/mapml-search-panel-open/);

    // Remove the search links while the panel is open — Phase 4
    // policy is to close the panel because there's nothing to
    // query anymore.
    await page.evaluate(() => {
      document
        .querySelectorAll('map-layer > map-link[rel="search"]')
        .forEach((n) => n.remove());
    });
    await expect(btn).toHaveAttribute('aria-disabled', 'true');
    await expect(panel).not.toHaveClass(/mapml-search-panel-open/);
  });
});

test.describe('MapmlSearchControl — Phase 5 (custom events)', () => {
  test('mapsuggestions event fires with { query, responses, setResults } and preventDefault skips the default renderer', async ({
    page
  }) => {
    await page.route('**/photon.komoot.io/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(PARIS_SUGGESTIONS)
      })
    );
    await gotoFixture(page);

    // Register a `mapsuggestions` handler that cancels the default
    // renderer and shovels its own items in via `setResults`.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      viewer.addEventListener('mapsuggestions', (rawE) => {
        const e = rawE as CustomEvent<{
          query: string;
          responses: unknown[];
          setResults: (items: unknown[]) => void;
        }>;
        (
          window as unknown as {
            __captured: { query: string; count: number };
          }
        ).__captured = { query: e.detail.query, count: e.detail.responses.length };
        e.preventDefault();
        e.detail.setResults([{ text: 'Custom suggestion A' }]);
      });
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('.mapml-search-button').click();
    await viewer.locator('.mapml-search-input').type('paris', { delay: 30 });

    const results = viewer.locator('.mapml-search-result');
    await expect(results).toHaveCount(1);
    await expect(results.first()).toHaveText('Custom suggestion A');

    const captured = await page.evaluate(
      () =>
        (window as unknown as { __captured: { query: string; count: number } })
          .__captured
    );
    expect(captured.query).toBe('paris');
    expect(captured.count).toBe(1);
  });

  test('mapsearch event fires on Enter; preventDefault + setResults renders author items', async ({
    page
  }) => {
    await page.route('**/photon.komoot.io/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(OTTAWA_PHOTON)
      })
    );
    await gotoFixture(page);

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      viewer.addEventListener('mapsearch', (rawE) => {
        const e = rawE as CustomEvent<{
          setResults: (items: unknown[]) => void;
        }>;
        e.preventDefault();
        e.detail.setResults([
          { text: 'Custom result', lat: 45, lng: -75 }
        ]);
      });
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    await input.fill('Ottawa');
    await input.press('Enter');

    const results = viewer.locator('.mapml-search-result');
    await expect(results).toHaveCount(1);
    await expect(results.first()).toHaveText('Custom result');

    // The default handler would have navigated to Ottawa's bbox (via
    // `properties.extent`). With preventDefault, the map stays put.
    // Now click the author's item to prove `#navigateToItem` works
    // for the lat/lng path.
    await results.first().click();
    const center = await viewer.evaluate((el) => {
      const map = (
        el as unknown as {
          renderer: {
            map: { getCenter(): { lng: number; lat: number }; getZoom(): number };
          };
        }
      ).renderer.map;
      const c = map.getCenter();
      return { lng: c.lng, lat: c.lat, zoom: map.getZoom() };
    });
    expect(center.lng).toBeCloseTo(-75, 0);
    expect(center.lat).toBeCloseTo(45, 0);
    expect(center.zoom).toBeCloseTo(14, 0);
  });

  test('event listeners without preventDefault fall through to the default renderer', async ({
    page
  }) => {
    await page.route('**/photon.komoot.io/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(OTTAWA_PHOTON)
      })
    );
    await gotoFixture(page);

    // Observer that just spies; no `preventDefault` \u2192 default renderer
    // still runs.
    await page.evaluate(() => {
      (window as unknown as { __fired: boolean }).__fired = false;
      const viewer = document.querySelector('mapml-viewer')!;
      viewer.addEventListener('mapsearch', () => {
        (window as unknown as { __fired: boolean }).__fired = true;
      });
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    await input.fill('Ottawa');
    await input.press('Enter');

    await expect(viewer.locator('.mapml-search-result')).toHaveCount(1);
    // Default renderer read Photon's `properties.name` + context.
    await expect(viewer.locator('.mapml-search-result').first()).toHaveText(
      'Ottawa, Ontario, Canada'
    );
    const fired = await page.evaluate(
      () => (window as unknown as { __fired: boolean }).__fired
    );
    expect(fired).toBe(true);
  });
});

test.describe('MapmlSearchControl — Phase 6 (multi-layer + i18n)', () => {
  test('two checked layers with rel="search" each contribute a response; results are merged', async ({
    page
  }) => {
    // Serve distinct payloads based on a `layer` query param the test
    // stamps into each link's tref.
    await page.route('**/mock/search**', (route) => {
      const url = new URL(route.request().url());
      const layer = url.searchParams.get('layer');
      const body =
        layer === 'A'
          ? {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  geometry: { type: 'Point', coordinates: [0, 0] },
                  properties: { name: 'Result A' }
                }
              ]
            }
          : {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  geometry: { type: 'Point', coordinates: [1, 1] },
                  properties: { name: 'Result B' }
                }
              ]
            };
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body)
      });
    });
    await gotoFixture(page);

    // Splice a second checked layer with its own search link into
    // the viewer. Distinguish it via a `layer=B` query param on the
    // tref so the `page.route` shim can serve a different payload.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      // Rewrite the pre-existing link so its response is "Result A".
      const originalLink = viewer.querySelector(
        'map-layer > map-link[rel="search"]'
      )!;
      originalLink.setAttribute('tref', '/mock/search?layer=A&q={searchTerms}');

      const layerB = document.createElement('map-layer');
      layerB.setAttribute('label', 'Layer B');
      layerB.setAttribute('checked', '');
      const link = document.createElement('map-link');
      link.setAttribute('rel', 'search');
      link.setAttribute('tref', '/mock/search?layer=B&q={searchTerms}');
      layerB.appendChild(link);
      viewer.appendChild(layerB);
    });

    const viewer = page.locator('mapml-viewer');
    // Ensure the observer picked up the new layer.
    await expect(viewer.locator('.mapml-search-button')).toHaveAttribute(
      'aria-disabled',
      'false'
    );
    await viewer.locator('.mapml-search-button').click();
    const input = viewer.locator('.mapml-search-input');
    await input.fill('anything');
    await input.press('Enter');

    // Both responses render, in the order the layers were walked.
    const results = viewer.locator('.mapml-search-result');
    await expect(results).toHaveCount(2);
    await expect(results.nth(0)).toHaveText('Result A');
    await expect(results.nth(1)).toHaveText('Result B');
  });

  test('button title + input placeholder + close-button title come from the viewer\'s locale (en/fr/uk)', async ({
    page
  }) => {
    await page.goto('/demo/search-i18n.html', { waitUntil: 'networkidle' });
    // Wait for all three viewers to have their canvases mounted.
    await page.locator('[data-testid="en"] canvas.maplibregl-canvas').waitFor();
    await page.locator('[data-testid="fr"] canvas.maplibregl-canvas').waitFor();
    await page.locator('[data-testid="uk"] canvas.maplibregl-canvas').waitFor();

    const en = page.locator('[data-testid="en"]');
    const fr = page.locator('[data-testid="fr"]');
    const uk = page.locator('[data-testid="uk"]');

    // English bundle.
    await expect(en.locator('.mapml-search-button')).toHaveAttribute('title', 'Search');
    // French bundle — see src/i18n/_locales/fr/messages.json.
    await expect(fr.locator('.mapml-search-button')).toHaveAttribute('title', 'Rechercher');
    // Ukrainian bundle.
    await expect(uk.locator('.mapml-search-button')).toHaveAttribute('title', 'Пошук');

    // Open each panel and check placeholder / close button.
    for (const [viewer, placeholder, closeTitle] of [
      [en, 'Search\u2026', 'Close search'],
      [fr, 'Rechercher\u2026', 'Fermer la recherche'],
      [uk, 'Пошук\u2026', 'Закрити пошук']
    ] as const) {
      await viewer.locator('.mapml-search-button').click();
      await expect(viewer.locator('.mapml-search-input')).toHaveAttribute(
        'placeholder',
        placeholder
      );
      await expect(viewer.locator('.mapml-search-close')).toHaveAttribute(
        'title',
        closeTitle
      );
    }
  });
});
