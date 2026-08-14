import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Slice C — projection alternate re-fetch (Rm.10) + shadow-hosted
 * `tref` base-URL resolution (Rm.11/Rm.12). See
 * [.github/BEHAVIOURS.md](../.github/BEHAVIOURS.md) for the full
 * behaviour catalogue.
 *
 * Slice A shipped the shadow-crossing helpers. Slice B shipped the
 * fetch + graft. Slice C is what closes the loop: query links inside
 * a remote MapML doc now resolve their relative `tref` against the
 * remote doc's URL (not the host page), and layers with a native
 * projection different from the viewer's projection follow a
 * matching `<map-link rel="alternate">` to a compatible URL —
 * matching MapML.js's `selectAlternateOrChangeProjection`.
 */

const FIXTURE = '/demo/remote-layer.html';

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

async function whenRemoteTitleIs(page: Page, testid: string, title: string): Promise<void> {
  await page.evaluate(async ({ id, expected }) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      whenReady(): Promise<void>;
    };
    await v.whenReady();
    const layer = document.querySelector(
      `[data-testid="${id}"]`
    ) as HTMLElement & { shadowRoot: ShadowRoot | null };
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const t = layer.shadowRoot?.querySelector('map-title')?.textContent?.trim();
      if (t === expected) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(
      `Layer ${id} never reached title "${expected}"; ` +
        `last saw "${layer.shadowRoot?.querySelector('map-title')?.textContent?.trim()}"`
    );
  }, { id: testid, expected: title });
}

// Reusable 1x1 PNG for stubbed tile hosts.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

test.describe('<map-layer src="…"> — Slice C (alternate + shadow-hosted trefs)', () => {
  test.beforeEach(async ({ page }) => {
    // Absorb any OSM tile requests so the demo fixture doesn't hit
    // the real network.
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
  });

  test('Rm.10 projection mismatch triggers alternate re-fetch to a compatible doc', async ({
    page
  }) => {
    // Count how many times each fixture is fetched. The initial
    // `src` should hit the CBMTILE doc once; the alternate re-fetch
    // hits the OSMTILE fixture. If negotiation fails we'd see the
    // OSMTILE fixture never fetched, or the CBMTILE fetched twice.
    const fetches = new Map<string, number>();
    page.on('request', (req) => {
      const url = req.url();
      if (url.endsWith('.mapml')) {
        fetches.set(url, (fetches.get(url) ?? 0) + 1);
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    // Now flip the layer to point at the CBMTILE fixture (which has
    // an OSMTILE alternate declared). Wait for the alternate re-fetch
    // to complete: the shadow root should end up populated with the
    // OSMTILE fixture's `<map-extent>` (the CBMTILE doc has none).
    await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement;
      layer.setAttribute('src', './data/remote-cbmtile-with-alternate.mapml');
    });
    // Wait for the final grafted state: an extent from the OSMTILE
    // alternate doc.
    await page.waitForFunction(
      () => {
        const l = document.querySelector(
          '[data-testid="remote-osm"]'
        ) as HTMLElement & { shadowRoot: ShadowRoot | null };
        return (
          l.shadowRoot?.querySelector('map-extent[units="OSMTILE"]') !== null &&
          l.shadowRoot?.querySelector('map-title')?.textContent?.includes('Remote OSM tiles') === true
        );
      },
      undefined,
      { timeout: 5000 }
    );

    // The layer's `src` attribute has been rewritten to the
    // resolved alternate URL. Assert both fixtures were fetched.
    const finalSrc = await page.evaluate(
      () =>
        (document.querySelector('[data-testid="remote-osm"]') as HTMLElement)
          .getAttribute('src')
    );
    expect(finalSrc).toMatch(/remote-osmtile\.mapml$/);

    const cbmtileFetched = [...fetches.entries()].some(
      ([u, n]) => u.endsWith('remote-cbmtile-with-alternate.mapml') && n === 1
    );
    const osmtileFetched = [...fetches.entries()].some(
      ([u, n]) => u.endsWith('remote-osmtile.mapml') && n >= 1
    );
    expect(cbmtileFetched, 'CBMTILE fixture should have been fetched exactly once').toBe(true);
    expect(osmtileFetched, 'OSMTILE alternate should have been fetched').toBe(true);
  });

  test('Rm.10 alternate loop aborts after MAX_ALT_REDIRECTS with a console.warn', async ({
    page
  }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement;
      layer.setAttribute('src', './data/remote-alt-loop-a.mapml');
    });

    // Wait for the abort warning to appear (or timeout).
    await expect
      .poll(
        () => warnings.some((w) => /alternate re-fetch loop aborted/.test(w)),
        { timeout: 5000 }
      )
      .toBe(true);
  });

  test('Rm.11 shadow-hosted query <map-link> resolves relative tref against the remote doc URL', async ({
    page
  }) => {
    // Serve a MapML doc from a nested path so a relative tref like
    // "./query" resolves to that nested path. If Slice C's base
    // resolution is missing, the tref would resolve against the
    // host page's URL (/demo/), which won't match this pattern.
    const MAPML = `<mapml- xmlns="http://www.w3.org/1999/xhtml">
      <map-head>
        <map-title>query-under-nested-path</map-title>
        <map-meta name="projection" content="OSMTILE"></map-meta>
      </map-head>
      <map-body>
        <map-extent units="OSMTILE" checked="checked">
          <map-input name="lng" type="location" units="gcrs" axis="longitude"></map-input>
          <map-input name="lat" type="location" units="gcrs" axis="latitude"></map-input>
          <map-link rel="query" type="text/plain" tref="./identify?lng={lng}&amp;lat={lat}"></map-link>
        </map-extent>
      </map-body>
    </mapml->`;
    await page.route('**/deep/path/query.mapml', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: MAPML
      })
    );

    // Intercept and echo the resolved URL back so we can inspect it.
    const identifyRequests: string[] = [];
    await page.route('**/deep/path/identify**', (route: Route, req) => {
      identifyRequests.push(req.url());
      return route.fulfill({
        status: 200,
        contentType: 'text/plain',
        body: 'ok'
      });
    });
    // A control: intercept any identify request against the page
    // origin so we notice if it wrongly resolves to the host page.
    const misroutedRequests: string[] = [];
    await page.route('**/demo/identify**', (route: Route, req) => {
      misroutedRequests.push(req.url());
      return route.fulfill({ status: 200, contentType: 'text/plain', body: 'wrong' });
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    // Point the layer at the nested MapML doc.
    await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement;
      layer.setAttribute('src', './data/deep/path/query.mapml');
    });
    await whenRemoteTitleIs(page, 'remote-osm', 'query-under-nested-path');

    // Click the map. The query listener resolves ./identify against
    // the remote doc's URL, so the request should hit
    // /demo/data/deep/path/identify?lng=…&lat=…
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.click({ position: { x: 200, y: 200 } });

    await expect
      .poll(() => identifyRequests.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    expect(identifyRequests[0]).toMatch(
      /\/demo\/data\/deep\/path\/identify\?lng=-?\d/
    );
    expect(misroutedRequests).toHaveLength(0);
  });

  test('Rm.12 shadow-hosted tile <map-link> resolves relative tref against the remote doc URL', async ({
    page
  }) => {
    const MAPML = `<mapml- xmlns="http://www.w3.org/1999/xhtml">
      <map-head>
        <map-title>tiles-relative-tref</map-title>
        <map-meta name="projection" content="OSMTILE"></map-meta>
      </map-head>
      <map-body>
        <map-extent units="OSMTILE" checked="checked">
          <map-input name="z" type="zoom" min="0" max="18"></map-input>
          <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
          <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
          <map-link rel="tile" type="image/png" tref="./tiles/{z}/{x}/{y}.png"></map-link>
        </map-extent>
      </map-body>
    </mapml->`;
    await page.route('**/nested/mapml/tiles-relative.mapml', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: MAPML
      })
    );

    const tileRequests: string[] = [];
    await page.route('**/nested/mapml/tiles/**', (route: Route, req) => {
      tileRequests.push(req.url());
      return route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
    });
    // Control: catch any tile request that leaks to the host page's
    // base URL — that would mean base resolution isn't wired.
    const misroutedTiles: string[] = [];
    await page.route('**/demo/tiles/**', (route: Route, req) => {
      misroutedTiles.push(req.url());
      return route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement;
      layer.setAttribute('src', './data/nested/mapml/tiles-relative.mapml');
    });
    await whenRemoteTitleIs(page, 'remote-osm', 'tiles-relative-tref');

    await expect
      .poll(() => tileRequests.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    // URL preserved `{z}/{x}/{y}` and resolved against the remote
    // doc's URL. Sample any request.
    expect(tileRequests[0]).toMatch(
      /\/demo\/data\/nested\/mapml\/tiles\/\d+\/\d+\/\d+\.png/
    );
    expect(misroutedTiles).toHaveLength(0);
  });
});
