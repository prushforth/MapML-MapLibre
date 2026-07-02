import { expect, test, type Page, type Locator } from '@playwright/test';

/**
 * Localization port. Structurally mirrors MapML.js's
 * `test/e2e/mapml-viewer/localization.test.js`, adapted to the
 * MapML-MapLibre control set. Exercises:
 *
 *   1. `Locale`/bundle invariants — every bundled locale (en/fr/ja/sv/uk)
 *      has the same set of keys.
 *   2. `M.options` API — the compatibility singleton exposes each
 *      bundled locale plus a mutable `locale` field.
 *   3. Per-viewer `:lang()` resolution — three viewers on one page
 *      (`lang="en"`/`fr"`/`uk`) each pick a different bundle.
 *   4. Context menu labels track locale.
 *   5. Layer-control fieldset button titles + opacity summary track locale.
 *   6. Top-left MapLibre-native buttons (zoom in / zoom out / fullscreen /
 *      reload) track locale via MapLibre's own `locale` MapOption + our
 *      wrapper controls.
 *   7. Attribution toggle `aria-label` tracks locale.
 *   8. Geolocate control button title tracks locale AND flips between
 *      `btnLocTrackOff` / `btnLocTrackOn` / `btnLocTrackLastKnown` as
 *      the MapLibre state classes change on the button.
 *   9. `<map-options>` runtime override reaches a viewer that uses
 *      `lang="browser-language"` (which falls through the `:lang()`
 *      picker to `M.options.locale`).
 *
 * Fixtures:
 *   - `demo/i18n.html`         — 3 viewers, `lang="en"|"fr"|"uk"`.
 *   - `demo/i18n-options.html` — 1 viewer, `lang="browser-language"`,
 *                                 with `<map-options>` in `<head>`
 *                                 supplying a bespoke locale.
 */

/** Every string we assert against, keyed by data-testid → MapML key. */
const EXPECTED = {
  english: {
    cmBack: 'Back',
    cmForward: 'Forward',
    cmReload: 'Reload',
    cmToggleControls: 'Toggle Controls',
    cmCopyCoords: 'Copy',
    cmPasteLayer: 'Paste',
    cmToggleDebug: 'Toggle Debug Mode',
    btnFullScreen: 'View fullscreen',
    btnZoomIn: 'Zoom in',
    btnZoomOut: 'Zoom out',
    btnAttribution: 'Map data attribution',
    btnLocTrackOff: 'Show my location - location tracking off',
    btnLocTrackOn: 'Show my location - location tracking on',
    btnLocTrackLastKnown: 'Show my location - last known location shown',
    btnMyLocTrackOn: 'My current location, shown on map',
    btnMyLastKnownLocTrackOn: 'My last known location, shown on map',
    lmRemoveLayer: 'Remove Layer',
    lmLayerSettings: 'Layer Settings',
    lmRemoveExtent: 'Remove Sub-layer',
    lmExtentSettings: 'Sub-layer Settings',
    lcOpacity: 'Opacity'
  },
  french: {
    cmBack: 'Retour',
    cmForward: "Vers l'avant",
    cmReload: 'Rechargez',
    cmToggleControls: 'Basculer les contrôles',
    cmCopyCoords: 'Copie',
    cmPasteLayer: 'Coller',
    cmToggleDebug: 'Basculer le mode de débogage',
    btnFullScreen: 'Affichage plein écran',
    btnZoomIn: 'Zoomer',
    btnZoomOut: 'Dézoomer',
    btnAttribution: 'Attribution des données cartographiques',
    btnLocTrackOff: 'Afficher ma position - suivi de la position désactivé',
    btnLocTrackOn: 'Afficher ma position - suivi de la position activé',
    btnLocTrackLastKnown: 'Afficher ma position - dernière position connue affichée',
    btnMyLocTrackOn: 'Ma position actuelle, affichée sur la carte',
    btnMyLastKnownLocTrackOn: 'Ma dernière position connue, indiquée sur la carte',
    lmRemoveLayer: 'Supprimer la couche',
    lmLayerSettings: 'Paramètres de la couche',
    lmRemoveExtent: 'Supprimer la sous-couche',
    lmExtentSettings: 'Paramètres de la sous-couche',
    lcOpacity: 'Opacité'
  },
  ukrainian: {
    cmBack: 'Повернутися назад',
    cmForward: 'Перейти вперед',
    cmReload: 'Перезавантажити',
    cmToggleControls: 'Увімкнути/вимкнути елементи керування',
    cmCopyCoords: 'Копіювати',
    cmPasteLayer: 'Вставити',
    cmToggleDebug: 'Перемкнути на режим діагностики',
    btnFullScreen: 'Повноекранний режим',
    btnZoomIn: 'Збільшити',
    btnZoomOut: 'Зменшити',
    btnAttribution: 'Авторські права',
    btnLocTrackOff:
      'Показувати моє місцезнаходження - відстеження місцезнаходження вимкнено',
    btnLocTrackOn:
      'Показувати моє місцезнаходження - відстеження місцезнаходження увімкнено',
    btnLocTrackLastKnown:
      'Показати моє місцезнаходження - показано останнє відоме місцезнаходження',
    btnMyLocTrackOn: 'Моє поточне місцезнаходження на карті',
    btnMyLastKnownLocTrackOn:
      'Моє останнє відоме місцезнаходження на карті',
    lmRemoveLayer: 'Видалити шар',
    lmLayerSettings: 'Налаштування шару',
    lmRemoveExtent: 'Видалити підшар',
    lmExtentSettings: 'Налаштування підшару',
    lcOpacity: 'Прозорість'
  }
} as const;

const LANGUAGES = ['english', 'french', 'ukrainian'] as const;

const MENU = '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu):not(.mapml-submenu)';

async function rightClick(viewer: Locator): Promise<void> {
  await viewer.locator('canvas.maplibregl-canvas').click({ button: 'right' });
}

// ---------------------------------------------------------------------------
// Invariants & M globals
// ---------------------------------------------------------------------------

test.describe('locale — invariants and M globals', () => {
  test('every bundled locale exposes the same keys as English', async ({ page }) => {
    await page.goto('/demo/i18n.html');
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
    await page.goto('/demo/i18n.html');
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
        'defaultExtCoor',
        'defaultLocCoor',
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
    await page.goto('/demo/i18n.html');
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
// Context menu (MapML.js Test 2)
// ---------------------------------------------------------------------------

test.describe('locale — context menu', () => {
  for (const lang of LANGUAGES) {
    test(`${lang}: context menu items match locale`, async ({ page }) => {
      await page.goto('/demo/i18n.html');
      const viewer = page.getByTestId(lang);
      await viewer.locator('canvas.maplibregl-canvas').waitFor();
      await rightClick(viewer);

      const label = (id: string): Locator =>
        viewer.locator(`${MENU} button[data-id="${id}"] > span:first-child`);

      const e = EXPECTED[lang];
      await expect(label('back')).toHaveText(e.cmBack);
      await expect(label('forward')).toHaveText(e.cmForward);
      await expect(label('reload')).toHaveText(e.cmReload);
      await expect(label('fullscreen')).toHaveText(e.btnFullScreen);
      await expect(label('copy')).toHaveText(e.cmCopyCoords);
      await expect(label('paste')).toHaveText(e.cmPasteLayer);
      await expect(label('toggle-controls')).toHaveText(e.cmToggleControls);
      await expect(label('toggle-debug')).toHaveText(e.cmToggleDebug);
    });
  }
});

// ---------------------------------------------------------------------------
// Layer control (MapML.js Test 3)
// ---------------------------------------------------------------------------

test.describe('locale — layer control', () => {
  for (const lang of LANGUAGES) {
    test(`${lang}: layer + extent titles and opacity summary match locale`, async ({
      page
    }) => {
      await page.goto('/demo/i18n.html');
      const viewer = page.getByTestId(lang);
      const control = viewer.locator('.mapml-layer-control');
      await control.hover();

      const e = EXPECTED[lang];
      const item = control.locator('fieldset.mapml-layer-item').first();

      await expect(
        item.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-remove-control')
      ).toHaveAttribute('title', e.lmRemoveLayer);
      await expect(
        item.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      ).toHaveAttribute('title', e.lmLayerSettings);

      await item
        .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
        .click();

      const layerOpacity = item.locator(
        ':scope > .mapml-layer-item-settings > .mapml-layer-item-opacity > summary'
      );
      await expect(layerOpacity).toHaveText(e.lcOpacity);

      const extent = item.locator('fieldset.mapml-layer-extent').first();
      await expect(
        extent.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-remove-control')
      ).toHaveAttribute('title', e.lmRemoveExtent);
      await expect(
        extent.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      ).toHaveAttribute('title', e.lmExtentSettings);
    });
  }
});

// ---------------------------------------------------------------------------
// Top-left MapLibre-native buttons (MapML.js Test 4)
// ---------------------------------------------------------------------------

test.describe('locale — top-left buttons (zoom / fullscreen / reload)', () => {
  for (const lang of LANGUAGES) {
    test(`${lang}: zoom in/out, fullscreen, and reload titles match locale`, async ({
      page
    }) => {
      await page.goto('/demo/i18n.html');
      const viewer = page.getByTestId(lang);
      await viewer.locator('canvas.maplibregl-canvas').waitFor();

      const e = EXPECTED[lang];
      // Zoom + Fullscreen ride on MapLibre's own `locale` MapOption
      // (see mapmlLocaleToMapLibre in src/elements/mapml-viewer.ts).
      await expect(viewer.locator('button.maplibregl-ctrl-zoom-in')).toHaveAttribute(
        'title',
        e.btnZoomIn
      );
      await expect(viewer.locator('button.maplibregl-ctrl-zoom-out')).toHaveAttribute(
        'title',
        e.btnZoomOut
      );
      await expect(viewer.locator('button.maplibregl-ctrl-fullscreen')).toHaveAttribute(
        'title',
        e.btnFullScreen
      );
      // Reload is our own custom control — reads viewer.locale directly.
      await expect(viewer.locator('.mapml-reload-button button')).toHaveAttribute(
        'title',
        e.cmReload
      );
    });
  }
});

// ---------------------------------------------------------------------------
// Attribution
// ---------------------------------------------------------------------------

test.describe('locale — attribution toggle aria-label', () => {
  for (const lang of LANGUAGES) {
    test(`${lang}: attribution toggle uses btnAttribution`, async ({ page }) => {
      await page.goto('/demo/i18n.html');
      const viewer = page.getByTestId(lang);
      await viewer.locator('canvas.maplibregl-canvas').waitFor();

      const e = EXPECTED[lang];
      await expect(viewer.locator('.maplibregl-ctrl-attrib-button')).toHaveAttribute(
        'aria-label',
        e.btnAttribution
      );
    });
  }
});

// ---------------------------------------------------------------------------
// Geolocate (MapML.js Test 6)
// ---------------------------------------------------------------------------

test.describe('locale — geolocate control', () => {
  test.use({
    geolocation: { latitude: 45, longitude: -75 },
    permissions: ['geolocation']
  });

  for (const lang of LANGUAGES) {
    test(`${lang}: title cycles btnLocTrackOff → On → LastKnown as state classes change`, async ({
      page
    }) => {
      await page.goto('/demo/i18n.html');
      await enableGeolocation(page);

      const viewer = page.getByTestId(lang);
      const btn = viewer.locator('button.maplibregl-ctrl-geolocate');
      await btn.waitFor();

      const e = EXPECTED[lang];

      // 1. Initial title = btnLocTrackOff. MapLibre sets it via
      //    `_getUIString('GeolocateControl.FindMyLocation')` (which our
      //    per-map `locale` MapOption remaps to `btnLocTrackOff`);
      //    our MapmlGeolocateControl observer independently produces
      //    the same value from the empty class list — either path
      //    should have won by the time we poll.
      await expect(btn).toHaveAttribute('title', e.btnLocTrackOff);
      await expect(btn).toHaveAttribute('aria-label', e.btnLocTrackOff);

      // 2. Simulate ACTIVE_LOCK by stimulating the class MapLibre
      //    would add. Our observer reads the class → flips the title.
      //    Reaching that state via the real geolocation API from
      //    Playwright is too racy for CI; the observer's contract is
      //    "given a class combination, produce a title", so exercising
      //    it directly is a faithful check of the localized branch.
      await btn.evaluate((el) => {
        el.classList.remove('maplibregl-ctrl-geolocate-background');
        el.classList.add('maplibregl-ctrl-geolocate-active');
      });
      await expect(btn).toHaveAttribute('title', e.btnLocTrackOn);
      await expect(btn).toHaveAttribute('aria-label', e.btnLocTrackOn);

      // 3. BACKGROUND — user panned away, tracking still on.
      await btn.evaluate((el) => {
        el.classList.remove('maplibregl-ctrl-geolocate-active');
        el.classList.add('maplibregl-ctrl-geolocate-background');
      });
      await expect(btn).toHaveAttribute('title', e.btnLocTrackLastKnown);
      await expect(btn).toHaveAttribute('aria-label', e.btnLocTrackLastKnown);

      // 4. Back to OFF.
      await btn.evaluate((el) => {
        el.classList.remove('maplibregl-ctrl-geolocate-background');
      });
      await expect(btn).toHaveAttribute('title', e.btnLocTrackOff);
      await expect(btn).toHaveAttribute('aria-label', e.btnLocTrackOff);
    });
  }

  for (const lang of LANGUAGES) {
    test(`${lang}: user-location dot + permanent popup pick up localised strings`, async ({
      page
    }) => {
      // Verifies the two additional surfaces MapML.js localises via
      // Leaflet's `bindTooltip` on the user-location marker:
      //   - Dot `title` + `aria-label` (both ACTIVE_LOCK and BACKGROUND states)
      //   - Permanent visible tooltip in ACTIVE_LOCK (MapML.js's
      //     `bindTooltip(text, { permanent: true })`), which we
      //     realise as a `maplibregl.Popup` in
      //     src/controls/MapmlGeolocateControl.ts.
      //
      // We can't drive MapLibre's real geolocation flow deterministically
      // from Playwright, so we simulate by:
      //   1. Injecting a fake `.maplibregl-user-location-dot` into the
      //      map container (MapLibre normally creates this on first fix).
      //   2. Firing a synthetic `geolocate` event on the control so
      //      MapmlGeolocateControl caches a lastFix + attaches its popup.
      //   3. Toggling the state classes MapLibre would toggle in
      //      ACTIVE_LOCK / BACKGROUND transitions.
      await page.goto('/demo/i18n.html');
      await enableGeolocation(page);

      const viewer = page.getByTestId(lang);
      const btn = viewer.locator('button.maplibregl-ctrl-geolocate');
      await btn.waitFor();

      // Inject the dot + fire a fake fix + activate.
      await viewer.evaluate((el) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const map = (el as any).renderer.map;
        const container = map.getContainer() as HTMLElement;

        // 1. Fake dot — MapLibre normally appends it to the canvas
        //    container (not the outer map container) so it sits
        //    between the canvas and the controls in DOM order.
        const dot = document.createElement('div');
        dot.className = 'maplibregl-user-location-dot';
        (map.getCanvasContainer() as HTMLElement).appendChild(dot);

        // 2. Locate our control (unique in this map).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ctl = (map._controls as any[]).find(
          (c) => c && c.constructor && c.constructor.name === 'MapmlGeolocateControl'
        );
        if (!ctl) throw new Error('MapmlGeolocateControl not found in map._controls');

        // 3. Cache a lastFix + activate tracking. The observer runs
        //    on class change and calls #updateAll(), so we don't need
        //    to fire twice.
        ctl.fire({ type: 'geolocate', coords: { longitude: -75, latitude: 45 } });
        const geoBtn = container.querySelector<HTMLButtonElement>(
          'button.maplibregl-ctrl-geolocate'
        )!;
        geoBtn.classList.add('maplibregl-ctrl-geolocate-active');
      });

      const e = EXPECTED[lang];

      // ACTIVE_LOCK — dot has the "current location" label, and the
      // permanent popup appears above it with the same text.
      const dot = viewer.locator('.maplibregl-user-location-dot');
      await expect(dot).toHaveAttribute('title', e.btnMyLocTrackOn);
      await expect(dot).toHaveAttribute('aria-label', e.btnMyLocTrackOn);
      // The dot must be a keyboard tab stop — matches MapML.js
      // behaviour (inherited from Leaflet's Marker keyboard=true default).
      await expect(dot).toHaveAttribute('tabindex', '0');
      await expect(dot).toHaveAttribute('role', 'img');

      const popup = viewer.locator('.maplibregl-popup.mapml-user-location-popup');
      await expect(popup).toBeVisible();
      await expect(popup).toContainText(e.btnMyLocTrackOn);
      // MapML.js's Leaflet tooltip has no dismiss button — verify ours
      // doesn't either (`closeButton: false`).
      await expect(popup.locator('.maplibregl-popup-close-button')).toHaveCount(0);

      // Transition to BACKGROUND: dot label flips to "last-known", popup
      // is removed (MapML.js uses a non-permanent tooltip for this
      // state — hover only, no visible label).
      await btn.evaluate((el) => {
        el.classList.remove('maplibregl-ctrl-geolocate-active');
        el.classList.add('maplibregl-ctrl-geolocate-background');
      });
      await expect(dot).toHaveAttribute('title', e.btnMyLastKnownLocTrackOn);
      await expect(dot).toHaveAttribute('aria-label', e.btnMyLastKnownLocTrackOn);
      await expect(popup).toHaveCount(0);

      // Back to ACTIVE_LOCK — popup reappears with the current-location text.
      await btn.evaluate((el) => {
        el.classList.remove('maplibregl-ctrl-geolocate-background');
        el.classList.add('maplibregl-ctrl-geolocate-active');
      });
      await expect(dot).toHaveAttribute('title', e.btnMyLocTrackOn);
      await expect(
        viewer.locator('.maplibregl-popup.mapml-user-location-popup')
      ).toContainText(e.btnMyLocTrackOn);
    });
  }

  test('user-location dot is the next tab stop after the map canvas', async ({ page }) => {
    // MapML.js authors expect the user-location marker to sit in the
    // tab order between the map canvas and the top-left controls
    // (a Leaflet Marker `keyboard: true` default, matched here
    // manually because MapLibre's marker isn't focusable). This test
    // only covers focus ordering; the localised label content is
    // covered by the per-language tests above. English fixture only.
    await page.goto('/demo/i18n.html');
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
    await page.goto('/demo/i18n-options.html');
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

  test('viewer with lang="browser-language" falls through to injected locale', async ({
    page
  }) => {
    await page.goto('/demo/i18n-options.html');
    const viewer = page.getByTestId('browser');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // Context menu picks up the sentinel strings.
    await rightClick(viewer);
    await expect(
      viewer.locator(`${MENU} button[data-id="back"] > span:first-child`)
    ).toHaveText('ZZ_Back');
    await expect(
      viewer.locator(`${MENU} button[data-id="reload"] > span:first-child`)
    ).toHaveText('ZZ_Reload');

    // Reload button in the top-left corner uses the injected string too.
    await expect(viewer.locator('.mapml-reload-button button')).toHaveAttribute(
      'title',
      'ZZ_Reload'
    );

    // Close the context menu (opened above) so the following hover
    // isn't intercepted by the menu's disabled `forward` item.
    await page.keyboard.press('Escape');
    await expect(viewer.locator(MENU)).toBeHidden();

    // Layer-control button titles too.
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    const item = control.locator('fieldset.mapml-layer-item').first();
    await expect(
      item.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-remove-control')
    ).toHaveAttribute('title', 'ZZ_RmLayer');
    await expect(
      item.locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
    ).toHaveAttribute('title', 'ZZ_LayerSet');
  });
});

// ---------------------------------------------------------------------------
// <html lang> inheritance
// ---------------------------------------------------------------------------

test.describe('locale — <html lang> inheritance', () => {
  test('viewer with no lang attribute inherits <html lang="fr"> (peter.html fixture)', async ({
    page
  }) => {
    await page.goto('/demo/peter.html');
    const viewer = page.locator('mapml-viewer').first();
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // The viewer inherits `fr` from <html lang="fr">, so it should
    // pick localeFr even though its own `lang` attribute is absent.
    // Reload button title is a cheap proof point.
    await expect(viewer.locator('.mapml-reload-button button')).toHaveAttribute(
      'title',
      EXPECTED.french.cmReload
    );
  });
});
