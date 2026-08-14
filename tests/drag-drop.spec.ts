import { expect, test, type Route } from '@playwright/test';

/**
 * Port of MapML.js's
 * [test/e2e/core/dragDrop.test.js](../../MapML.js/test/e2e/core/dragDrop.test.js).
 *
 * The upstream sibling `dragDropMap.test.js` is a byte-identical
 * duplicate that targets `<web-map>`; SKIP here because MapML-MapLibre
 * does not ship the `<web-map>` element.
 *
 * Behavioural contract (parity with MapML.js's
 * `src/mapml-viewer.js#_dropHandler` \u2192 `Util._pasteLayer`):
 *   - Dropping a payload onto the `<mapml-viewer>` host reads
 *     `dataTransfer.getData('text')` and dispatches on shape.
 *   - Four shapes are recognised (same routing as clipboard paste and
 *     the context-menu Paste item, all funneling through
 *     [`pasteToViewer`](../src/controls/contextMenuCopyPaste.ts)):
 *       1. `<map-layer>...</map-layer>` snippet \u2192 appended verbatim.
 *       2. `<map-feature>...</map-feature>` snippet \u2192 wrapped in
 *          `<map-layer>` and appended.
 *       3. Absolute URL \u2192 appended as
 *          `<map-layer src="{url}" checked>`.
 *       4. GeoJSON Feature / FeatureCollection / Geometry text \u2192
 *          handed to `viewer.geojson2mapml`.
 *   - Anything else logs and is a no-op.
 *
 * We retarget upstream's CBMTILE fixture (out of v1 scope) to the
 * OSMTILE fixture at [demo/drag-drop.html](../demo/drag-drop.html)
 * (one baseline `<map-layer>` \u2192 tests are ordered so the layer
 * count grows 1 \u2192 2 \u2192 3 \u2192 4 across the four drop-shape tests).
 *
 * The URL test uses the local `remote-osmtile.mapml` fixture so no
 * network round-trip is needed; OSM tile requests are stubbed with a
 * 1x1 PNG so a slow test host doesn't cause tile flakes.
 */

const FIXTURE = '/demo/drag-drop.html';
const REMOTE_URL = '/demo/data/remote-osmtile.mapml';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

/**
 * Build a `DataTransfer` in the page context carrying `text` under the
 * `text/plain` MIME type and dispatch a `drop` event on the viewer
 * with it. Matches the upstream test harness shape exactly.
 */
async function dropText(page: import('@playwright/test').Page, text: string): Promise<void> {
  const dataTransfer = await page.evaluateHandle((payload: string) => {
    const dt = new DataTransfer();
    dt.items.add(payload, 'text/plain');
    return dt;
  }, text);
  await page.dispatchEvent('mapml-viewer', 'drop', { dataTransfer });
  // Give the async pasteToViewer path (geojson2mapml is sync but the
  // <map-layer> connectedCallback fires on the next microtask, and
  // the URL branch fetches asynchronously) a beat to settle.
  await page.locator('mapml-viewer').evaluate(async (host) => {
    await Promise.resolve();
    await Promise.resolve();
    const v = host as HTMLElement & { renderer?: { whenReady(): Promise<void> } };
    if (v.renderer) await v.renderer.whenReady();
  });
}

async function layerCount(page: import('@playwright/test').Page): Promise<number> {
  return page.locator('mapml-viewer > map-layer').count();
}

test.describe('drag-and-drop payloads onto <mapml-viewer>', () => {
  test.beforeEach(async ({ page }) => {
    // Stub the OSM tile server so the fixture + any URL-dropped
    // layer resolve without hitting the real network.
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.locator('mapml-viewer').evaluate(async (host) => {
      const v = host as HTMLElement & { renderer?: { whenReady(): Promise<void> } };
      if (v.renderer) await v.renderer.whenReady();
    });
    // Baseline: fixture ships exactly one <map-layer>.
    expect(await layerCount(page)).toBe(1);
  });

  test('dropping an absolute URL appends a `<map-layer src="…">` (upstream test 1)', async ({
    page
  }) => {
    // Upstream drops `http://localhost:30001/data/query/DouglasFir`;
    // we retarget to the in-tree OSMTILE fixture so the test is
    // hermetic. Both cases exercise the same URL-branch of
    // `pasteToViewer` \u2192 `<map-layer src="…">` insertion.
    const absoluteUrl = new URL(REMOTE_URL, page.url()).toString();
    await dropText(page, absoluteUrl);

    expect(await layerCount(page)).toBe(2);
    const newLayerSrc = await page.evaluate(() => {
      const layers = document.querySelectorAll('mapml-viewer > map-layer');
      return layers[layers.length - 1]?.getAttribute('src') ?? null;
    });
    expect(newLayerSrc).toBe(absoluteUrl);
  });

  test('dropping a GeoJSON FeatureCollection appends a converted `<map-layer>` (upstream test 2)', async ({
    page
  }) => {
    // Exact payload from upstream (a LineString FeatureCollection).
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: {
            coordinates: [
              [-79.81317924469873, 43.57621615843999],
              [-80.67304547572238, 43.287051102433196]
            ],
            type: 'LineString'
          }
        }
      ]
    });
    await dropText(page, geojson);

    expect(await layerCount(page)).toBe(2);
    // The converted layer carries a <map-feature> with the input's
    // one LineString.
    const featureCount = await page.evaluate(
      () =>
        document.querySelectorAll(
          'mapml-viewer > map-layer:last-of-type map-feature'
        ).length
    );
    expect(featureCount).toBe(1);
    const geometryTag = await page.evaluate(
      () =>
        document
          .querySelector(
            'mapml-viewer > map-layer:last-of-type map-feature map-geometry > *'
          )
          ?.tagName.toLowerCase() ?? null
    );
    expect(geometryTag).toBe('map-linestring');
  });

  test('dropping a `<map-layer>` snippet appends it verbatim (upstream test 3)', async ({
    page
  }) => {
    // Upstream snippet is CBMTILE-flavoured; retarget the projection
    // meta to OSMTILE so it renders under our v1 fixture. Behaviour
    // being tested is that the snippet is inserted verbatim as a new
    // `<map-layer>` \u2014 label / meta / feature structure preserved.
    const snippet =
      '<map-layer label="Ottawa" checked>' +
      '<map-meta name="projection" content="OSMTILE"></map-meta>' +
      '<map-meta name="cs" content="gcrs"></map-meta>' +
      '<map-feature>' +
      '<map-featurecaption>Ottawa</map-featurecaption>' +
      '<map-geometry>' +
      '<map-point class="ottawa">' +
      '<map-coordinates>-75.697193 45.421530</map-coordinates>' +
      '</map-point>' +
      '</map-geometry>' +
      '</map-feature>' +
      '</map-layer>';
    await dropText(page, snippet);

    expect(await layerCount(page)).toBe(2);
    const newLabel = await page.evaluate(
      () =>
        document
          .querySelector('mapml-viewer > map-layer:last-of-type')
          ?.getAttribute('label') ?? null
    );
    expect(newLabel).toBe('Ottawa');
    const captionText = await page.evaluate(
      () =>
        document
          .querySelector(
            'mapml-viewer > map-layer:last-of-type map-featurecaption'
          )
          ?.textContent?.trim() ?? null
    );
    expect(captionText).toBe('Ottawa');
  });

  test('dropping invalid text is a no-op (upstream test 4)', async ({ page }) => {
    // "This is an invalid layer yo!" \u2014 not a URL, not JSON, not
    // HTML that starts with `<map-layer` / `<map-feature`.
    // `pasteToViewer` logs and returns without mutating the DOM.
    await dropText(page, 'This is an invalid layer yo!');

    expect(await layerCount(page)).toBe(1);
  });

  test('dragover fires preventDefault (drop-target contract)', async ({
    page
  }) => {
    // Non-upstream: pins the MapML.js `_dragoverHandler` contract.
    // Without preventDefault on dragover the browser cancels the
    // drop and our `drop` handler never runs, so `pasteToViewer`
    // never sees the payload. The four drop-shape tests above use
    // `page.dispatchEvent` which bypasses the browser's drag-drop
    // pipeline (dispatched events fire regardless of dragover
    // acceptance), so we need this dedicated assertion to prove the
    // contract holds under real drag-and-drop.
    //
    // We assert only `preventDefault`, not the `dropEffect = 'copy'`
    // side-effect — Chromium doesn't preserve writes to `dropEffect`
    // on a synthetic `DataTransfer` after dispatch. The handler still
    // sets it (verifiable in the source); the observable contract
    // that matters is that the drop is accepted.
    const defaultPrevented = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      const ev = new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        dataTransfer: new DataTransfer()
      });
      const dispatched = viewer.dispatchEvent(ev);
      // dispatchEvent returns false when a handler called preventDefault.
      return !dispatched;
    });
    expect(defaultPrevented).toBe(true);
  });
});
