import { expect, test } from './hermetic-test';

/**
 * `MapmlSearchControl` — localisation only. The search control's
 * behaviour (button state, panel, suggestions, search, navigation, the
 * `mapsuggestions` / `mapsearch` events, several layers, IME input) is
 * tested for every implementation in mapml-test's
 * test/e2e/core/search*.test.js. What stays here is the control's French
 * and Ukrainian strings: MapML.js has no search strings in its locales
 * (it falls back to English literals), so there is no reference
 * behaviour to test the others against yet.
 *
 * Fixture: [demo/search-i18n.html](../demo/search-i18n.html).
 */

test.describe('MapmlSearchControl — localisation', () => {
  test('button title + input placeholder + close-button title come from the viewer\'s locale (en/fr/uk)', async ({
    page
  }) => {
    await page.goto('/demo/search-i18n.html', { waitUntil: 'networkidle' });
    // Wait for all three viewers to have their canvases mounted.
    await page.locator('[data-testid="en"] canvas.maplibregl-canvas').waitFor();
    await page.locator('[data-testid="fr"] canvas.maplibregl-canvas').waitFor();
    await page.locator('[data-testid="uk"] canvas.maplibregl-canvas').waitFor();

    const en = page.locator('[data-testid="en"]');
    const fr = page.locator('[data-testid="fr"]');
    const uk = page.locator('[data-testid="uk"]');

    // English bundle.
    await expect(en.locator('.mapml-search-button')).toHaveAttribute('title', 'Search');
    // French bundle — see src/i18n/_locales/fr/messages.json.
    await expect(fr.locator('.mapml-search-button')).toHaveAttribute('title', 'Rechercher');
    // Ukrainian bundle.
    await expect(uk.locator('.mapml-search-button')).toHaveAttribute('title', 'Пошук');

    // Open each panel and check placeholder / close button.
    for (const [viewer, placeholder, closeTitle] of [
      [en, 'Search\u2026', 'Close search'],
      [fr, 'Rechercher\u2026', 'Fermer la recherche'],
      [uk, 'Пошук\u2026', 'Закрити пошук']
    ] as const) {
      await viewer.locator('.mapml-search-button').click();
      await expect(viewer.locator('.mapml-search-input')).toHaveAttribute(
        'placeholder',
        placeholder
      );
      await expect(viewer.locator('.mapml-search-close')).toHaveAttribute(
        'title',
        closeTitle
      );
    }
  });
});
