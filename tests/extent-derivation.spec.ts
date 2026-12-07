import { test, expect, type Page } from './hermetic-test';

/**
 * MapML-MapLibre's own extent behaviour, where it differs from MapML.js
 * (both port-only, kept: mapml-test docs/FINISHING.md 1d). The rest of this
 * file moved to the cross-port suite (mapml-test port tests, batch 9:
 * elements/map-extent/map-extent, map-extent-api, map-layer/layer-extent,
 * mapml-viewer/general/mapml-viewer) or was superseded there.
 *
 * Fixtures are built in-page to keep the test surface self-contained.
 */

const START_FIXTURE = '/demo/';

async function build(page: Page, viewerHtml: string): Promise<void> {
  await page.goto(START_FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate((html) => {
    document.querySelector('mapml-viewer')?.remove();
    const host = document.createElement('div');
    host.innerHTML = html;
    while (host.firstChild) document.body.appendChild(host.firstChild);
  }, viewerHtml);
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

test.describe('<mapml-viewer>.extent', () => {
  test('viewer-level <map-meta name="zoom"> pins the envelope\u2019s zoom range', async ({
    page
  }) => {
    // With a viewer-level <map-meta name="zoom">, the renderer's
    // min/max is authoritative (matches MapML.js's behaviour when the
    // map itself has zoom bounds set).
    await build(
      page,
      `
      <mapml-viewer data-testid="v" controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-meta name="zoom" content="min=2,max=7"></map-meta>
        <map-layer label="A" checked>
          <map-meta name="zoom" content="min=3,max=6"></map-meta>
        </map-layer>
      </mapml-viewer>
      `
    );

    const zoom = await page
      .locator('[data-testid="v"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: { zoom: { minZoom: number; maxZoom: number } };
          }).extent.zoom
      );
    expect(zoom).toEqual({ minZoom: 2, maxZoom: 7 });
  });
});

test.describe('<map-link>.extent', () => {
  test('returns null when the link isn\u2019t inside a <map-extent>', async ({ page }) => {
    // A tref-bearing <map-link> outside a <map-extent> has no CRS
    // context. MapML.js's `getBounds` returns undefined in that case;
    // our port returns null.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-link data-testid="orphan" rel="tile"
                    tref="https://example.org/{z}/{x}/{y}.png"></map-link>
        </map-layer>
      </mapml-viewer>
      `
    );
    const ext = await page
      .locator('[data-testid="orphan"]')
      .evaluate((el) => (el as unknown as { extent: unknown }).extent);
    expect(ext).toBeNull();
  });
});
