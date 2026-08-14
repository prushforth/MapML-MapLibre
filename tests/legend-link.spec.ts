import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * `<map-link rel="legend">` — layer-control row rendering port.
 *
 * When a `<map-layer>` (either through its inline children or through
 * a fetched MapML doc grafted via `src=`) advertises a
 * `<map-link rel="legend" href="…">`, the layer's row in the layer
 * control renders its title as an `<a target="_blank">` pointing at
 * the legend URL — matching MapML.js's
 * `createLayerControlForLayer.js` behaviour (`layer._legendUrl` →
 * anchor). Layers without a legend link continue to render plain
 * text; layers whose legend `href` uses an unsafe scheme
 * (`javascript:` and friends) must NOT produce an anchor.
 *
 * Fixture: [demo/legend-link.html](../demo/legend-link.html).
 * Remote-doc data: [demo/data/legend-link.mapml](../demo/data/legend-link.mapml).
 */

const FIXTURE = '/demo/legend-link.html';

// 1x1 PNG for tile-server stubbing so we don't hit the network.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

/**
 * Poll for a shadow-root map-extent to confirm the remote fetch
 * has grafted, matching the `map-link-style.spec.ts` helper.
 */
async function whenLayerReady(page: Page, testid: string): Promise<void> {
  await page.evaluate(async (id) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      whenReady(): Promise<void>;
    };
    await v.whenReady();
    const layer = document.querySelector(
      `[data-testid="${id}"]`
    ) as HTMLElement & { shadowRoot: ShadowRoot };
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (layer.shadowRoot?.querySelector('map-extent')) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Layer ${id} never grafted a <map-extent>`);
  }, testid);
}

/** Hover the layer control so the drawer expands. */
async function openLayerControl(page: Page): Promise<void> {
  await page.locator('mapml-viewer .mapml-layer-control').hover();
}

/**
 * Return the `.mapml-layer-item-name` span for the layer control row
 * whose title matches `label`. Layer rows are ordered top-of-stack
 * first in the DOM, so a filter-by-text pick beats index arithmetic.
 */
function rowNameSpan(page: Page, label: string) {
  return page
    .locator('mapml-viewer .mapml-layer-control fieldset.mapml-layer-item')
    .filter({ has: page.locator('.mapml-layer-item-name', { hasText: label }) })
    .locator('.mapml-layer-item-name');
}

test.describe('<map-link rel="legend"> — layer control title anchor', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
  });

  test('remote MapML doc: fetched <map-link rel="legend"> wraps the title in an anchor', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'remote-legend-layer');
    await openLayerControl(page);

    // The remote doc's <map-title> replaces the layer's `label`
    // attribute per the existing precedence rule.
    const nameSpan = rowNameSpan(page, 'Layer With Legend');
    const anchor = nameSpan.locator('a');
    await expect(anchor).toHaveCount(1);
    await expect(anchor).toHaveAttribute(
      'href',
      'https://example.com/remote-legend.png'
    );
    await expect(anchor).toHaveAttribute('target', '_blank');
    // Safe `rel` — MUST at minimum contain `noopener` so
    // `window.opener` cannot be used by the newly opened tab.
    const relAttr = await anchor.getAttribute('rel');
    expect(relAttr).not.toBeNull();
    expect(relAttr!.split(/\s+/)).toContain('noopener');
    // Anchor text mirrors the layer's title.
    await expect(anchor).toHaveText('Layer With Legend');
  });

  test('inline authoring: direct-child <map-link rel="legend"> wraps the title in an anchor', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await openLayerControl(page);

    const nameSpan = rowNameSpan(page, 'Inline legend');
    const anchor = nameSpan.locator('a');
    await expect(anchor).toHaveCount(1);
    await expect(anchor).toHaveAttribute(
      'href',
      'https://example.com/inline-legend.png'
    );
    await expect(anchor).toHaveAttribute('target', '_blank');
    const relAttr = await anchor.getAttribute('rel');
    expect(relAttr).not.toBeNull();
    expect(relAttr!.split(/\s+/)).toContain('noopener');
  });

  test('layer with no <map-link rel="legend"> renders plain text (no anchor)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await openLayerControl(page);

    const nameSpan = rowNameSpan(page, 'Plain layer');
    await expect(nameSpan).toHaveText('Plain layer');
    await expect(nameSpan.locator('a')).toHaveCount(0);
  });

  test('unsafe href (javascript:) is sanitized: no anchor, plain-text fallback', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await openLayerControl(page);

    const nameSpan = rowNameSpan(page, 'Unsafe legend');
    // Row renders as plain text — the sanitizer rejected the href.
    await expect(nameSpan).toHaveText('Unsafe legend');
    await expect(nameSpan.locator('a')).toHaveCount(0);
    // Belt-and-braces: no anchor anywhere in the row carries the
    // rejected href. Guards against a future regression that
    // renders the anchor but swaps in a safe default URL.
    const rowAnchors = page.locator(
      'mapml-viewer .mapml-layer-control fieldset.mapml-layer-item a[href^="javascript:"]'
    );
    await expect(rowAnchors).toHaveCount(0);
  });
});
