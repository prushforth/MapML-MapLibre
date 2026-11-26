import { expect, test, type Page } from './hermetic-test';

/**
 * `controlslist="static"` — the top-right toggle button that flips the
 * viewer's `static` attribute.
 *
 * The underlying `static` attribute behaviour (handler + zoom-button
 * disabling) is covered by mapml-test's
 * `test/e2e/mapml-viewer/staticAttribute.test.js`; this spec covers
 * the *control*: that it installs only when opted in, sits below the view
 * control in the top-right well, and drives / reflects the attribute.
 */

const FIXTURE = '/demo/static-control.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.locator('mapml-viewer .mapml-static-button button').waitFor();
}

function staticButton(page: Page) {
  return page.locator('mapml-viewer .mapml-static-button button');
}

async function isStatic(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    document.querySelector('mapml-viewer')!.hasAttribute('static')
  );
}

async function dragPanEnabled(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const viewer = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: import('maplibre-gl').Map };
    };
    return viewer.renderer.map.dragPan.isEnabled();
  });
}

test.describe('controlslist="static" control', () => {
  test('is hidden without the token', async ({ page }) => {
    await page.goto('/demo/static-control.html', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.evaluate(() => {
      document
        .querySelector('mapml-viewer')!
        .setAttribute('controlslist', 'view');
    });
    await expect(page.locator('mapml-viewer .mapml-static-button')).toBeHidden();
    // The view control *is* shown, proving the new token list was applied.
    await expect(page.locator('mapml-viewer .mapml-view-button')).toBeVisible();
  });

  test('clicking the button toggles the static attribute and interaction', async ({
    page
  }) => {
    await gotoFixture(page);

    expect(await isStatic(page)).toBe(false);
    expect(await dragPanEnabled(page)).toBe(true);

    await staticButton(page).click();

    expect(await isStatic(page)).toBe(true);
    expect(await dragPanEnabled(page)).toBe(false);
    await expect(staticButton(page)).toHaveAttribute('aria-pressed', 'true');

    await staticButton(page).click();

    expect(await isStatic(page)).toBe(false);
    expect(await dragPanEnabled(page)).toBe(true);
    await expect(staticButton(page)).toHaveAttribute('aria-pressed', 'false');
  });

  test('button pressed state reflects programmatic attribute changes', async ({
    page
  }) => {
    await gotoFixture(page);

    await expect(staticButton(page)).toHaveAttribute('aria-pressed', 'false');

    await page.evaluate(() => {
      (document.querySelector('mapml-viewer') as unknown as { static: boolean }).static =
        true;
    });

    await expect(staticButton(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test('installs in the top-right well below the view control', async ({ page }) => {
    await page.goto('/demo/static-control.html', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.evaluate(() => {
      document
        .querySelector('mapml-viewer')!
        .setAttribute('controlslist', 'view static');
    });
    const topRight = page.locator('mapml-viewer .maplibregl-ctrl-top-right');
    await topRight.locator('.mapml-static-button button').waitFor();

    const order = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      const well = viewer.shadowRoot!.querySelector('.maplibregl-ctrl-top-right')!;
      const view = well.querySelector('.mapml-view-button');
      const stat = well.querySelector('.mapml-static-button');
      const children = Array.from(well.children);
      return {
        viewIndex: view ? children.indexOf(view) : -1,
        staticIndex: stat ? children.indexOf(stat) : -1
      };
    });
    expect(order.viewIndex).toBeGreaterThanOrEqual(0);
    expect(order.staticIndex).toBeGreaterThan(order.viewIndex);
  });
});
