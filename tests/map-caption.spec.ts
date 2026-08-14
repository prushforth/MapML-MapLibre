import { expect, test, type Page } from '@playwright/test';

/**
 * `<map-caption>` — mirrors the first caption's `textContent` onto the
 * viewer's `aria-label` so screen readers name the interactive map
 * region. Ports MapML.js's
 * `../MapML.js/test/e2e/mapml-viewer/mapml-viewerCaption.test.js`,
 * adapted to OSMTILE (the CBMTILE projection used upstream isn't
 * supported in v1 of the port; the caption behaviour is projection-
 * agnostic).
 */

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

/**
 * Wait until the mutation observer on the viewer has processed a
 * caption edit and produced an aria-label that matches `expected`.
 * MutationObserver callbacks are microtasks, so a raw
 * `getAttribute` right after a DOM edit can race the observer.
 */
async function expectAriaLabel(page: Page, expected: string | null): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.querySelector('mapml-viewer')!.getAttribute('aria-label')
      )
    )
    .toBe(expected);
}

test.describe('map-caption', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/demo/map-caption.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
  });

  test('viewer aria-label mirrors the first map-caption on load', async ({ page }) => {
    await expectAriaLabel(page, 'This is a test for mapml-viewer');
  });

  test('editing the first map-caption updates aria-label', async ({ page }) => {
    await page.evaluate(() => {
      document.querySelector('map-caption')!.innerHTML = 'Testing 1';
    });
    await expectAriaLabel(page, 'Testing 1');
  });

  test('editing a non-first map-caption does not change aria-label', async ({ page }) => {
    // Baseline: first caption is "This is a test for mapml-viewer".
    await expectAriaLabel(page, 'This is a test for mapml-viewer');
    await page.evaluate(() => {
      document.getElementById('test2')!.innerHTML = 'Testing 2';
    });
    // Give the observer a chance to (incorrectly) fire before asserting.
    await page.waitForTimeout(50);
    await expectAriaLabel(page, 'This is a test for mapml-viewer');
  });

  test('removing a non-first map-caption does not remove aria-label', async ({ page }) => {
    await expectAriaLabel(page, 'This is a test for mapml-viewer');
    await page.evaluate(() => document.getElementById('test3')!.remove());
    await page.waitForTimeout(50);
    await expectAriaLabel(page, 'This is a test for mapml-viewer');
  });

  test('removing the tracked first map-caption removes aria-label', async ({ page }) => {
    await expectAriaLabel(page, 'This is a test for mapml-viewer');
    await page.evaluate(() => document.querySelector('map-caption')!.remove());
    await expectAriaLabel(page, null);
  });

  test('nested map-caption inside <map-layer> does not set the layer aria-label', async ({ page }) => {
    const layerAria = await page.evaluate(() =>
      document.querySelector('map-layer')!.getAttribute('aria-label')
    );
    expect(layerAria).toBeNull();
  });

  test('author-supplied aria-label wins over map-caption', async ({ page }) => {
    // Fixture sets aria-label="author-owns-this" on the viewer BEFORE
    // <map-caption> is parsed. The caption text must not clobber it.
    await page.goto('/demo/map-caption-author-label.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await expectAriaLabel(page, 'author-owns-this');
  });
});
