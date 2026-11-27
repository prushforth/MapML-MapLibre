import { expect, test, type Page, type Route } from './hermetic-test';

/**
 * `<map-link disabled>` on a tref-less inline `rel="features"` link, a
 * MapML-MapLibre extension (MapML.js has no inline mode for
 * `rel="features"`). Everything else this file covered (tile, image,
 * features and query links toggled, a link disabled when it connects, the
 * setter reflecting to the attribute) is tested for every implementation
 * by mapml-test's `test/e2e/elements/map-link/map-link-disabled.test.js`.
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
});
