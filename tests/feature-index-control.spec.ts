import { expect, test, type Page } from '@playwright/test';

/**
 * `controlslist="featureindex"` — the top-right megaphone toggle button
 * for the feature-index accessibility overlay.
 *
 * The overlay itself (reticle + numbered results) is not yet wired to
 * this control, so this spec only covers the *button*: that it installs
 * only when opted in, sits below the static control in the top-right
 * well, carries the localized label, and toggles its `aria-pressed`
 * state on click.
 */

const FIXTURE = '/demo/feature-index-control.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE);
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.locator('mapml-viewer .mapml-feature-index-button button').waitFor();
}

function indexButton(page: Page) {
  return page.locator('mapml-viewer .mapml-feature-index-button button');
}

test.describe('controlslist="featureindex" control', () => {
  test('is not installed without the token', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.evaluate(() => {
      document.querySelector('mapml-viewer')!.setAttribute('controlslist', 'view');
    });
    await expect(
      page.locator('mapml-viewer .mapml-feature-index-button')
    ).toHaveCount(0);
    // The view control *is* present, proving reinstall happened.
    await expect(page.locator('mapml-viewer .mapml-view-button')).toHaveCount(1);
  });

  test('carries the localized label and toggles aria-pressed on click', async ({
    page
  }) => {
    await gotoFixture(page);

    await expect(indexButton(page)).toHaveAttribute('aria-label', 'Feature index');
    await expect(indexButton(page)).toHaveAttribute('aria-pressed', 'false');

    await indexButton(page).click();
    await expect(indexButton(page)).toHaveAttribute('aria-pressed', 'true');

    await indexButton(page).click();
    await expect(indexButton(page)).toHaveAttribute('aria-pressed', 'false');
  });

  test('installs in the top-right well below the static control', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.evaluate(() => {
      document
        .querySelector('mapml-viewer')!
        .setAttribute('controlslist', 'static featureindex');
    });
    const topRight = page.locator('mapml-viewer .maplibregl-ctrl-top-right');
    await topRight.locator('.mapml-feature-index-button button').waitFor();

    const order = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      const well = viewer.shadowRoot!.querySelector('.maplibregl-ctrl-top-right')!;
      const stat = well.querySelector('.mapml-static-button');
      const findex = well.querySelector('.mapml-feature-index-button');
      const children = Array.from(well.children);
      return {
        staticIndex: stat ? children.indexOf(stat) : -1,
        featureIndex: findex ? children.indexOf(findex) : -1
      };
    });
    expect(order.staticIndex).toBeGreaterThanOrEqual(0);
    expect(order.featureIndex).toBeGreaterThan(order.staticIndex);
  });
});
