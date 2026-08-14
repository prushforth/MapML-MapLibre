import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Context menu (MVP):
 *   - opens on right-click + ContextMenu/Shift+F10 keys
 *   - Back/Forward/Reload reflect history state and use locale labels
 *   - keyboard semantics match MapML.js: only Ctrl+R / Alt+Arrow are map-wide;
 *     single-letter shortcuts (F, T) work only while the menu is open
 *   - Toggle Controls hides every MapLibre corner except attribution
 */

const MENU = '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu):not(.mapml-submenu)';
const ITEM = (id: string): string => `${MENU} button[data-id="${id}"]`;

async function pushHistoryEntry(page: Page, lng: number, lat: number, zoom: number): Promise<void> {
  await page.locator('mapml-viewer').evaluate(
    (el, args) =>
      new Promise<void>((resolve) => {
        el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
        const v = el as unknown as {
          renderer: { map: { jumpTo(opts: { center: [number, number]; zoom: number }): void } };
        };
        v.renderer.map.jumpTo({ center: [args.lng, args.lat], zoom: args.zoom });
      }),
    { lng, lat, zoom }
  );
}

async function rightClickCanvas(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').click({ button: 'right' });
}

test.describe('ContextMenu', () => {
  test('right-click on the canvas opens the menu; Escape closes it', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const menu = viewer.locator(MENU);

    await expect(menu).toBeHidden();
    await rightClickCanvas(page);
    await expect(menu).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });

  test('menu uses MapML locale labels (English: Back / Forward / Reload / View fullscreen / Toggle Controls)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    await expect(viewer.locator(ITEM('back'))).toContainText('Back');
    await expect(viewer.locator(ITEM('forward'))).toContainText('Forward');
    await expect(viewer.locator(ITEM('reload'))).toContainText('Reload');
    await expect(viewer.locator(ITEM('fullscreen'))).toContainText('View fullscreen');
    await expect(viewer.locator(ITEM('toggle-controls'))).toContainText('Toggle Controls');

    // Shortcut hints stay English (policy match with MapML.js).
    await expect(viewer.locator(`${ITEM('back')} kbd`)).toHaveText('Alt+Left Arrow');
    await expect(viewer.locator(`${ITEM('reload')} kbd`)).toHaveText('Ctrl+R');
  });

  test('Back/Forward/Reload items are disabled on a fresh viewer (history ring has one entry)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    for (const id of ['back', 'forward', 'reload']) {
      const item = viewer.locator(ITEM(id));
      await expect(item).toBeVisible();
      await expect(item).toBeDisabled();
    }
  });

  test('Back becomes enabled after a moveend pushes a second history entry; clicking Back rewinds', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await pushHistoryEntry(page, 10, 20, 3);
    await rightClickCanvas(page);
    await expect(viewer.locator(ITEM('back'))).toBeEnabled();

    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          const root = el.shadowRoot as ShadowRoot;
          root.querySelector<HTMLButtonElement>(
            '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu) button[data-id="back"]'
          )?.click();
        })
    );

    await expect(viewer.locator(MENU)).toBeHidden();

    await rightClickCanvas(page);
    await expect(viewer.locator(ITEM('back'))).toBeDisabled();
    await expect(viewer.locator(ITEM('forward'))).toBeEnabled();
  });

  test('Alt+ArrowLeft / Alt+ArrowRight navigate the history ring (map-wide; menu may be closed)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await pushHistoryEntry(page, 10, 20, 3);
    await pushHistoryEntry(page, 30, 40, 5);

    await canvas.focus();

    // Arm a window-side promise that resolves on the next history change,
    // BEFORE pressing the key, to avoid the keypress-vs-evaluate race.
    const armWaiter = async (): Promise<void> => {
      await viewer.evaluate((el) => {
        (window as unknown as { __hc?: Promise<void> }).__hc = new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
        });
      });
    };
    const awaitWaiter = (): Promise<void> =>
      page.evaluate(() => (window as unknown as { __hc: Promise<void> }).__hc);

    await armWaiter();
    await page.keyboard.press('Alt+ArrowLeft');
    await awaitWaiter();
    expect(
      await viewer.evaluate(
        (el) => (el as unknown as { renderer: { map: { getZoom(): number } } }).renderer.map.getZoom()
      )
    ).toBeCloseTo(3, 5);

    await armWaiter();
    await page.keyboard.press('Alt+ArrowRight');
    await awaitWaiter();
    expect(
      await viewer.evaluate(
        (el) => (el as unknown as { renderer: { map: { getZoom(): number } } }).renderer.map.getZoom()
      )
    ).toBeCloseTo(5, 5);
  });

  test('Single-letter shortcut "T" is inert when the menu is closed (matches MapML.js)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
    await canvas.focus();
    await page.keyboard.press('t');
    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
  });

  test('Toggle Controls (via menu) hides every MapLibre corner except the attribution control', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-top-right .mapml-layer-control')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-left .maplibregl-ctrl-scale')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib')).toBeVisible();

    await rightClickCanvas(page);
    await viewer.locator(ITEM('toggle-controls')).click();
    await expect(viewer.locator(MENU)).toBeHidden();

    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeHidden();
    await expect(viewer.locator('.maplibregl-ctrl-top-right')).toBeHidden();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-left')).toBeHidden();

    await rightClickCanvas(page);
    await viewer.locator(ITEM('toggle-controls')).click();
    await expect(viewer.locator('.maplibregl-ctrl-top-left')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-top-right .mapml-layer-control')).toBeVisible();
  });

  test('ContextMenu key opens the menu and focuses the first enabled item', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await pushHistoryEntry(page, 10, 20, 3);
    await canvas.focus();
    await page.keyboard.press('ContextMenu');

    await expect(viewer.locator(MENU)).toBeVisible();
    const focusedId = await viewer.evaluate(
      (el) => (el.shadowRoot as ShadowRoot).activeElement?.getAttribute('data-id') ?? null
    );
    expect(focusedId).toBe('back');
  });

  test('after move + Back to initial: Back+Reload disabled, Forward enabled (MapML.js parity)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await pushHistoryEntry(page, 10, 20, 4);

    // Step back to the initial view. Match MapML.js: Back/Reload disabled,
    // Forward stays enabled (you can re-do the move).
    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { back(): void }).back();
        })
    );

    await rightClickCanvas(page);
    await expect(viewer.locator(ITEM('back'))).toBeDisabled();
    await expect(viewer.locator(ITEM('reload'))).toBeDisabled();
    await expect(viewer.locator(ITEM('forward'))).toBeEnabled();
  });

  test('Reload empties the ring: Back, Forward, and Reload all disabled afterward', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await pushHistoryEntry(page, 10, 20, 4);
    await pushHistoryEntry(page, 30, 40, 6);

    // Reload resets history to [initial], index=0 — matches MapML.js reload().
    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { reload(): void }).reload();
        })
    );

    const state = await viewer.evaluate((el) => ({
      idx: (el as unknown as { historyIndex: number }).historyIndex,
      len: (el as unknown as { historyLength: number }).historyLength
    }));
    expect(state).toEqual({ idx: 0, len: 1 });

    await rightClickCanvas(page);
    await expect(viewer.locator(ITEM('back'))).toBeDisabled();
    await expect(viewer.locator(ITEM('forward'))).toBeDisabled();
    await expect(viewer.locator(ITEM('reload'))).toBeDisabled();
  });

  test('top-left Reload control disables when historyIndex returns to 0 (back-to-initial and after reload)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    const reloadBtn = viewer.locator('.mapml-reload-button button');
    await canvas.waitFor();

    await expect(reloadBtn).toBeDisabled();

    await pushHistoryEntry(page, 10, 20, 4);
    await expect(reloadBtn).toBeEnabled();

    // Back to initial → reload control should re-disable, mirroring the menu item.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { back(): void }).back();
        })
    );
    await expect(reloadBtn).toBeDisabled();

    // Re-do via Forward — reload re-enables, then after Reload it goes disabled again.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { forward(): void }).forward();
        })
    );
    await expect(reloadBtn).toBeEnabled();

    await viewer.evaluate(
      (el) =>
        new Promise<void>((r) => {
          el.addEventListener('mapml:historychanged', () => r(), { once: true });
          (el as unknown as { reload(): void }).reload();
        })
    );
    await expect(reloadBtn).toBeDisabled();
  });

  test('fullscreen menu label flips between "View fullscreen" and "Exit fullscreen" based on fullscreen state', async ({ page }) => {
    // Mock the fullscreen API so the test is deterministic in headless mode.
    await page.addInitScript(() => {
      let current: Element | null = null;
      const fire = (): void => {
        document.dispatchEvent(new Event('fullscreenchange'));
      };
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => current,
        configurable: true
      } as PropertyDescriptor);
      Element.prototype.requestFullscreen = function (this: Element): Promise<void> {
        current = this;
        fire();
        return Promise.resolve();
      };
      document.exitFullscreen = function (): Promise<void> {
        current = null;
        fire();
        return Promise.resolve();
      };
    });
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await rightClickCanvas(page);
    await expect(viewer.locator(`${ITEM('fullscreen')} span`)).toHaveText('View fullscreen');

    // Click "View fullscreen" — the stubbed requestFullscreen sets state and fires the event.
    await viewer.locator(ITEM('fullscreen')).click();
    await expect(viewer.locator(MENU)).toBeHidden();

    // Reopen and confirm the label has flipped.
    await rightClickCanvas(page);
    await expect(viewer.locator(`${ITEM('fullscreen')} span`)).toHaveText('Exit fullscreen');

    // Activate again to exit — label flips back.
    await viewer.locator(ITEM('fullscreen')).click();
    await rightClickCanvas(page);
    await expect(viewer.locator(`${ITEM('fullscreen')} span`)).toHaveText('View fullscreen');
  });

  test('menu-triggered fullscreen targets the viewer host so the FullscreenControl + shadow-DOM menu both stay in sync', async ({ page }) => {
    // Capture which element is asked to go fullscreen by the menu.
    await page.addInitScript(() => {
      (window as unknown as { __fsTarget?: Element | null }).__fsTarget = null;
      Element.prototype.requestFullscreen = function (this: Element): Promise<void> {
        (window as unknown as { __fsTarget: Element }).__fsTarget = this;
        return Promise.resolve();
      };
    });
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await rightClickCanvas(page);
    await viewer.locator(ITEM('fullscreen')).click();

    const sameAsHost = await viewer.evaluate(
      (el) => (window as unknown as { __fsTarget: Element | null }).__fsTarget === el
    );
    expect(sameAsHost).toBe(true);

    // The fullscreen target must own the shadow root that contains the
    // menu — that's what guarantees the menu renders once the browser
    // enters fullscreen on that element.
    const menuInsideTarget = await viewer.evaluate((el) => {
      const menu = (el.shadowRoot as ShadowRoot).querySelector(
        '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu):not(.mapml-submenu)'
      );
      if (!menu) return false;
      const root = menu.getRootNode() as ShadowRoot;
      return root instanceof ShadowRoot && root.host === el;
    });
    expect(menuInsideTarget).toBe(true);
  });

  test('Shift+F10 toggles the menu — second press closes it', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await canvas.focus();
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(MENU)).toBeVisible();
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(MENU)).toBeHidden();
  });

  test('Copy / Paste / Toggle Debug are enabled with localized labels', async ({ page }) => {
    // Copy has a submenu popup (Map / Extent / Location) built as a
    // sibling of the main menu; Paste consumes the clipboard. Toggle
    // Debug Mode flips the debug overlay via viewer.toggleDebug().
    // \u2014 its localized label just reserves the slot.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    const copy = viewer.locator(ITEM('copy'));
    const paste = viewer.locator(ITEM('paste'));
    const debug = viewer.locator(ITEM('toggle-debug'));

    for (const item of [copy, paste, debug]) {
      await expect(item).toBeVisible();
      await expect(item).toBeEnabled();
      await expect(item).toHaveAttribute('aria-disabled', 'false');
    }

    // English labels from the vendored mapml-extension bundle.
    await expect(copy.locator('> span').first()).toHaveText('Copy');
    await expect(paste.locator('> span').first()).toHaveText('Paste');
    await expect(debug.locator('> span').first()).toHaveText('Toggle Debug Mode');

    // Shortcut hints (kept English by policy \u2014 they mirror physical keys).
    await expect(copy.locator('kbd')).toHaveText('C');
    await expect(paste.locator('kbd')).toHaveText('P');
    await expect(debug.locator('kbd')).toHaveText('D');

    // Copy carries the submenu indicator (\u25B8) + `aria-haspopup="true"`.
    await expect(copy.locator('.mapml-contextmenu-submenu-indicator')).toHaveText('\u25B8');
    await expect(copy).toHaveAttribute('aria-haspopup', 'true');
    await expect(paste.locator('.mapml-contextmenu-submenu-indicator')).toHaveCount(0);
    await expect(debug.locator('.mapml-contextmenu-submenu-indicator')).toHaveCount(0);
  });

  test('menu item order matches MapML.js (Back/Forward/Reload/Fullscreen/—/Copy/Paste/—/Toggle Controls/Toggle Debug/View Source)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    const ids = await viewer.evaluate((el) => {
      const menu = (el.shadowRoot as ShadowRoot).querySelector(
        '.mapml-contextmenu:not(.mapml-layer-menu):not(.mapml-extent-menu):not(.mapml-submenu)'
      ) as HTMLElement;
      return Array.from(menu.children).map((c) => {
        if (c.getAttribute('role') === 'separator') return '---';
        return (c as HTMLButtonElement).dataset.id ?? '?';
      });
    });

    expect(ids).toEqual([
      'back',
      'forward',
      'reload',
      'fullscreen',
      '---',
      'copy',
      'paste',
      '---',
      'toggle-controls',
      'toggle-debug',
      'view-source'
    ]);
  });
});

// -----------------------------------------------------------------------
// Copy / Paste submenu \u2014 map-level "Copy" opens a Map / Extent /
// Location popup; "Paste" writes the clipboard into the viewer.
// -----------------------------------------------------------------------

const SUBMENU = '.mapml-contextmenu.mapml-submenu';
const SUB_ITEM = (id: string): string => `${SUBMENU} button[data-id="${id}"]`;

test.describe('ContextMenu \u2014 Copy submenu', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  async function readClipboard(page: Page): Promise<string> {
    return page.evaluate(() => navigator.clipboard.readText());
  }

  test('Copy submenu contains Map / Extent / Location with localized labels', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    // Hover the Copy item to open its submenu (matches MapML.js).
    await viewer.locator(ITEM('copy')).hover();
    await expect(viewer.locator(SUBMENU)).toBeVisible();
    await expect(viewer.locator(ITEM('copy'))).toHaveAttribute('aria-expanded', 'true');

    await expect(viewer.locator(SUB_ITEM('copy-map'))).toContainText('Map');
    await expect(viewer.locator(SUB_ITEM('copy-extent'))).toContainText('Extent');
    await expect(viewer.locator(SUB_ITEM('copy-location'))).toContainText('Location');
  });

  test('Copy \u2192 Map writes the viewer\u2019s outerHTML to the clipboard', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    await viewer.locator(ITEM('copy')).hover();
    await viewer.locator(SUB_ITEM('copy-map')).click();
    await expect(viewer.locator(MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip.startsWith('<mapml-viewer')).toBe(true);
    expect(clip).toContain('projection="OSMTILE"');
    expect(clip).toContain('<map-layer');
    expect(clip.trimEnd().endsWith('</mapml-viewer>')).toBe(true);
  });

  test('Copy \u2192 Extent writes a <map-meta name="extent"> in PCRS (default)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    await viewer.locator(ITEM('copy')).hover();
    await viewer.locator(SUB_ITEM('copy-extent')).click();
    await expect(viewer.locator(MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip).toMatch(
      /^<map-meta name="extent" content="top-left-easting=-?\d+, top-left-northing=-?\d+, bottom-right-easting=-?\d+, bottom-right-northing=-?\d+"><\/map-meta>$/
    );
  });

  test('Copy \u2192 Extent honors runtime override of M.options.defaultExtCoor (gcrs)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      (window as unknown as { M: { options: { defaultExtCoor: string } } }).M.options.defaultExtCoor = 'gcrs';
    });

    await rightClickCanvas(page);
    await viewer.locator(ITEM('copy')).hover();
    await viewer.locator(SUB_ITEM('copy-extent')).click();

    const clip = await readClipboard(page);
    expect(clip).toMatch(
      /^<map-meta name="extent" content="top-left-longitude=-?[\d.]+, top-left-latitude=-?[\d.]+, bottom-right-longitude=-?[\d.]+, bottom-right-latitude=-?[\d.]+"><\/map-meta>$/
    );
  });

  test('Copy \u2192 Location writes a <map-feature> in GCRS by default', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    await viewer.locator(ITEM('copy')).hover();
    await viewer.locator(SUB_ITEM('copy-location')).click();
    await expect(viewer.locator(MENU)).toBeHidden();

    const clip = await readClipboard(page);
    expect(clip.startsWith('<map-feature')).toBe(true);
    expect(clip).toContain('<map-featurecaption>Copied OSMTILE gcrs location</map-featurecaption>');
    expect(clip).toContain('<map-geometry cs="gcrs">');
    expect(clip).toContain('<map-coordinates>');
    expect(clip.trimEnd().endsWith('</map-feature>')).toBe(true);
  });

  test('C key opens the Copy submenu with focus on the first submenu item', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    await page.keyboard.press('c');
    await expect(viewer.locator(SUBMENU)).toBeVisible();

    const focusedId = await viewer.evaluate((el) => {
      const shadow = el.shadowRoot as ShadowRoot;
      return shadow.activeElement?.getAttribute('data-id') ?? null;
    });
    expect(focusedId).toBe('copy-map');
  });

  test('ArrowLeft closes the submenu and returns focus to the Copy item', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    await page.keyboard.press('c');
    await expect(viewer.locator(SUBMENU)).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.locator(SUBMENU)).toBeHidden();

    const focusedId = await viewer.evaluate((el) => {
      const shadow = el.shadowRoot as ShadowRoot;
      return shadow.activeElement?.getAttribute('data-id') ?? null;
    });
    expect(focusedId).toBe('copy');
  });
});

// -----------------------------------------------------------------------
// Paste
// -----------------------------------------------------------------------

test.describe('ContextMenu \u2014 Paste', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('P key pastes a <map-layer> snippet as a new layer', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const snippet =
      '<map-layer label="Pasted OSM" checked>' +
      '<map-extent units="OSMTILE" checked>' +
      '<map-input name="z" type="zoom" min="0" max="19"></map-input>' +
      '<map-input name="x" type="location" axis="column" units="tilematrix"></map-input>' +
      '<map-input name="y" type="location" axis="row" units="tilematrix"></map-input>' +
      '<map-link rel="tile" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png" type="image/png"></map-link>' +
      '</map-extent></map-layer>';
    await page.evaluate((s) => navigator.clipboard.writeText(s), snippet);

    const before = await viewer.evaluate(
      (el) => (el as unknown as { layers: readonly unknown[] }).layers.length
    );

    await rightClickCanvas(page);
    await page.keyboard.press('p');

    // Wait for the pasted layer to register with the viewer. Uses a
    // polling waitForFunction so we don't race the fire-and-forget
    // event dispatch from the clipboard read.
    await page.waitForFunction(
      (count) =>
        (document.querySelector('mapml-viewer') as unknown as {
          layers: readonly unknown[];
        }).layers.length > count,
      before
    );

    const labels = await viewer.evaluate((el) =>
      (el as unknown as { layers: readonly { label: string }[] }).layers.map(
        (l) => l.label
      )
    );
    expect(labels).toContain('Pasted OSM');
  });

  test('P key wraps a <map-feature> snippet in a Pasted Layer map-layer', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const featureSnippet =
      '<map-feature zoom="2">' +
      '<map-featurecaption>Copied gcrs location</map-featurecaption>' +
      '<map-properties><h2>Loc</h2><div>-91 47</div></map-properties>' +
      '<map-geometry cs="gcrs"><map-point><map-coordinates>-91 47</map-coordinates></map-point></map-geometry>' +
      '</map-feature>';
    await page.evaluate((s) => navigator.clipboard.writeText(s), featureSnippet);

    await rightClickCanvas(page);
    await page.keyboard.press('p');

    await page.waitForFunction(() =>
      (document.querySelector('mapml-viewer') as unknown as {
        layers: readonly { label: string }[];
      }).layers.some((l) => l.label === 'Pasted Layer')
    );
  });

  test('a pasted <map-layer> is enabled in the layer control (not stuck disabled after connect race)', async ({ page }) => {
    // Regression: <map-extent>.connectedCallback used to run before
    // its <map-link> children upgraded, so #anyTemplateVisible()
    // returned false, the extent was flagged disabled, and the
    // owning layer inherited that state. The layer control then
    // rendered the checkbox greyed out until the next `moveend`
    // re-tallied things. Fix: map-link#apply() and map-extent
    // #validateDisabled() now cascade up through the owning layer
    // so state settles inside the same connect microtask.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const snippet =
      '<map-layer label="Pasted OSM" checked>' +
      '<map-extent units="OSMTILE" checked>' +
      '<map-input name="z" type="zoom" min="0" max="19"></map-input>' +
      '<map-input name="x" type="location" axis="column" units="tilematrix"></map-input>' +
      '<map-input name="y" type="location" axis="row" units="tilematrix"></map-input>' +
      '<map-link rel="tile" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png" type="image/png"></map-link>' +
      '</map-extent></map-layer>';
    await page.evaluate((s) => navigator.clipboard.writeText(s), snippet);
    await rightClickCanvas(page);
    await page.keyboard.press('p');

    await page.waitForFunction(() =>
      (document.querySelector('mapml-viewer') as unknown as {
        layers: readonly { label: string }[];
      }).layers.some((l) => l.label === 'Pasted OSM')
    );

    // Give the async map-link#apply() a beat to finish its own
    // validateDisabled cascade before we assert. Uses waitForFunction
    // so we don't rely on a fixed timeout.
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        layers: readonly { label: string; hasAttribute(a: string): boolean }[];
      };
      const pasted = v.layers.find((l) => l.label === 'Pasted OSM');
      return pasted !== undefined && !pasted.hasAttribute('disabled');
    });
  });

  test('P key pastes a GeoJSON Feature as a new <map-layer> via geojson2mapml', async ({ page }) => {
    // MapML.js `Util._pasteLayer` routes JSON-shaped text to
    // `mapEl.geojson2mapml(JSON.parse(text))`. Our port replaces the
    // previous log-and-noop branch with the same call.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const geojson = JSON.stringify({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [-75.6916809, 45.4186964]
      },
      properties: { name: 'Ottawa', pop: 934243 }
    });
    await page.evaluate((s) => navigator.clipboard.writeText(s), geojson);

    const before = await viewer.evaluate(
      (el) => (el as unknown as { layers: readonly unknown[] }).layers.length
    );

    await rightClickCanvas(page);
    await page.keyboard.press('p');

    await page.waitForFunction(
      (count) =>
        (document.querySelector('mapml-viewer') as unknown as {
          layers: readonly unknown[];
        }).layers.length > count,
      before
    );

    // The new layer should carry a <map-feature> with a <map-point>
    // and the GeoJSON properties rendered as a table (mirrors
    // MapML.js's default `_properties2Table`).
    const shape = await viewer.evaluate((el) => {
      const layers = (el as unknown as {
        layers: readonly Element[];
      }).layers;
      const last = layers[layers.length - 1] as Element;
      return {
        hasFeature: !!last.querySelector('map-feature'),
        hasPoint: !!last.querySelector('map-geometry > map-point > map-coordinates'),
        coords:
          last
            .querySelector('map-geometry > map-point > map-coordinates')
            ?.textContent?.trim() ?? '',
        hasTable: !!last.querySelector('map-properties table'),
        propKeys: Array.from(last.querySelectorAll('map-properties tbody th')).map(
          (th) => th.textContent
        ),
        // extent + projection + cs metas that geojson2mapml always emits
        metaNames: Array.from(last.querySelectorAll(':scope > map-meta')).map(
          (m) => m.getAttribute('name')
        )
      };
    });
    expect(shape.hasFeature).toBe(true);
    expect(shape.hasPoint).toBe(true);
    expect(shape.coords).toBe('-75.6916809 45.4186964');
    expect(shape.hasTable).toBe(true);
    expect(shape.propKeys).toEqual(['name', 'pop']);
    expect(shape.metaNames).toEqual(['extent', 'projection', 'cs']);
  });

  test('P key pastes a GeoJSON FeatureCollection with one <map-feature> per input feature', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      name: 'Two Cities',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75.69, 45.42] },
          properties: { city: 'Ottawa' }
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-73.57, 45.51] },
          properties: { city: 'Montreal' }
        }
      ]
    });
    await page.evaluate((s) => navigator.clipboard.writeText(s), geojson);

    await rightClickCanvas(page);
    await page.keyboard.press('p');

    await page.waitForFunction(() =>
      (document.querySelector('mapml-viewer') as unknown as {
        layers: readonly { label: string }[];
      }).layers.some((l) => l.label === 'Two Cities')
    );

    const featureCount = await viewer.evaluate((el) => {
      const layers = (el as unknown as {
        layers: readonly Element[];
      }).layers;
      const two = layers.find(
        (l) => (l as unknown as { label: string }).label === 'Two Cities'
      ) as Element;
      return two.querySelectorAll('map-feature').length;
    });
    expect(featureCount).toBe(2);
  });

  test('P key with an absolute URL serving application/geo+json routes through geojson2mapml', async ({ page }) => {
    // MapML.js `Util._pasteLayer` fetches the URL, reads `Content-Type`,
    // and routes `application/json` / `application/geo+json` through
    // `mapEl.geojson2mapml(...)` instead of appending a
    // `<map-layer src>`. Assert the same content-type sniff here so
    // pasting a GeoJSON URL materialises inline features.
    const geojsonUrl = 'https://paste.example.test/cities.geojson';
    await page.route(geojsonUrl, (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: JSON.stringify({
          type: 'FeatureCollection',
          name: 'URL-Sourced Cities',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [-75.69, 45.42] },
              properties: { city: 'Ottawa' }
            }
          ]
        })
      })
    );

    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await page.evaluate((s) => navigator.clipboard.writeText(s), geojsonUrl);

    await rightClickCanvas(page);
    await page.keyboard.press('p');

    await page.waitForFunction(() =>
      (document.querySelector('mapml-viewer') as unknown as {
        layers: readonly { label: string }[];
      }).layers.some((l) => l.label === 'URL-Sourced Cities')
    );

    const shape = await viewer.evaluate((el) => {
      const layers = (el as unknown as {
        layers: readonly Element[];
      }).layers;
      const last = layers[layers.length - 1] as Element;
      return {
        // Sniff routed the URL through geojson2mapml, so no `src` on
        // the new layer and inline `<map-feature>` children instead.
        hasSrc: last.hasAttribute('src'),
        featureCount: last.querySelectorAll('map-feature').length,
        firstCoords:
          last
            .querySelector('map-geometry > map-point > map-coordinates')
            ?.textContent?.trim() ?? ''
      };
    });
    expect(shape.hasSrc).toBe(false);
    expect(shape.featureCount).toBe(1);
    expect(shape.firstCoords).toBe('-75.69 45.42');
  });

  test('P key with an absolute URL falls back to <map-layer src="…"> for non-JSON content types', async ({ page }) => {
    // Non-JSON responses (e.g. `text/mapml`) keep the existing
    // shape: append a `<map-layer src>` and let the remote-layer
    // pipeline drive the fetch. Matches MapML.js's `else` branch in
    // `Util._pasteLayer`.
    const mapmlUrl = 'https://paste.example.test/remote.mapml';
    await page.route(mapmlUrl, (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: '<mapml-><map-head></map-head><map-body></map-body></mapml->'
      })
    );

    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await page.evaluate((s) => navigator.clipboard.writeText(s), mapmlUrl);

    const before = await viewer.evaluate(
      (el) => (el as unknown as { layers: readonly unknown[] }).layers.length
    );

    await rightClickCanvas(page);
    await page.keyboard.press('p');

    await page.waitForFunction(
      (count) =>
        (document.querySelector('mapml-viewer') as unknown as {
          layers: readonly unknown[];
        }).layers.length > count,
      before
    );

    const shape = await viewer.evaluate((el) => {
      const layers = (el as unknown as {
        layers: readonly Element[];
      }).layers;
      const last = layers[layers.length - 1] as Element;
      return {
        src: last.getAttribute('src') ?? '',
        hasInlineFeature: !!last.querySelector('map-feature')
      };
    });
    expect(shape.src).toBe(mapmlUrl);
    expect(shape.hasInlineFeature).toBe(false);
  });
});

// -----------------------------------------------------------------------
// View Source
// -----------------------------------------------------------------------

test.describe('ContextMenu \u2014 View Source', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('View Source item is present, enabled, labelled, and carries the V shortcut hint', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);

    const item = viewer.locator(ITEM('view-source'));
    await expect(item).toBeVisible();
    await expect(item).toBeEnabled();
    await expect(item.locator('> span').first()).toHaveText('View Map Source');
    await expect(item.locator('kbd')).toHaveText('V');
  });

  test('V key opens a new tab whose text contains the viewer markup (indented)', async ({ page, context }) => {
    // Confirms two things at once: the shortcut wires through
    // `MapmlViewer.viewSource()` (so it opens a popup) and the
    // pretty-printer emits newline-separated indented markup rather
    // than a single long `outerHTML` line.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await rightClickCanvas(page);
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      page.keyboard.press('v')
    ]);
    // The blob URL loads plain text; grab the rendered content.
    await popup.waitForLoadState('domcontentloaded');
    const text = await popup.evaluate(() => document.body.innerText);

    expect(text.startsWith('<mapml-viewer')).toBe(true);
    expect(text.trimEnd().endsWith('</mapml-viewer>')).toBe(true);
    // Pretty-printed \u2014 at least one child element should live on
    // its own indented line. `demo/index.html` seeds the viewer with
    // <map-layer>, so its opening tag should appear after a newline
    // and some leading whitespace.
    expect(/\n\s+<map-layer/.test(text)).toBe(true);
  });

  test('View Source shows the DOM as it was at connect time, ignoring subsequent pastes', async ({ page, context }) => {
    // MapML.js snapshots `outerHTML` in `connectedCallback` so pastes
    // don't drift the "source" away from the author's original
    // markup. We match \u2014 the snapshot lives in `#source`.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // Paste a distinctive marker layer via clipboard route so it
    // enters the viewer through the same code path a user would use.
    const marker = '<map-layer label="Should Not Appear In Source" checked></map-layer>';
    await page.evaluate((s) => navigator.clipboard.writeText(s), marker);
    await rightClickCanvas(page);
    await page.keyboard.press('p');
    await page.waitForFunction(() =>
      (document.querySelector('mapml-viewer') as unknown as {
        layers: readonly { label: string }[];
      }).layers.some((l) => l.label === 'Should Not Appear In Source')
    );

    // Now open View Source.
    await rightClickCanvas(page);
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      page.keyboard.press('v')
    ]);
    await popup.waitForLoadState('domcontentloaded');
    const text = await popup.evaluate(() => document.body.innerText);

    expect(text).not.toContain('Should Not Appear In Source');
  });
});

// -----------------------------------------------------------------------
// Arrow-key navigation (map menu + copy submenu)
// -----------------------------------------------------------------------

/**
 * Ports MapML.js's
 * [test/e2e/core/ArrowKeyNavContextMenu.test.js](../../MapML.js/test/e2e/core/ArrowKeyNavContextMenu.test.js)
 * for the map-level menu \u2014 arrow-key navigation across items and
 * into / out of the Copy submenu. The layer + extent menu halves of
 * the upstream file live in
 * [tests/layer-context-menu.spec.ts](layer-context-menu.spec.ts).
 *
 * Diffs from upstream:
 *   - Upstream navigates the layer control by counting Tab presses to
 *     find the fieldset; we open the menu directly (right-click for
 *     mouse-open assertions, Shift+F10 for keyboard-open) so the tests
 *     are resilient to layer-control layout changes.
 *   - Our `toggle-debug` item is enabled (it toggles the debug
 *     overlay via `viewer.toggleDebug()`). Arrow-nav skips only the
 *     disabled Back/Forward/Reload items,
 *     so a right-arrow-down cycle visits 5 items with an empty history
 *     (fullscreen \u2192 copy \u2192 paste \u2192 toggle-controls \u2192 view-source) and
 *     8 items after two history pushes (back \u2192 forward \u2192 reload \u2192 the
 *     same five). Upstream has debug enabled so their cycle has one
 *     more entry; the wrap-around invariant is the same.
 */
test.describe('ContextMenu \u2014 arrow-key navigation', () => {
  /**
   * Read the current focused menu item's `data-id`. Walks into
   * nested shadow roots because focus inside the viewer's shadow DOM
   * reports the outer host at `document.activeElement`; we recurse
   * with `shadowRoot.activeElement` until we hit the leaf button.
   */
  async function focusedDataId(page: Page): Promise<string | null> {
    return page.evaluate(() => {
      let active: Element | null = document.activeElement;
      while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      return active?.getAttribute('data-id') ?? null;
    });
  }

  test('ArrowDown / ArrowUp cycle through enabled items and wrap (partial \u2014 fresh history)', async ({
    page
  }) => {
    // Fresh viewer, history ring has one entry \u2192 Back / Forward /
    // Reload are all disabled. Mouse-opened menu starts with
    // `#activeIndex = 0` (Back, disabled), so the first ArrowDown
    // skips forward to Fullscreen (the first enabled item).
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);
    await expect(viewer.locator(MENU)).toBeVisible();

    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('fullscreen');

    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy');

    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('paste');

    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('copy');

    // Four more ArrowDowns from Copy: Paste \u2192 Toggle Controls \u2192
    // View Map Source (toggle-debug is enabled and visited).
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('paste');
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('toggle-controls');
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('toggle-debug');
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('view-source');

    // One more ArrowDown wraps past the disabled Back / Forward /
    // Reload block and lands on Fullscreen again.
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('fullscreen');

    // ArrowUp from Fullscreen wraps to the last enabled item.
    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('view-source');
  });

  test('full ArrowDown/ArrowUp cycle after history is seeded includes back/forward/reload', async ({
    page
  }) => {
    // Two history pushes \u2192 Back + Forward + Reload become enabled;
    // toggle-debug is enabled too. Full cycle:
    //   back \u2192 forward \u2192 reload \u2192 fullscreen \u2192 copy \u2192 paste \u2192
    //   toggle-controls \u2192 view-source \u2192 wrap to back.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    await pushHistoryEntry(page, 10, 20, 3);
    await pushHistoryEntry(page, 30, 40, 5);
    // Step back once so BOTH Back and Forward are enabled together
    // (matches the upstream "full arrow" test's precondition).
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          (el as unknown as { back(): void }).back();
        })
    );

    // Keyboard-open the menu \u2014 focuses the first enabled item, which
    // is now Back.
    await canvas.focus();
    await page.keyboard.press('Shift+F10');
    await expect(viewer.locator(MENU)).toBeVisible();
    expect(await focusedDataId(page)).toBe('back');

    const expected = [
      'forward',
      'reload',
      'fullscreen',
      'copy',
      'paste',
      'toggle-controls',
      'toggle-debug',
      'view-source',
      // Wrap-around.
      'back'
    ];
    for (const id of expected) {
      await page.keyboard.press('ArrowDown');
      expect(await focusedDataId(page)).toBe(id);
    }

    // ArrowUp from Back wraps to the last enabled item.
    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('view-source');
  });

  test('ArrowRight on Copy opens the submenu with focus on Map; ArrowDown wraps Map \u2192 Extent \u2192 Location \u2192 Map; ArrowLeft closes', async ({
    page
  }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');
    await canvas.waitFor();

    // Keyboard-open lands on Fullscreen (first enabled with empty
    // history). One ArrowDown moves focus to Copy.
    await canvas.focus();
    await page.keyboard.press('Shift+F10');
    expect(await focusedDataId(page)).toBe('fullscreen');
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy');

    // ArrowRight on Copy opens the submenu with focus on the first
    // item (`copy-map`). Matches WAI-ARIA menubar semantics + MapML.js.
    await page.keyboard.press('ArrowRight');
    await expect(viewer.locator(SUBMENU)).toBeVisible();
    expect(await focusedDataId(page)).toBe('copy-map');

    // ArrowDown / ArrowUp cycle Map \u2194 Extent \u2194 Location with wrap.
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy-extent');
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy-location');
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy-map');
    await page.keyboard.press('ArrowUp');
    expect(await focusedDataId(page)).toBe('copy-location');

    // ArrowLeft closes the submenu and returns focus to the Copy
    // parent item.
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.locator(SUBMENU)).toBeHidden();
    expect(await focusedDataId(page)).toBe('copy');

    // Reopen + close again to prove the submenu re-mounts cleanly
    // (upstream verifies this via a second ArrowRight \u2192 nav \u2192
    // ArrowLeft round-trip).
    await page.keyboard.press('ArrowRight');
    await expect(viewer.locator(SUBMENU)).toBeVisible();
    expect(await focusedDataId(page)).toBe('copy-map');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    expect(await focusedDataId(page)).toBe('copy-location');
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.locator(SUBMENU)).toBeHidden();
    expect(await focusedDataId(page)).toBe('copy');
  });
});

/**
 * Long-press (touch) opens the map-level context menu. MapLibre only
 * fires its `contextmenu` map event from a native DOM `contextmenu`,
 * which the browser suppresses on the canvas during touch gestures, so
 * the menu detects the long-press itself (see `#bindToCanvas` in
 * src/controls/ContextMenu.ts). Ports the intent of MapML.js's
 * test/e2e/core/touchDevice.test.js, which gets long-press from
 * Leaflet's TapHold handler.
 */
test.describe('ContextMenu long-press (touch)', () => {
  test.use({ hasTouch: true });

  // Dispatch a single-finger touchstart at the canvas centre and,
  // optionally, a follow-up touchmove, returning the press point.
  async function pressCanvas(
    page: Page,
    moveBy?: { dx: number; dy: number }
  ): Promise<void> {
    await page.locator('mapml-viewer').evaluate((el, move) => {
      const container = (el as HTMLElement).shadowRoot!.querySelector(
        '.maplibregl-canvas-container'
      ) as HTMLElement;
      const rect = container.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const mk = (cx: number, cy: number): Touch =>
        new Touch({ identifier: 1, target: container, clientX: cx, clientY: cy });
      const start = mk(x, y);
      container.dispatchEvent(
        new TouchEvent('touchstart', {
          bubbles: true,
          cancelable: true,
          touches: [start],
          targetTouches: [start],
          changedTouches: [start]
        })
      );
      if (move) {
        const moved = mk(x + move.dx, y + move.dy);
        container.dispatchEvent(
          new TouchEvent('touchmove', {
            bubbles: true,
            cancelable: true,
            touches: [moved],
            targetTouches: [moved],
            changedTouches: [moved]
          })
        );
      }
    }, moveBy ?? null);
  }

  test('a long-press on the canvas opens the map context menu', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const menu = viewer.locator(MENU);

    await expect(menu).toBeHidden();
    await pressCanvas(page);
    // The 600ms long-press timer fires while the finger is still down.
    await expect(menu).toBeVisible({ timeout: 3000 });
  });

  test('a pan (touchmove beyond tolerance) does not open the menu', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const menu = viewer.locator(MENU);

    await expect(menu).toBeHidden();
    await pressCanvas(page, { dx: 60, dy: 0 });
    // Wait past the long-press threshold; the move should have cancelled it.
    await page.waitForTimeout(900);
    await expect(menu).toBeHidden();
  });

  test('a synthesized touch hover on Copy does not pre-open the submenu (tap opens it)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await rightClickCanvas(page);
    const submenu = viewer.locator(SUBMENU);
    await expect(submenu).toBeHidden();

    // A real touch tap synthesizes a `pointerenter` (pointerType
    // 'touch') *before* the click. That must not open the submenu — if
    // it did, the click would land on the newly-positioned `copy-map`
    // and copy to the clipboard instead of opening the submenu.
    await viewer.locator(ITEM('copy')).dispatchEvent('pointerenter', { pointerType: 'touch' });
    await expect(submenu).toBeHidden();

    // Tapping Copy opens the submenu via its click handler.
    await viewer.locator(ITEM('copy')).tap();
    await expect(submenu).toBeVisible();
  });
});
