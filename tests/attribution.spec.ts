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

test.describe('sacred attribution', () => {
  test('installed when the viewer has NO `controls` attribute', async ({ page }) => {
    await page.goto('/demo/no-controls.html');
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
    await page.goto('/demo/no-controls.html');
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    // Open the compact popover so its child links become visible.
    await viewer.locator('.maplibregl-ctrl-attrib').click();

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
  });

  test('survives removing the `controls` attribute at runtime', async ({ page }) => {
    await page.goto('/demo/controls-list.html');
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
    await page.goto('/demo/controls-list.html');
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
