import { expect, test, type Page } from './hermetic-test';

/**
 * What stays of MapML-MapLibre's locale tests. The locales themselves (en
 * and fr built in from mapml-extension, `:lang()` resolution, `<map-options>`,
 * English as the default whatever the browser's language) and where their
 * strings appear are tested for every implementation by mapml-test's
 * mapml-viewer/localization.test.js. What remains here is particular to
 * MapML-MapLibre:
 *
 *   1. `M.options` holds `locale`, `localeEn` and `localeFr`, the latter two
 *      frozen.
 *   2. The user-location dot is a tab stop after the map canvas.
 *
 * Fixture: `demo/i18n.html` — 2 viewers, `lang="en"|"fr"`.
 */

test.describe('locale — M globals', () => {
  test('M.options exposes locale + the English and French bundles, frozen', async ({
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
        localeFrFrozen: Object.isFrozen(opts.localeFr)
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
        'localeFr'
      ].sort()
    );
    expect(shape.localeIsPlainObject).toBe(true);
    expect(shape.localeEnFrozen).toBe(true);
    expect(shape.localeFrFrozen).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Geolocate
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
