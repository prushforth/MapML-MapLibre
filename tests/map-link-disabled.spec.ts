import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * `<map-link disabled>` across rel types — port of upstream
 * `MapML.js/test/e2e/elements/map-link/map-link-disabled.test.js`.
 *
 * Covers the four rel types this port implements (`tile`, `image`,
 * `features`, `query`). The upstream test also exercises
 * `rel="stylesheet"`; MapML-MapLibre does not implement stylesheet
 * links (see `tests-migration.md` row for
 * `map-link-stylesheet-media.test.js`), so that rel is out of scope
 * for the port and intentionally omitted here.
 *
 * Each sub-test:
 *   1. Confirms the initial pipeline is active (renderer layer /
 *      shadow-root graft / query-click coordinator registration is
 *      installed).
 *   2. Sets `link.disabled = true` and asserts the artefact goes
 *      away (renderer layer removed, shadow root wiped, coordinator
 *      unregistration).
 *   3. Sets `link.disabled = false` and asserts the artefact
 *      returns.
 *
 * Fixture: [demo/map-link-disabled.html](../demo/map-link-disabled.html).
 */

const FIXTURE = '/demo/map-link-disabled.html';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function buildFeaturesMapml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Fake remote features</map-title>
  </map-head>
  <map-body>
    <map-feature id="remote-a">
      <map-featurecaption>Remote A</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-point>
          <map-coordinates>-75 45</map-coordinates>
        </map-point>
      </map-geometry>
    </map-feature>
  </map-body>
</mapml->`;
}

async function stubFakeHosts(page: Page): Promise<void> {
  await page.route('**/tile.example.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
  await page.route('**/image.example.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
  await page.route('**/features.example.test/**', (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/mapml',
      body: buildFeaturesMapml()
    })
  );
  await page.route('**/query.example.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: 'query response' })
  );
}

async function waitForMapReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

/** All `map-link-*` renderer layer ids currently in the map style. */
async function linkLayerIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
    };
    return v.renderer.map
      .getStyle()
      .layers.map((l) => l.id)
      .filter((id) => id.startsWith('map-link-'));
  });
}

/** All `map-link-*` source ids currently in the map style. */
async function linkSourceIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { sources: Record<string, unknown> } } };
    };
    return Object.keys(v.renderer.map.getStyle().sources).filter((id) =>
      id.startsWith('map-link-')
    );
  });
}

/**
 * Count `<map-feature>` children currently grafted into the given
 * `<map-link>`'s shadow root. Returns 0 for a link with no shadow
 * root (e.g. inline-mode features or disabled remote features whose
 * teardown wiped the root's children).
 */
async function linkShadowFeatureCount(
  page: Page,
  testId: string
): Promise<number> {
  return page.evaluate((tid: string) => {
    const link = document.querySelector(`map-link[data-testid="${tid}"]`);
    const sr = (link as unknown as { shadowRoot?: ShadowRoot | null })
      ?.shadowRoot;
    if (!sr) return 0;
    return sr.querySelectorAll('map-feature').length;
  }, testId);
}

/**
 * Count features in a given `<map-layer>`'s aggregated GeoJSON
 * source. Returns 0 when no such source exists (empty layer).
 */
async function aggregatedFeatureCount(
  page: Page,
  layerTestId: string
): Promise<number> {
  return page.evaluate((tid: string) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): {
            layers: Array<{ id: string; source?: string }>;
            sources: Record<
              string,
              { type?: string; data?: { features?: unknown[] } }
            >;
          };
          getSource(id: string): {
            serialize(): { data?: { features?: unknown[] } };
          } | null;
        };
      };
    };
    const layer = document.querySelector(`map-layer[data-testid="${tid}"]`);
    if (!layer) return -1;
    // Walk map style: find any `map-features-*` source whose backing
    // features live under this layer. The layer registers each
    // rendered composite id in `#directChildIds`, but that field is
    // private; walking styles is a robust external observation.
    const style = v.renderer.map.getStyle();
    let total = 0;
    for (const [id, spec] of Object.entries(style.sources)) {
      if (!id.startsWith('map-features-')) continue;
      const src = v.renderer.map.getSource(id);
      const data = src?.serialize().data as { features?: unknown[] } | undefined;
      if (!data?.features) continue;
      // We can't cheaply tell which layer owns which composite from
      // the outside; if the fixture has a single features layer
      // active at a time we just return the source's feature count.
      total += data.features.length;
    }
    return total;
  }, layerTestId);
}

test.describe('<map-link disabled>', () => {
  test.beforeEach(async ({ page }) => {
    await stubFakeHosts(page);
  });

  test('rel="tile": author-set disabled at connect suppresses the raster layer', async ({
    page
  }) => {
    // Inject `disabled=""` into the HTML response before it parses,
    // so the reactive connect path takes the disabled short-circuit
    // and never registers a raster source. `addInitScript` runs
    // after the parser has already upgraded custom elements for a
    // `type="module"` script (deferred by default), so string-
    // rewriting the response is the reliable way to affect the
    // upgrade path. Mirrors the upstream test's
    // "featuresLink is disabled at page load" assertion.
    await page.route(FIXTURE, async (route: Route) => {
      const response = await route.fetch();
      const body = await response.text();
      const patched = body.replace(
        '<map-link\n            data-testid="tile-link"',
        '<map-link\n            disabled\n            data-testid="tile-link"'
      );
      route.fulfill({
        status: response.status(),
        contentType: response.headers()['content-type'] ?? 'text/html',
        body: patched
      });
    });
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    // No tile layer / source should exist for the disabled tile link.
    // The other rel-types' layers ARE registered but they use
    // MapLibre's `image` source (rel=image), so we scope our tile
    // assertion by checking that no `raster` source is present that
    // came from the tile link.
    const sources = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getStyle(): { sources: Record<string, { type: string; tiles?: string[] }> };
          };
        };
      };
      return Object.entries(v.renderer.map.getStyle().sources)
        .filter(([id, spec]) => id.startsWith('map-link-') && spec.type === 'raster')
        .map(([, spec]) => spec.tiles?.[0] ?? '');
    });
    expect(sources).toEqual([]);

    // Enable at runtime → tile source should appear.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="tile-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = false;
    });
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { sources: Record<string, { type: string }> } };
        };
      };
      return Object.entries(v.renderer.map.getStyle().sources).some(
        ([id, spec]) => id.startsWith('map-link-') && spec.type === 'raster'
      );
    });
  });

  test('rel="tile": toggling disabled removes and re-installs the raster source', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    const before = await linkSourceIds(page);
    // Tile source is registered.
    expect(
      before.some((id) => id.startsWith('map-link-'))
    ).toBe(true);

    // Disable → tile source is removed. Other rel-links still hold
    // their own map-link-* ids, so we assert no `raster` source
    // remains that was owned by this link.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="tile-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = true;
    });
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { sources: Record<string, { type: string }> } };
        };
      };
      return !Object.entries(v.renderer.map.getStyle().sources).some(
        ([id, spec]) => id.startsWith('map-link-') && spec.type === 'raster'
      );
    });

    // Re-enable → raster source re-appears.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="tile-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = false;
    });
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { sources: Record<string, { type: string }> } };
        };
      };
      return Object.entries(v.renderer.map.getStyle().sources).some(
        ([id, spec]) => id.startsWith('map-link-') && spec.type === 'raster'
      );
    });
  });

  test('rel="image": toggling disabled removes and re-installs the image source', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    // Wait until the image source has actually been added to the
    // map style. The image pipeline registers on `whenReady()` +
    // `map.load`, which for a fresh navigation typically completes
    // before `waitForMapReady` returns, but occasional slow CI
    // frames need a settle window.
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { sources: Record<string, { type: string }> } };
        };
      };
      return Object.entries(v.renderer.map.getStyle().sources).some(
        ([id, spec]) => id.startsWith('map-link-') && spec.type === 'image'
      );
    });

    // Disable → image source is removed.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="image-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = true;
    });
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { sources: Record<string, { type: string }> } };
        };
      };
      return !Object.entries(v.renderer.map.getStyle().sources).some(
        ([id, spec]) => id.startsWith('map-link-') && spec.type === 'image'
      );
    });

    // Re-enable → image source re-appears.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="image-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = false;
    });
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { sources: Record<string, { type: string }> } };
        };
      };
      return Object.entries(v.renderer.map.getStyle().sources).some(
        ([id, spec]) => id.startsWith('map-link-') && spec.type === 'image'
      );
    });
  });

  test('rel="features" remote: toggling disabled wipes/re-fetches the shadow root graft', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Wait for the initial fetch to graft the remote feature. The
    // link's shadow root should end up with one `<map-feature>`.
    await expect
      .poll(() => linkShadowFeatureCount(page, 'features-link'))
      .toBe(1);

    // Disable → shadow root is wiped. Enable → next moveend-triggered
    // fetch re-populates it.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="features-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = true;
    });
    await expect
      .poll(() => linkShadowFeatureCount(page, 'features-link'))
      .toBe(0);

    // Re-enable and pan the map to trigger a new fetch. The remote
    // link re-attaches its shadow root and fires an initial fetch on
    // `#applyFeatures`, so a fetch fires without a moveend.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="features-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = false;
    });
    await expect
      .poll(() => linkShadowFeatureCount(page, 'features-link'))
      .toBe(1);
  });

  test('rel="features" inline: toggling disabled drops/re-adds features from the aggregated source', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Drop the remote features layer from the DOM so the aggregated-
    // source count is unambiguously about the inline layer. Just
    // unchecking would leave the remote layer's own `map-features-*`
    // source in the style with its grafted feature, since
    // `notifyFeaturesChanged` isn't triggered by a `checked=false`
    // (layer-level visibility uses composite-source visibility
    // fan-out, not source teardown).
    await page.evaluate(() => {
      const remote = document.querySelector(
        'map-layer[data-testid="lyr-features"]'
      );
      remote?.remove();
    });
    await expect
      .poll(() => aggregatedFeatureCount(page, 'lyr-inline-features'))
      .toBe(2);

    // Disable → the two inline features drop out of the aggregate.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="inline-features-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = true;
    });
    await expect
      .poll(() => aggregatedFeatureCount(page, 'lyr-inline-features'))
      .toBe(0);

    // Re-enable → they come back.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="inline-features-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = false;
    });
    await expect
      .poll(() => aggregatedFeatureCount(page, 'lyr-inline-features'))
      .toBe(2);
  });

  test('rel="query": toggling disabled removes/re-adds the click-handler registration', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Track query-host requests so we can assert click fires (or
    // doesn't fire) a fetch.
    const queryHits: string[] = [];
    page.on('request', (req: Request) => {
      const url = req.url();
      if (url.startsWith('https://query.example.test/')) queryHits.push(url);
    });

    // Click once → one query fetch fires.
    const box = await page.locator('mapml-viewer').boundingBox();
    if (!box) throw new Error('viewer bbox missing');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => queryHits.length).toBeGreaterThan(0);
    const hitsBeforeDisable = queryHits.length;

    // Disable → click fires no additional query fetches.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="query-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = true;
    });
    await page.mouse.click(box.x + box.width / 3, box.y + box.height / 3);
    // Give the click a moment to route through; the coordinator is
    // synchronous but the popup DOM update is async. 100ms is well
    // within CI headroom.
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(100);
    expect(queryHits.length).toBe(hitsBeforeDisable);

    // Re-enable → click fires again.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-link[data-testid="query-link"]'
      ) as HTMLElement & { disabled: boolean };
      link.disabled = false;
    });
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 4);
    await expect
      .poll(() => queryHits.length)
      .toBeGreaterThan(hitsBeforeDisable);
  });

  test('link.disabled setter reflects to the DOM attribute', async ({ page }) => {
    // Sanity for the small addition to `MapLink` \u2014 the JS setter
    // must reflect to the attribute so upstream test patterns
    // (`link.disabled = true`) drive `attributeChangedCallback`.
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    const before = await page.evaluate(() => {
      const l = document.querySelector('map-link[data-testid="tile-link"]');
      return l?.hasAttribute('disabled') ?? false;
    });
    expect(before).toBe(false);

    await page.evaluate(() => {
      const l = document.querySelector(
        'map-link[data-testid="tile-link"]'
      ) as HTMLElement & { disabled: boolean };
      l.disabled = true;
    });
    const afterSet = await page.evaluate(() => {
      const l = document.querySelector('map-link[data-testid="tile-link"]');
      return l?.hasAttribute('disabled') ?? false;
    });
    expect(afterSet).toBe(true);

    await page.evaluate(() => {
      const l = document.querySelector(
        'map-link[data-testid="tile-link"]'
      ) as HTMLElement & { disabled: boolean };
      l.disabled = false;
    });
    const afterClear = await page.evaluate(() => {
      const l = document.querySelector('map-link[data-testid="tile-link"]');
      return l?.hasAttribute('disabled') ?? false;
    });
    expect(afterClear).toBe(false);
  });
});
