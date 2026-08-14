import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * `<map-link rel="style" | "self style" | "style self">` port
 * — the layer-control alternate-style radio group.
 *
 * Behaviour under test:
 *   1. A `<map-layer src>` whose fetched MapML doc contains multiple
 *      style-relation links surfaces them as a `<details
 *      class="mapml-layer-item-style mapml-control-layers">` inside
 *      the layer's settings panel.
 *   2. Exactly one radio starts checked — the `rel="self style"` (or
 *      `rel="style self"`) link, marking the currently-loaded doc.
 *   3. Clicking an alternate radio dispatches `changestyle` on the
 *      owning `<map-layer>`, which rewrites its `src` attribute and
 *      re-fetches. The new doc's own `self style` radio then
 *      becomes the checked one.
 *   4. A `<map-layer>` whose fetched doc has fewer than two style
 *      links does NOT emit the details block (matches MapML.js's
 *      `getAlternateStyles` short-circuit).
 *
 * Fixture: [demo/map-link-style.html](../demo/map-link-style.html).
 * Data:    [demo/data/style-light.mapml](../demo/data/style-light.mapml),
 *          [demo/data/style-dark.mapml](../demo/data/style-dark.mapml).
 */

const FIXTURE = '/demo/map-link-style.html';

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
 * has grafted, matching the `remote-layer.spec.ts` helper.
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

/**
 * Open the layer control drawer + this layer's settings panel so
 * the alternate-style details is in the DOM tree we assert on.
 */
async function openLayerSettings(page: Page): Promise<void> {
  const viewer = page.locator('mapml-viewer');
  const control = viewer.locator('.mapml-layer-control');
  await control.hover();
  const item = control.locator('fieldset.mapml-layer-item').first();
  const settingsBtn = item.locator(
    ':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control'
  );
  // Idempotent: if the settings drawer is already open, aria-expanded
  // is 'true' — skip the click so a second call in the same test
  // (e.g. after a re-fetch collapses/rebuilds) doesn't toggle it shut.
  const expanded = await settingsBtn.getAttribute('aria-expanded');
  if (expanded !== 'true') {
    await settingsBtn.click();
  }
  // Expand the alternate-style `<details>` so the radios are
  // rendered visible (and clickable). No-op when the details is
  // absent — the "single style link" test asserts that case.
  const styleDetails = item.locator(
    '.mapml-layer-item-style.mapml-control-layers'
  );
  if ((await styleDetails.count()) > 0) {
    await styleDetails.evaluate((el) => {
      (el as HTMLDetailsElement).open = true;
    });
  }
}

test.describe('<map-link rel="style"> — alternate stylesheet radio group', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
    await page.route('**/cartodb-basemaps-*/dark_all/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
  });

  test('renders a labelled radio group when the fetched doc advertises two styles', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'style-layer');
    await openLayerSettings(page);

    const viewer = page.locator('mapml-viewer');
    const styleDetails = viewer.locator(
      '.mapml-layer-item-settings .mapml-layer-item-style.mapml-control-layers'
    );
    await expect(styleDetails).toHaveCount(1);
    await expect(styleDetails.locator('summary')).toHaveText('Style');

    // Two radios, one labelled Light, one Dark.
    const radios = styleDetails.locator('input[type="radio"]');
    await expect(radios).toHaveCount(2);
    const labels = await styleDetails.locator('label').allTextContents();
    expect(labels).toEqual(['Light', 'Dark']);

    // Both radios share a name attribute so they radio-group.
    const names = await radios.evaluateAll((els) =>
      (els as HTMLInputElement[]).map((el) => el.name)
    );
    expect(new Set(names).size).toBe(1);
  });

  test('the "self style" link is the initially-checked radio', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'style-layer');
    await openLayerSettings(page);

    const viewer = page.locator('mapml-viewer');
    const checkedLabel = await viewer
      .locator(
        '.mapml-layer-item-style input[type="radio"]:checked + label'
      )
      .textContent();
    expect(checkedLabel?.trim()).toBe('Light');
  });

  test('clicking the alternate radio dispatches changestyle and rewrites src', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'style-layer');
    await openLayerSettings(page);

    // Capture the initial src for the delta assertion.
    const before = await page.evaluate(() =>
      (document.querySelector(
        '[data-testid="style-layer"]'
      ) as HTMLElement)!.getAttribute('src')
    );
    expect(before).toContain('style-light.mapml');

    // Click the "Dark" radio. The click handler dispatches
    // `changestyle`; the layer's listener sets `src` synchronously,
    // then the async re-fetch runs.
    const viewer = page.locator('mapml-viewer');
    await viewer
      .locator('.mapml-layer-item-style input[type="radio"]')
      .nth(1)
      .click();

    // `src` should flip immediately.
    const after = await page.evaluate(() =>
      (document.querySelector(
        '[data-testid="style-layer"]'
      ) as HTMLElement)!.getAttribute('src')
    );
    expect(after).toContain('style-dark.mapml');

    // Wait for the re-fetch to graft the dark doc; then the "Dark"
    // radio should be the checked one.
    await page.waitForFunction(() => {
      const layer = document.querySelector(
        '[data-testid="style-layer"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot };
      const selfStyle = layer.shadowRoot?.querySelector(
        'map-link[rel="self style"], map-link[rel="style self"]'
      );
      return selfStyle?.getAttribute('title') === 'Dark';
    });
    // Re-open settings (the rebuild may have collapsed the drawer).
    // `openLayerSettings` opens the layer control if closed and the
    // settings drawer if closed, so this is idempotent.
    await openLayerSettings(page);
    const checkedLabel = await viewer
      .locator(
        '.mapml-layer-item-style input[type="radio"]:checked + label'
      )
      .textContent();
    expect(checkedLabel?.trim()).toBe('Dark');
  });

  test('does not emit the details block when only one style link is present', async ({
    page
  }) => {
    // Serve a variant of style-light with the alternate stripped.
    await page.route('**/data/style-light.mapml', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: `<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Solo style</map-title>
    <map-meta name="projection" content="OSMTILE"></map-meta>
    <map-meta name="zoom" content="min=0,max=18"></map-meta>
    <map-link rel="self style" href="style-light.mapml" title="Only"></map-link>
  </map-head>
  <map-body>
    <map-extent units="OSMTILE" checked="checked">
      <map-input name="z" type="zoom" min="0" max="18"></map-input>
      <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
      <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
      <map-link rel="tile" type="image/png" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"></map-link>
    </map-extent>
  </map-body>
</mapml->`
      })
    );
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await whenLayerReady(page, 'style-layer');
    await openLayerSettings(page);

    const viewer = page.locator('mapml-viewer');
    await expect(
      viewer.locator('.mapml-layer-item-style.mapml-control-layers')
    ).toHaveCount(0);
  });
});
