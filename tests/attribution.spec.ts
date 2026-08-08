import { expect, test, type Page } from '@playwright/test';

/**
 * Attribution control — always present, always carries the Maps for HTML
 * Community Group prefix, regardless of the `controls` attribute or any
 * `controlslist` token. Ports the upstream `toggleableAttributionControl:
 * true` policy from MapML.js's `AttributionButton.js`.
 */

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

async function openAttribution(page: Page): Promise<void> {
  // Force the compact <details> open — clicking the container is unreliable
  // because MapLibre's summary button intercepts clicks and toggles via its
  // own class-based open state. Setting `open` directly is idempotent.
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer');
    const details = v?.shadowRoot?.querySelector<HTMLDetailsElement>('.maplibregl-ctrl-attrib');
    if (details) {
      details.open = true;
      details.classList.add('maplibregl-compact-show');
    }
  });
}

test.describe('sacred attribution', () => {
  test('installed when the viewer has NO `controls` attribute', async ({ page }) => {
    await page.goto('/demo/no-controls.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    // No optional controls should be present (proves controls really is off).
    await expect(viewer.locator('.maplibregl-ctrl-zoom-in')).toHaveCount(0);
    await expect(viewer.locator('.mapml-reload-button')).toHaveCount(0);
    await expect(viewer.locator('.mapml-layer-control')).toHaveCount(0);

    // Attribution IS present.
    const attrib = viewer.locator('.maplibregl-ctrl-attrib');
    await expect(attrib).toBeVisible();
    // ARIA shape matches MapML.js.
    await expect(attrib).toHaveAttribute('role', 'group');
    await expect(attrib).toHaveAttribute('aria-label', 'Map data attribution');
  });

  test('carries the Maps for HTML Community Group prefix', async ({ page }) => {
    await page.goto('/demo/no-controls.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    // Open the compact popover so its child links become visible.
    await openAttribution(page);

    const link = viewer.locator(
      '.maplibregl-ctrl-attrib a[href="https://www.w3.org/community/maps4html/"]'
    );
    await expect(link).toBeVisible();
    await expect(link).toHaveText('Maps for HTML Community Group');

    // The W3C-CG badge is inlined as an <img> next to the link.
    const img = viewer.locator(
      '.maplibregl-ctrl-attrib img[alt="W3C Community and Business Groups logo"]'
    );
    await expect(img).toHaveCount(1);

    // The image must have kept its `src` (MapLibre's DOM.sanitize would
    // otherwise strip data: URLs and render a broken image).
    const src = await img.getAttribute('src');
    expect(src).toMatch(/^data:image\//);
    // And it must actually decode: naturalWidth > 0 means the browser
    // parsed the ICO bytes; broken images report 0.
    const decoded = await img.evaluate(
      (el: HTMLImageElement) => el.complete && el.naturalWidth > 0
    );
    expect(decoded).toBe(true);
  });

  test('Maps4HTML prefix is left-most in the popover', async ({ page }) => {
    // no-controls.html declares a `<map-link rel="license">` on its OSM
    // layer, so the popover has (a) our prefix and (b) an OSM license
    // link. The prefix must come first.
    await page.goto('/demo/no-controls.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');
    await openAttribution(page);

    const inner = viewer.locator('.maplibregl-ctrl-attrib .maplibregl-ctrl-attrib-inner');
    const html = await inner.innerHTML();

    const iPrefix = html.indexOf('maps4html');
    const iOsm = html.indexOf('openstreetmap.org/copyright');
    expect(iPrefix).toBeGreaterThanOrEqual(0);
    expect(iOsm).toBeGreaterThanOrEqual(0);
    expect(iPrefix).toBeLessThan(iOsm);
  });

  test('layer attributions render in DOM order after the prefix', async ({ page }) => {
    await page.goto('/demo/attribution-order.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');
    await openAttribution(page);

    const inner = viewer.locator('.maplibregl-ctrl-attrib .maplibregl-ctrl-attrib-inner');
    // Wait for both sources to have registered their attribution.
    await expect(inner).toContainText('Layer One provider');
    await expect(inner).toContainText('Layer Two provider');

    const html = await inner.innerHTML();
    const iPrefix = html.indexOf('maps4html');
    const iOne = html.indexOf('layer-one-license');
    const iTwo = html.indexOf('layer-two-license');
    expect(iPrefix).toBeLessThan(iOne);
    expect(iOne).toBeLessThan(iTwo);
  });

  test('survives removing the `controls` attribute at runtime', async ({ page }) => {
    await page.goto('/demo/controls-list.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    // Baseline: attribution present alongside the other controls.
    await expect(viewer.locator('.maplibregl-ctrl-attrib')).toHaveCount(1);
    await expect(viewer.locator('.maplibregl-ctrl-zoom-in')).toHaveCount(1);

    // Toggle controls off. Other controls disappear; attribution stays.
    await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.removeAttribute('controls')
    );
    await page.waitForTimeout(50);
    await expect(viewer.locator('.maplibregl-ctrl-zoom-in')).toHaveCount(0);
    await expect(viewer.locator('.mapml-reload-button')).toHaveCount(0);
    await expect(viewer.locator('.mapml-layer-control')).toHaveCount(0);
    await expect(viewer.locator('.maplibregl-ctrl-attrib')).toHaveCount(1);
  });

  test('is not affected by any controlslist token', async ({ page }) => {
    await page.goto('/demo/controls-list.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    // Set every subtractive token — attribution must still be there.
    await page.evaluate(() =>
      document
        .querySelector('mapml-viewer')!
        .setAttribute('controlslist', 'noreload nofullscreen nozoom nolayer noscale')
    );
    await page.waitForTimeout(50);

    await expect(viewer.locator('.maplibregl-ctrl-attrib')).toHaveCount(1);
    await expect(viewer.locator('.maplibregl-ctrl-attrib a[href*="maps4html"]')).toHaveCount(1);
  });
});
