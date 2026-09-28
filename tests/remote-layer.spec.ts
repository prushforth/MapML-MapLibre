import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Remote-content `<map-layer src="…">` tests — Slice B of the
 * remote-content port. Behaviour catalogue: rows Rm.1–Rm.9 in
 * [.github/BEHAVIOURS.md](../.github/BEHAVIOURS.md).
 *
 * Slice B ships the happy path: fetch, parse XML, adopt
 * `<map-head>` / `<map-body>` children into the layer's shadow
 * root, upgrade custom elements, wire the label from `<map-title>`,
 * surface the license link in the attribution control, and treat
 * fetch failures as a warned-but-non-fatal condition. The tref
 * base-URL resolution rule (Rm.11/Rm.12) is deferred to Slice C.
 *
 * Fixtures:
 *   - [demo/remote-layer.html](../demo/remote-layer.html)
 *   - [demo/data/remote-osmtile.mapml](../demo/data/remote-osmtile.mapml)
 *
 * Custom fixtures for error-path testing are served by intercepting
 * requests via `page.route`.
 */

const FIXTURE = '/demo/remote-layer.html';

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

async function whenLayerReady(page: Page, testid: string): Promise<void> {
  await page.evaluate(async (id) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      whenReady(): Promise<void>;
    };
    await v.whenReady();
    // Wait until the shadow root has at least one <map-extent> —
    // the fetch is async and the microtask queue that drives graft
    // may need to drain after whenReady().
    const layer = document.querySelector(`[data-testid="${id}"]`) as HTMLElement & {
      shadowRoot: ShadowRoot;
    };
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (layer.shadowRoot.querySelector('map-extent')) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Layer ${id} never grafted a <map-extent>`);
  }, testid);
}

test.describe('<map-layer src="…"> — remote content (Slice B)', () => {
  // Stub the OSM tile server so the fixture's tile layer resolves
  // without hitting the real network. A 1x1 PNG keeps MapLibre
  // happy.
  const ONE_PIXEL_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
  );
  test.beforeEach(async ({ page }) => {
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
  });

  test('Rm.1 fetches src, parses XML, and grafts <map-head>/<map-body> children into the shadow root', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    // Shadow root observable + populated with grafted content.
    const shape = await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot };
      const shadow = layer.shadowRoot;
      return {
        hasShadow: shadow !== null,
        titleText:
          shadow.querySelector('map-title')?.textContent?.trim() ?? null,
        extentCount: shadow.querySelectorAll('map-extent').length,
        licenseHref:
          shadow
            .querySelector('map-link[rel="license"]')
            ?.getAttribute('href') ?? null,
        // Light-DOM children of the layer should remain empty when
        // src is set — the author didn't put anything there in this
        // fixture, but confirm the split.
        lightChildCount: layer.children.length
      };
    });

    expect(shape.hasShadow).toBe(true);
    expect(shape.titleText).toBe('Remote OSM tiles (demo)');
    expect(shape.extentCount).toBe(1);
    expect(shape.licenseHref).toBe(
      'https://www.openstreetmap.org/copyright'
    );
    expect(shape.lightChildCount).toBe(0);
  });

  test('Rm.2 grafted <map-extent> upgrades to its custom-element class', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    // Duck-type the upgrade: after upgrade, the element carries the
    // MapExtent-specific `units` getter (attribute-backed but
    // implemented on the class), `parentLayer` getter, and
    // `refreshVisibility` method. Reading them via property access
    // (not `getAttribute`) exercises the class-defined getters, so
    // if the element hadn't upgraded, they'd be undefined.
    const upgraded = await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot };
      const ext = layer.shadowRoot.querySelector(
        'map-extent'
      ) as (HTMLElement & {
        units?: string;
        parentLayer?: HTMLElement | null;
        refreshVisibility?: () => void;
      }) | null;
      return {
        tagName: ext?.tagName.toLowerCase() ?? null,
        checked: ext?.hasAttribute('checked') ?? false,
        hasUnits: typeof ext?.units === 'string',
        unitsValue: ext?.units ?? null,
        hasParentLayerAccessor: 'parentLayer' in (ext ?? {}),
        parentLayerIsHost: ext?.parentLayer === layer,
        hasRefreshVisibilityMethod: typeof ext?.refreshVisibility === 'function'
      };
    });

    expect(upgraded.tagName).toBe('map-extent');
    expect(upgraded.checked).toBe(true);
    expect(upgraded.hasUnits).toBe(true);
    expect(upgraded.unitsValue).toBe('OSMTILE');
    expect(upgraded.hasParentLayerAccessor).toBe(true);
    // The upgraded extent's shadow-crossing parent walker finds the
    // owning <map-layer> across the shadow boundary.
    expect(upgraded.parentLayerIsHost).toBe(true);
    expect(upgraded.hasRefreshVisibilityMethod).toBe(true);
  });

  test('Rm.3 <map-title> in remote doc wins over the label attribute', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    const label = await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement & { label: string };
      return layer.label;
    });
    expect(label).toBe('Remote OSM tiles (demo)');

    // And the LayerControl reflects it in the visible name span.
    const viewer = page.locator('mapml-viewer');
    const nameSpan = viewer.locator(
      'fieldset.mapml-layer-item .mapml-layer-item-name'
    );
    await expect(nameSpan).toHaveText('Remote OSM tiles (demo)');
  });

  test('Rm.4 <map-link rel="license"> from remote <map-head> surfaces in the attribution popover', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    // Open the attribution popover (MapmlAttributionControl starts
    // collapsed on load). Clicking the compact icon expands it.
    const viewer = page.locator('mapml-viewer');
    const attribToggle = viewer.locator(
      '.maplibregl-ctrl-attrib-button'
    );
    if (await attribToggle.count()) await attribToggle.first().click();
    const attribInner = viewer.locator(
      '.maplibregl-ctrl-attrib-inner'
    );
    await expect(attribInner).toContainText('OpenStreetMap');
  });

  test('Rm.5 remote <map-link rel="tile"> installs a raster tile layer and requests tiles', async ({
    page
  }) => {
    const tileRequests: string[] = [];
    // Capture *before* nav so we don't miss the first request. The
    // stub in beforeEach already returns a 1x1 PNG for these hits.
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('tile.openstreetmap.org')) tileRequests.push(url);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    // A moveend fires immediately after load; wait for at least one
    // tile URL to have been produced.
    await expect
      .poll(() => tileRequests.length, { timeout: 5000 })
      .toBeGreaterThan(0);

    // URL shape: https://tile.openstreetmap.org/{z}/{x}/{y}.png
    expect(tileRequests[0]).toMatch(
      /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png(?:\?.*)?$/
    );

    // Renderer confirms the layer registered.
    const rasterLayerCount = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return v.renderer.map
        .getStyle()
        .layers.filter((l) => l.id.startsWith('map-link-')).length;
    });
    expect(rasterLayerCount).toBeGreaterThanOrEqual(1);
  });

  test('Rm.7 layer.extent reflects the remote extent envelope', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    const extentShape = await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement & {
        extent: {
          zoom: { minZoom: number; maxZoom: number };
          projection: string;
        } | null;
      };
      return layer.extent
        ? {
            projection: layer.extent.projection,
            minZoom: layer.extent.zoom.minZoom,
            maxZoom: layer.extent.zoom.maxZoom
          }
        : null;
    });
    expect(extentShape).not.toBeNull();
    expect(extentShape!.projection).toBe('OSMTILE');
    expect(extentShape!.minZoom).toBe(0);
    expect(extentShape!.maxZoom).toBe(18);
  });

  test('Rm.7b layer.extent bounds + zoom come from the remote doc\u2019s <map-meta>', async ({
    page
  }) => {
    // Regression: the `<map-meta>` getters used
    // `contentRoot.querySelector(':scope > map-meta[name=…]')`, and
    // `:scope` never matches on a ShadowRoot — so a remote layer's
    // grafted `<map-head>` metas were invisible and `layer.extent`
    // fell back to the whole projection. Zoom To Layer then fit the
    // entire world instead of the declared box.
    //
    // The doc declares `zoom` min/max that deliberately DIFFER from
    // its `<map-input type="zoom">` range, so a fallback through the
    // input (which yields the same 0..18 as Rm.7's fixture) can't
    // mask a regression.
    const DOC = `<mapml- xmlns="http://www.w3.org/1999/xhtml">
      <map-head>
        <map-title>Remote doc with a declared extent</map-title>
        <map-meta name="projection" content="OSMTILE"></map-meta>
        <map-meta name="zoom" content="min=3,max=9"></map-meta>
        <map-meta name="extent" content="top-left-longitude=-11, top-left-latitude=61, bottom-right-longitude=3, bottom-right-latitude=49"></map-meta>
      </map-head>
      <map-body>
        <map-extent units="OSMTILE" checked="checked">
          <map-input name="z" type="zoom" min="0" max="18"></map-input>
          <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
          <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
          <map-link rel="tile" type="image/png" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"></map-link>
        </map-extent>
      </map-body>
    </mapml->`;
    await page.route('**/remote-with-extent.mapml', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: DOC })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    await page.evaluate(async () => {
      const viewer = document.querySelector('mapml-viewer')!;
      const layer = document.createElement('map-layer');
      layer.setAttribute('src', './remote-with-extent.mapml');
      layer.setAttribute('checked', '');
      layer.setAttribute('data-testid', 'remote-extent');
      viewer.appendChild(layer);
    });
    await whenLayerReady(page, 'remote-extent');

    const envelope = await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="remote-extent"]'
      ) as HTMLElement & {
        extent: {
          topLeft: { gcrs: { horizontal: number; vertical: number } };
          bottomRight: { gcrs: { horizontal: number; vertical: number } };
          zoom: { minZoom: number; maxZoom: number };
        } | null;
      };
      return layer.extent;
    });
    expect(envelope).not.toBeNull();
    // The declared UK box, not the whole OSMTILE projection
    // (\u00b1180 lon / \u00b185.05 lat).
    expect(envelope!.topLeft.gcrs.horizontal).toBeCloseTo(-11, 5);
    expect(envelope!.topLeft.gcrs.vertical).toBeCloseTo(61, 5);
    expect(envelope!.bottomRight.gcrs.horizontal).toBeCloseTo(3, 5);
    expect(envelope!.bottomRight.gcrs.vertical).toBeCloseTo(49, 5);
    expect(envelope!.zoom.minZoom).toBe(3);
    expect(envelope!.zoom.maxZoom).toBe(9);
  });

  test('Rm.8 fetch failure dispatches an error event and leaves the map rendering other layers', async ({
    page
  }) => {
    await page.route('**/does-not-exist.mapml', (route: Route) =>
      route.fulfill({ status: 404, body: 'not found' })
    );

    // Load a bare fixture without the remote layer, then inject a
    // second layer whose src fails so we can observe the error.
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    const errorDetail = await page.evaluate(async () => {
      const viewer = document.querySelector('mapml-viewer')!;
      const layer = document.createElement('map-layer');
      layer.setAttribute('src', './does-not-exist.mapml');
      layer.setAttribute('checked', '');
      layer.setAttribute('data-testid', 'broken');
      let captured: unknown = null;
      layer.addEventListener('error', (e) => {
        captured = (e as unknown as CustomEvent).detail;
      });
      viewer.appendChild(layer);
      // Wait for the fetch + error dispatch to settle.
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (captured !== null) return captured;
        await new Promise((r) => setTimeout(r, 20));
      }
      return null;
    });
    expect(errorDetail).not.toBeNull();

    // Other layer's tiles kept rendering — the map canvas is still there.
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await expect(canvas).toBeVisible();

    // Broken layer is flagged.
    const broken = await page.evaluate(() => {
      const layer = document.querySelector(
        '[data-testid="broken"]'
      ) as HTMLElement & {
        fetchError: boolean;
        shadowRoot: ShadowRoot;
      };
      return {
        fetchError: layer.fetchError,
        shadowChildren: layer.shadowRoot.children.length
      };
    });
    expect(broken.fetchError).toBe(true);
    expect(broken.shadowChildren).toBe(0);
  });

  test('Rm.9 changing src at runtime re-fetches and re-grafts', async ({
    page
  }) => {
    // Serve a second fixture with a different <map-title>. Route
    // handler intercepts the new URL before nav.
    const SECOND_MAPML = `<mapml- xmlns="http://www.w3.org/1999/xhtml">
      <map-head>
        <map-title>Second remote doc</map-title>
        <map-meta name="projection" content="OSMTILE"></map-meta>
      </map-head>
      <map-body>
        <map-extent units="OSMTILE" checked="checked">
          <map-input name="z" type="zoom" min="0" max="18"></map-input>
          <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
          <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
          <map-link rel="tile" type="image/png" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"></map-link>
        </map-extent>
      </map-body>
    </mapml->`;
    await page.route('**/second.mapml', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: SECOND_MAPML
      })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-osm');

    // Confirm baseline: label is from the first doc's <map-title>.
    const initialLabel = await page.evaluate(() => {
      const l = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement & { label: string };
      return l.label;
    });
    expect(initialLabel).toBe('Remote OSM tiles (demo)');

    // Flip src and wait for the new title to arrive.
    const newLabel = await page.evaluate(async () => {
      const l = document.querySelector(
        '[data-testid="remote-osm"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot; label: string };
      l.setAttribute('src', './second.mapml');
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const t = l.shadowRoot
          .querySelector('map-title')
          ?.textContent?.trim();
        if (t === 'Second remote doc') return l.label;
        await new Promise((r) => setTimeout(r, 20));
      }
      return null;
    });
    expect(newLabel).toBe('Second remote doc');
  });
});
