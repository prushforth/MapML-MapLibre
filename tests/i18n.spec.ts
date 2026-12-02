import { expect, test, type Page } from './hermetic-test';

/**
 * MapML-MapLibre's own locale bundles. What every implementation shares
 * (the en/fr/injected locales reaching the context menus, layer control,
 * controls, attribution, geolocate control, popups and shortcuts dialog) is
 * tested by mapml-test's mapml-viewer/localization.test.js. What remains here
 * is particular to MapML-MapLibre:
 *
 *   1. It bundles ja, sv and uk as well as en and fr, all with the same keys.
 *   2. `M.options` exposes each bundle, frozen.
 *   3. A viewer matching `:lang(uk)` picks the bundled Ukrainian locale.
 *   4. A `<map-options>` locale replaces `M.options.locale` and leaves the
 *      English bundle alone.
 *   5. The user-location dot is a tab stop after the map canvas.
 *
 * Fixtures:
 *   - `demo/i18n.html`         — 3 viewers, `lang="en"|"fr"|"uk"`.
 *   - `demo/i18n-options.html` — 1 viewer, `lang="browser-language"`,
 *                                 with `<map-options>` in `<head>`
 *                                 supplying a bespoke locale.
 */

/** Each viewer's (by data-testid) cmBack, from its bundle. */
const EXPECTED = {
  english: { cmBack: 'Back' },
  french: { cmBack: 'Retour' },
  ukrainian: { cmBack: 'Повернутися назад' }
} as const;

const LANGUAGES = ['english', 'french', 'ukrainian'] as const;

// ---------------------------------------------------------------------------
// Invariants & M globals
// ---------------------------------------------------------------------------

test.describe('locale — invariants and M globals', () => {
  test('every bundled locale exposes the same keys as English', async ({ page }) => {
    await page.goto('/demo/i18n.html', { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => (window as unknown as { M?: { options: unknown } }).M !== undefined
    );

    const result = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const opts = (window as any).M.options;
      return {
        enKeys: Object.keys(opts.localeEn).sort(),
        localeFr: Object.keys(opts.localeFr).sort(),
        localeJa: Object.keys(opts.localeJa).sort(),
        localeSv: Object.keys(opts.localeSv).sort(),
        localeUk: Object.keys(opts.localeUk).sort()
      };
    });

    expect(result.localeFr, 'localeFr keys').toEqual(result.enKeys);
    expect(result.localeJa, 'localeJa keys').toEqual(result.enKeys);
    expect(result.localeSv, 'localeSv keys').toEqual(result.enKeys);
    expect(result.localeUk, 'localeUk keys').toEqual(result.enKeys);
  });

  test('M.options exposes locale + one bundle per language and freezes the bundles', async ({
    page
  }) => {
    await page.goto('/demo/i18n.html', { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => (window as unknown as { M?: { options: unknown } }).M !== undefined
    );

    const shape = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const opts = (window as any).M.options;
      return {
        keys: Object.keys(opts).sort(),
        localeIsPlainObject:
          typeof opts.locale === 'object' && typeof opts.locale.cmBack === 'string',
        localeEnFrozen: Object.isFrozen(opts.localeEn),
        localeFrFrozen: Object.isFrozen(opts.localeFr),
        localeUkFrozen: Object.isFrozen(opts.localeUk)
      };
    });

    expect(shape.keys).toEqual(
      [
        'announceMovement',
        'defaultExtCoor',
        'defaultLocCoor',
        'featureIndexOverlayOption',
        'locale',
        'localeEn',
        'localeFr',
        'localeJa',
        'localeSv',
        'localeUk'
      ].sort()
    );
    expect(shape.localeIsPlainObject).toBe(true);
    expect(shape.localeEnFrozen).toBe(true);
    expect(shape.localeFrFrozen).toBe(true);
    expect(shape.localeUkFrozen).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Per-viewer resolution
// ---------------------------------------------------------------------------

test.describe('locale — per-viewer :lang() resolution', () => {
  test('each viewer picks the bundle matching its lang attribute', async ({ page }) => {
    await page.goto('/demo/i18n.html', { waitUntil: 'networkidle' });
    for (const lang of LANGUAGES) {
      const viewer = page.getByTestId(lang);
      const active = await viewer.evaluate((el) => {
        const v = el as unknown as { locale: Record<string, string> };
        return v.locale.cmBack;
      });
      expect(active, `${lang} → cmBack`).toBe(EXPECTED[lang].cmBack);
    }
  });
});

// ---------------------------------------------------------------------------
// Geolocate (MapML.js Test 6)
// ---------------------------------------------------------------------------

test.describe('locale — geolocate control', () => {
  test.use({
    geolocation: { latitude: 45, longitude: -75 },
    permissions: ['geolocation']
  });

  test('user-location dot is the next tab stop after the map canvas', async ({ page }) => {
    // MapML.js authors expect the user-location marker to sit in the
    // tab order between the map canvas and the top-left controls
    // (a Leaflet Marker `keyboard: true` default, matched here
    // manually because MapLibre's marker isn't focusable). This test
    // only covers focus ordering; the localised label content is
    // covered by the per-language tests above. English fixture only.
    await page.goto('/demo/i18n.html', { waitUntil: 'networkidle' });
    await enableGeolocation(page);
    const viewer = page.getByTestId('english');
    const btn = viewer.locator('button.maplibregl-ctrl-geolocate');
    await btn.waitFor();

    // Install a dot + activate tracking (same simulation as above).
    await viewer.evaluate((el) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const map = (el as any).renderer.map;
      const container = map.getContainer() as HTMLElement;
      const dot = document.createElement('div');
      dot.className = 'maplibregl-user-location-dot';
      (map.getCanvasContainer() as HTMLElement).appendChild(dot);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ctl = (map._controls as any[]).find(
        (c) => c && c.constructor && c.constructor.name === 'MapmlGeolocateControl'
      );
      ctl.fire({ type: 'geolocate', coords: { longitude: -75, latitude: 45 } });
      const geoBtn = container.querySelector<HTMLButtonElement>(
        'button.maplibregl-ctrl-geolocate'
      )!;
      geoBtn.classList.add('maplibregl-ctrl-geolocate-active');
    });

    // Focus the canvas, then Tab. Focus should land on the dot.
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.focus();
    await page.keyboard.press('Tab');

    const focusedClass = await viewer.evaluate((el) => {
      const shadow = el.shadowRoot as ShadowRoot;
      // Walk into nested shadow roots for correctness.
      let active: Element | null = shadow.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return active?.className ?? null;
    });
    expect(focusedClass).toContain('maplibregl-user-location-dot');
  });
});

/**
 * Flip `controlslist="geolocation"` on every viewer on the current
 * page, then wait until each one's geolocate button has appeared in
 * the shadow root (MapLibre's `_finishSetupUI` is async).
 */
async function enableGeolocation(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelectorAll('mapml-viewer').forEach((v) => {
      v.setAttribute('controlslist', 'geolocation');
    });
  });
  await page.waitForFunction(() => {
    const viewers = document.querySelectorAll('mapml-viewer');
    for (const v of Array.from(viewers)) {
      const btn = v.shadowRoot?.querySelector('button.maplibregl-ctrl-geolocate');
      if (!btn) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// <map-options> runtime override (MapML.js Test 1)
// ---------------------------------------------------------------------------

test.describe('locale — <map-options> runtime override', () => {
  test('injected locale replaces M.options.locale before viewers connect', async ({ page }) => {
    await page.goto('/demo/i18n-options.html', { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => (window as unknown as { M?: { options: unknown } }).M !== undefined
    );

    const injected = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const opts = (window as any).M.options;
      return {
        cmBack: opts.locale.cmBack,
        lcOpacity: opts.locale.lcOpacity,
        // The frozen English bundle must NOT be affected — same
        // guarantee MapML.js gets from its early deep-copy in
        // GlobalM.js.
        englishStillOriginal: opts.localeEn.cmBack
      };
    });
    expect(injected.cmBack).toBe('ZZ_Back');
    expect(injected.lcOpacity).toBe('ZZ_Opacity');
    expect(injected.englishStillOriginal).toBe('Back');
  });
});
