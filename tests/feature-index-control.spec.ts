import { expect, test, type Page } from './hermetic-test';

/**
 * `controlslist="featureindex"` — the top-right megaphone toggle button
 * for the feature-index accessibility overlay, plus the overlay wiring it
 * drives via the viewer's public `featureIndex` property.
 *
 * The control itself (token gating, placement, label, aria-pressed, the
 * featureindex attribute / property, the user preference) is tested in
 * mapml-test core/featureIndexControl.test.js, and what the overlay lists
 * and how its number keys open and switch popups in
 * core/featureIndexOverlayResults.test.js. What remains here is the list
 * following a programmatic camera move, and how number-key popups are
 * dismissed.
 */

const FIXTURE = '/demo/feature-index-control.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.locator('mapml-viewer .mapml-feature-index-button button').waitFor();
}

function indexButton(page: Page) {
  return page.locator('mapml-viewer .mapml-feature-index-button button');
}

/** Whether the reticle box exists and is currently hidden (overlay off). */
function boxHidden(page: Page): Promise<boolean | null> {
  return page.evaluate(() => {
    const viewer = document.querySelector('mapml-viewer') as HTMLElement | null;
    const box = viewer?.shadowRoot?.querySelector('.mapml-feature-index-box');
    return box ? box.hasAttribute('hidden') : null;
  });
}

test.describe('controlslist="featureindex" control', () => {
  test('a programmatic camera move registers features without a mouse nudge', async ({
    page
  }) => {
    await gotoFixture(page);
    await page.locator('mapml-viewer .mapml-feature-focus-proxy').first().waitFor();

    const outputText = (): Promise<string> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as HTMLElement;
        return (
          v.shadowRoot!.querySelector('.mapml-feature-index-content')?.textContent ??
          ''
        );
      });

    // Jump the camera far from every feature, then enable the overlay:
    // nothing overlaps the reticle, so it reads "No features found".
    await page.evaluate(() => {
      (document.querySelector('mapml-viewer') as unknown as {
        zoomTo(lat: number, lon: number, zoom: number): void;
      }).zoomTo(0, 0, 13);
    });
    await indexButton(page).click();
    await expect.poll(outputText).toContain('No features found');

    // Jump back onto the features programmatically. No pointer events are
    // dispatched — the overlay must re-register the now-inbound features
    // off the host's own refresh (the bug: it only updated on a manual
    // mouse-driven `moveend`).
    await page.evaluate(() => {
      (document.querySelector('mapml-viewer') as unknown as {
        zoomTo(lat: number, lon: number, zoom: number): void;
      }).zoomTo(45.4215, -75.6972, 13);
    });
    await expect.poll(outputText).toContain('Parliament Hill');
    expect(await outputText()).not.toContain('No features found');
  });

  test('switching to a popup-less feature dismisses the open popup and focuses the feature', async ({
    page
  }) => {
    await gotoFixture(page);
    await page.locator('mapml-viewer .mapml-feature-focus-proxy').first().waitFor();
    await indexButton(page).click();
    expect(await boxHidden(page)).toBe(false);

    const keyFor = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const rows = v.shadowRoot!.querySelectorAll(
        '.mapml-feature-index-content > span[data-index]'
      );
      const map: Record<string, string> = {};
      rows.forEach((row) => {
        const key = row.querySelector('kbd')?.textContent ?? '';
        const label = (row.textContent ?? '')
          .replace(key, '')
          .replace(/,\s*$/, '')
          .trim();
        if (label) map[label] = key;
      });
      return map;
    });
    // Parliament Hill carries a popup; National Gallery of Canada does not.
    const popupKey = keyFor['Parliament Hill'];
    const noPopupKey = keyFor['National Gallery of Canada'];
    expect(popupKey).toBeTruthy();
    expect(noPopupKey).toBeTruthy();

    const popupOpen = (): Promise<boolean> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as HTMLElement;
        return !!v.shadowRoot!.querySelector('.mapml-feature-content-popup');
      });

    // Open the popup-bearing feature: popup shows, reticle hides.
    await page.locator('mapml-viewer canvas.maplibregl-canvas').focus();
    await page.keyboard.press(popupKey!);
    await expect.poll(popupOpen).toBe(true);
    expect(await boxHidden(page)).toBe(true);

    // Activate the popup-less feature while the popup holds focus: the
    // stale popup must be dismissed (the bug was it lingered, and Escape
    // could no longer reach it) and the feature focused. As in MapML.js,
    // the reticle stays hidden while a feature, not the map, has focus.
    await page.keyboard.press(noPopupKey!);
    await expect.poll(popupOpen).toBe(false);
    await expect(
      page.locator('mapml-viewer .mapml-feature-focus-proxy:focus')
    ).toHaveCount(1);
    expect(await boxHidden(page)).toBe(true);
  });

  test('Escape dismisses a popup opened by switching features', async ({ page }) => {
    await gotoFixture(page);
    await page.locator('mapml-viewer .mapml-feature-focus-proxy').first().waitFor();
    await indexButton(page).click();
    expect(await boxHidden(page)).toBe(false);

    const keyFor = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const rows = v.shadowRoot!.querySelectorAll(
        '.mapml-feature-index-content > span[data-index]'
      );
      const map: Record<string, string> = {};
      rows.forEach((row) => {
        const key = row.querySelector('kbd')?.textContent ?? '';
        const label = (row.textContent ?? '')
          .replace(key, '')
          .replace(/,\s*$/, '')
          .trim();
        if (label) map[label] = key;
      });
      return map;
    });
    const firstKey = keyFor['Parliament Hill'];
    const secondLabel = ['ByWard Market', 'Rideau Canal'].find((l) => keyFor[l]);
    expect(firstKey).toBeTruthy();
    expect(secondLabel).toBeTruthy();

    const popupOpen = (): Promise<boolean> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as HTMLElement;
        return !!v.shadowRoot!.querySelector('.mapml-feature-content-popup');
      });

    await page.locator('mapml-viewer canvas.maplibregl-canvas').focus();
    await page.keyboard.press(firstKey!);
    await expect.poll(popupOpen).toBe(true);

    // Switch to another popup feature, then Escape — the switched popup's
    // source state must survive the switch so Escape dismisses it, and (as
    // MapML.js does while the overlay is on) focus returns to the map, so
    // the reticle returns.
    await page.keyboard.press(keyFor[secondLabel!]!);
    await expect.poll(popupOpen).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(popupOpen).toBe(false);
    await expect.poll(() => boxHidden(page)).toBe(false);
  });
});
