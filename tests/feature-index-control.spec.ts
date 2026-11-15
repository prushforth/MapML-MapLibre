import { expect, test, type Page } from './hermetic-test';

/**
 * `controlslist="featureindex"` — the top-right megaphone toggle button
 * for the feature-index accessibility overlay, plus the overlay wiring it
 * drives via the viewer's public `featureIndex` property.
 *
 * The control itself (token gating, placement, label, aria-pressed, the
 * featureindex attribute / property, the user preference) is tested in
 * mapml-test core/featureIndexControl.test.js. What remains here is what
 * the overlay lists and how its number keys work, which belongs to
 * mapml-test core/featureIndexOverlayResults.test.js.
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
  test('lists the inline features overlapping the reticle', async ({ page }) => {
    await gotoFixture(page);
    // Wait for the layer's features to populate the focus index.
    await page.locator('mapml-viewer .mapml-feature-focus-proxy').first().waitFor();

    await indexButton(page).click();
    expect(await boxHidden(page)).toBe(false);

    // The aria-live output enumerates captions of features whose bbox
    // overlaps the centre reticle, each prefixed by a numbered <kbd>.
    const output = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const content = v.shadowRoot!.querySelector('.mapml-feature-index-content');
      return {
        text: content?.textContent ?? '',
        firstKey: content?.querySelector('kbd')?.textContent ?? ''
      };
    });
    expect(output.text).toContain('Parliament Hill');
    expect(output.text).not.toContain('No features found');
    expect(output.firstKey).toBe('1');
  });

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

  test('number keys open + switch feature popups while the reticle hides behind them', async ({
    page
  }) => {
    await gotoFixture(page);
    await page.locator('mapml-viewer .mapml-feature-focus-proxy').first().waitFor();
    await indexButton(page).click();
    expect(await boxHidden(page)).toBe(false);

    // Map each listed caption to its number key so we can drive two
    // popup-bearing features (Parliament Hill / ByWard Market / Rideau
    // Canal all carry <map-properties>) without hard-coding sort order.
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

    const popupText = (): Promise<string | null> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as HTMLElement;
        const p = v.shadowRoot!.querySelector('.mapml-feature-content-popup');
        return p ? (p.textContent ?? '') : null;
      });

    // Focus the map, press the first feature's key → its popup opens and
    // the reticle hides behind it.
    await page.locator('mapml-viewer canvas.maplibregl-canvas').focus();
    await page.keyboard.press(firstKey!);
    await expect.poll(popupText).toContain('Parliament Hill');
    expect(await boxHidden(page)).toBe(true);

    // The popup now holds focus. Pressing another feature's key must still
    // reach the overlay's number-key handler (it listens on the map
    // container, so the event bubbles up from the popup) and switch the
    // popup — the reticle stays hidden throughout.
    await page.keyboard.press(keyFor[secondLabel!]!);
    await expect.poll(popupText).toContain(secondLabel!);
    expect(await boxHidden(page)).toBe(true);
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
