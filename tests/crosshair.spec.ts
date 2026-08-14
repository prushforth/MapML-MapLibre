import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * Crosshair (keyboard-query centre reticle) tests. Ports MapML.js's
 * `test/e2e/core/reticle.test.js` \u2014 the behavioural contract lives in
 * [.github/BEHAVIOURS.md](../.github/BEHAVIOURS.md) as Q.28.*.
 *
 * The crosshair reticle appears when:
 *   1. The map canvas is *keyboard*-focused (as opposed to
 *      mouse-focused), AND
 *   2. There is at least one `<map-link rel="query">` whose parent
 *      `<map-layer>` + `<map-extent>` are `checked`, whose extent is
 *      `renders`, and whose zoom/bounds cover the current view.
 *
 * The reticle is hidden by default, hidden when the canvas is
 * mouse-clicked or blurred, and hidden when the last queryable link
 * is un-checked. Space or Enter with the crosshair visible fires a
 * synthetic click at the map centre.
 */

const FIXTURE = '/demo/wms-query.html';

const EMPTY_FC = JSON.stringify({
  type: 'FeatureCollection',
  features: []
});

/**
 * Route both fixture backends to empty FeatureCollection responses.
 * Sufficient for visibility tests (which don't need real data) and
 * suppresses the popup so it doesn't cover the crosshair.
 */
async function stubEmpty(page: Page): Promise<void> {
  const empty = (route: Route): Promise<void> =>
    route.fulfill({
      status: 200,
      contentType: 'application/geo+json',
      body: EMPTY_FC
    });
  await page.route('**/q-mapij.example.test/**', empty);
  await page.route('**/q-gcrs.example.test/**', empty);
}

async function waitForReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

async function crosshairHidden(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const el = v.shadowRoot!.querySelector('.mapml-crosshair');
    if (!el) return true; // treat "not mounted yet" as hidden
    return el.hasAttribute('hidden');
  });
}

async function focusCanvas(page: Page): Promise<void> {
  // MapLibre's canvas has `tabindex="0"`. Focus it directly rather
  // than through Tab so the test is deterministic across host-page
  // tab-order variation.
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const canvas = v.shadowRoot!.querySelector<HTMLElement>('.maplibregl-canvas');
    canvas?.focus();
  });
}

test.describe('crosshair (keyboard-query centre reticle)', () => {
  test('reticle is mounted inside the map container with the canvas', async ({
    page
  }) => {
    // Precondition: the DOM structure the CSS relies on must exist,
    // otherwise the reticle can never render at the correct centre
    // position. MapLibre nests the canvas one level deeper
    // (`.maplibregl-canvas-container` \u2192 `.maplibregl-canvas`), so
    // the reticle is a sibling of the *canvas container*, not the
    // canvas element itself \u2014 but they share the same map-
    // container ancestor. That shared ancestor is what the reticle's
    // `position: absolute; top: 50%; left: 50%` centres against.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);

    const structure = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      const crosshair = sr.querySelector('.mapml-crosshair');
      const canvas = sr.querySelector('.maplibregl-canvas');
      const svg = crosshair?.querySelector('svg');
      // Walk up from the canvas until we find the map container
      // (whichever ancestor `crosshair` is a direct child of).
      let sharedAncestor: Element | null = null;
      if (crosshair && canvas) {
        const cxParent = crosshair.parentElement;
        let node: Element | null = canvas;
        while (node !== null && node !== cxParent) node = node.parentElement;
        if (node === cxParent) sharedAncestor = node;
      }
      return {
        crosshairExists: crosshair !== null,
        canvasExists: canvas !== null,
        sharedAncestor: sharedAncestor !== null,
        hasSvg: !!svg,
        ariaHidden: crosshair?.getAttribute('aria-hidden')
      };
    });
    expect(structure.crosshairExists).toBe(true);
    expect(structure.canvasExists).toBe(true);
    expect(structure.sharedAncestor).toBe(true);
    expect(structure.hasSvg).toBe(true);
    // Decorative reticle \u2014 ATs get their affordance from the popup
    // that opens on Space/Enter.
    expect(structure.ariaHidden).toBe('true');
  });

  test('reticle is hidden by default (no keyboard focus)', async ({ page }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);

    expect(await crosshairHidden(page)).toBe(true);
  });

  test('reticle shows immediately on canvas focus when a queryable layer is present', async ({
    page
  }) => {
    // Q.28.1: keyboard focus on the canvas (Tab-in, or programmatic
    // focus following a keyboard-driven flow) reveals the reticle
    // as soon as focus lands \u2014 the user shouldn't have to press
    // an arrow key first before knowing where the map centre is.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);

    expect(await crosshairHidden(page)).toBe(true);
    await focusCanvas(page);
    expect(await crosshairHidden(page)).toBe(false);
    // Subsequent arrow-key nav (which also flips the flag) is a
    // no-op \u2014 the reticle stays visible.
    await page.keyboard.press('ArrowUp');
    expect(await crosshairHidden(page)).toBe(false);
  });

  test('mouse click on the canvas does not reveal the reticle even though focus lands there', async ({
    page
  }) => {
    // Q.28.4 partner: mouse users don't need the reticle since they
    // can click where they want. A `mousedown` on the canvas
    // suppresses the immediately-following `focus` event's normal
    // reveal, so a mouse-click focus is filtered out.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);

    expect(await crosshairHidden(page)).toBe(true);
    // Dispatch mousedown then focus in the same tick, mimicking the
    // browser's real sequence for a click on a tabbable element.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const canvas = v.shadowRoot!.querySelector<HTMLElement>(
        '.maplibregl-canvas'
      );
      canvas?.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      );
      canvas?.focus();
    });
    expect(await crosshairHidden(page)).toBe(true);
  });

  test('reticle stays visible across arrow-key map moves', async ({ page }) => {
    // Q.28.2 pillar: MapLibre's arrow-key nav pans the map; the
    // reticle must remain visible during pan (it's pinned to
    // centre in CSS, not to a fixed geographic point).
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('ArrowUp');
    expect(await crosshairHidden(page)).toBe(false);

    for (const key of ['ArrowDown', 'ArrowLeft', 'ArrowRight'] as const) {
      await page.keyboard.press(key);
      await page.waitForTimeout(100);
      expect(await crosshairHidden(page)).toBe(false);
    }
  });

  test('reticle hides on mousedown even when the canvas keeps focus', async ({
    page
  }) => {
    // Q.28.3: mouse users don't need the reticle (they can click
    // where they want). Matches MapML.js's Crosshair which flips
    // `isFocused` false on `mousedown`.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('ArrowUp');
    expect(await crosshairHidden(page)).toBe(false);

    // Simulate a mousedown on the canvas via a real mouse event
    // (page.mouse.down without page.mouse.move first would land at
    // (0, 0); use dispatchEvent for precision).
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const canvas = v.shadowRoot!.querySelector<HTMLElement>(
        '.maplibregl-canvas'
      );
      canvas?.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      );
    });

    expect(await crosshairHidden(page)).toBe(true);
  });

  test('reticle hides when the canvas loses focus (blur)', async ({ page }) => {
    // Q.28.4: Tab-out or click-elsewhere blurs the canvas \u2192 no
    // more reticle.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('ArrowUp');
    expect(await crosshairHidden(page)).toBe(false);

    // Blur the canvas.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const canvas = v.shadowRoot!.querySelector<HTMLElement>(
        '.maplibregl-canvas'
      );
      canvas?.blur();
    });

    expect(await crosshairHidden(page)).toBe(true);
  });

  test('reticle hides when the last queryable layer is un-checked', async ({
    page
  }) => {
    // Q.28.5: user un-checks the queryable layer \u2192 no queryable
    // to fire against \u2192 no reticle. Removing the check on both
    // extents makes the fixture non-queryable.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('ArrowUp');
    expect(await crosshairHidden(page)).toBe(false);

    // Remove `checked` from both fixture extents.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      for (const ext of v.querySelectorAll('map-extent')) {
        ext.removeAttribute('checked');
      }
    });

    // Layers-changed event fires on a microtask; give it a tick +
    // wait for the reticle to hide.
    await expect.poll(() => crosshairHidden(page)).toBe(true);
  });

  test('reticle re-appears when the queryable layer is re-checked', async ({
    page
  }) => {
    // Continuation of the above: re-checking should bring the
    // reticle back (still keyboard-focused throughout).
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('ArrowUp');
    expect(await crosshairHidden(page)).toBe(false);

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      for (const ext of v.querySelectorAll('map-extent')) {
        ext.removeAttribute('checked');
      }
    });
    await expect.poll(() => crosshairHidden(page)).toBe(true);

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      for (const ext of v.querySelectorAll('map-extent')) {
        ext.setAttribute('checked', '');
      }
    });
    await expect.poll(() => crosshairHidden(page)).toBe(false);
  });

  test('reticle hides when the parent <map-layer> is un-checked (checked cascades)', async ({
    page
  }) => {
    // Q.28.5 (cascade): un-checking the layer disables its extents'
    // `renders`, which disables the reticle.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('ArrowUp');
    expect(await crosshairHidden(page)).toBe(false);

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      for (const layer of v.querySelectorAll('map-layer')) {
        layer.removeAttribute('checked');
      }
    });

    await expect.poll(() => crosshairHidden(page)).toBe(true);
  });
});

test.describe('crosshair \u2014 keyboard-triggered query', () => {
  /**
   * The Space and Enter handlers fire a synthetic click at the map
   * centre through the same query-click coordinator that mouse
   * clicks flow through. So we can verify the behaviour end-to-end
   * by: (a) confirming the outbound fetch fires, (b) confirming the
   * URL carries the map-centre lng/lat values, and (c) confirming
   * the popup opens with the response.
   */

  async function stubGcrsResponse(
    page: Page,
    body: string,
    contentType = 'application/geo+json'
  ): Promise<void> {
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType, body })
    );
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      // Non-empty response too, so the aggregation coordinator has
      // something from every visible link; test uses only the gcrs
      // one for assertions.
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: null,
              properties: { source: 'mapij' }
            }
          ]
        })
      })
    );
  }

  test('Space at the map centre fires a query and opens a popup', async ({
    page
  }) => {
    // Q.28.6: Space is the primary keyboard-query trigger.
    const gcrsBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'CentreFeature' }
        }
      ]
    });
    await stubGcrsResponse(page, gcrsBody);

    const gcrsRequests: string[] = [];
    page.on('request', (req: Request) => {
      if (/q-gcrs\.example\.test/.test(req.url())) gcrsRequests.push(req.url());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    // Any keydown flips into keyboard-focus mode; then Space fires
    // the query.
    await page.keyboard.press(' ');

    // A request must have gone out to the gcrs backend.
    await expect.poll(() => gcrsRequests.length).toBeGreaterThan(0);

    // The URL substitutes the click's lng/lat with the map centre.
    // Fixture centre = (lat=45, lon=-75).
    const first = gcrsRequests[0]!;
    const params = new URLSearchParams(first.split('?')[1]);
    expect(Number(params.get('lon'))).toBeCloseTo(-75, 4);
    expect(Number(params.get('lat'))).toBeCloseTo(45, 4);

    // Popup opens with the response feature.
    const popupSeen = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        if (sr.querySelector('.mapml-feature-content-popup .mapml-feature-count'))
          return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    });
    expect(popupSeen).toBe(true);
  });

  test('Enter at the map centre also fires a query', async ({ page }) => {
    // Q.28.7: Enter parity with Space.
    const gcrsBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'CentreFeature' }
        }
      ]
    });
    await stubGcrsResponse(page, gcrsBody);

    const gcrsRequests: string[] = [];
    page.on('request', (req: Request) => {
      if (/q-gcrs\.example\.test/.test(req.url())) gcrsRequests.push(req.url());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('Enter');

    await expect.poll(() => gcrsRequests.length).toBeGreaterThan(0);
  });

  test('Space fires no query when the crosshair is hidden (no queryable layer)', async ({
    page
  }) => {
    // Q.28.8: guard \u2014 pressing Space without a queryable layer
    // must not fire a random fetch.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    // Un-check both queryable layers so the reticle stays hidden.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      for (const layer of v.querySelectorAll('map-layer')) {
        layer.removeAttribute('checked');
      }
    });
    await expect.poll(() => crosshairHidden(page)).toBe(true);

    const gcrsRequests: string[] = [];
    const mapijRequests: string[] = [];
    page.on('request', (req: Request) => {
      if (/q-gcrs\.example\.test/.test(req.url())) gcrsRequests.push(req.url());
      if (/q-mapij\.example\.test/.test(req.url())) mapijRequests.push(req.url());
    });

    await page.keyboard.press(' ');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);

    expect(gcrsRequests).toEqual([]);
    expect(mapijRequests).toEqual([]);
  });

  test('Space preventDefault: does not scroll the host page', async ({ page }) => {
    // Q.28.9: without preventDefault, Space with the canvas focused
    // could scroll the page (Space is the browser's default page-
    // down when nothing intercepts it). The keyboard handler must
    // call preventDefault before firing the synthetic click.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    // Add scrollable content below the viewer so a page-scroll
    // would be observable.
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '3000px';
      document.body.appendChild(spacer);
    });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press('ArrowUp'); // flip into keyboard-focus mode

    const before = await page.evaluate(() => window.scrollY);
    await page.keyboard.press(' ');
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => window.scrollY);
    expect(after).toBe(before);
  });

  test('keyboard-triggered query sends integer I/J (matches mouse path; WMS GetFeatureInfo requires it)', async ({
    page
  }) => {
    // Regression: mouse events report integer pixel coordinates, but
    // `map.project(map.getCenter())` \u2014 which the keyboard handler
    // uses to synthesise a click at the reticle \u2014 typically
    // returns fractional pixels. Some servers (GeoServer WMS
    // GetFeatureInfo) reject fractional `I` / `J` with an
    // `InvalidPoint` service exception. The click snapshot rounds
    // `iPx` / `jPx` at construction, so both mouse and keyboard
    // paths produce identical integer template substitution.
    await stubEmpty(page);
    const mapijRequests: string[] = [];
    page.on('request', (req: Request) => {
      if (/q-mapij\.example\.test/.test(req.url())) mapijRequests.push(req.url());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);
    await page.keyboard.press(' ');

    await expect.poll(() => mapijRequests.length).toBeGreaterThan(0);
    const params = new URLSearchParams(mapijRequests[0]!.split('?')[1]);
    const iStr = params.get('I');
    const jStr = params.get('J');
    expect(iStr).not.toBeNull();
    expect(jStr).not.toBeNull();
    // Integer-shaped (no decimal point).
    expect(iStr).toMatch(/^-?\d+$/);
    expect(jStr).toMatch(/^-?\d+$/);
    // And numerically equal to the rounded map centre in CSS pixels.
    const expected = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return { w: v.clientWidth, h: v.clientHeight };
    });
    expect(Number(iStr)).toBe(Math.round(expected.w / 2));
    expect(Number(jStr)).toBe(Math.round(expected.h / 2));
  });
});

/**
 * Arrow-key pan bindings. MapLibre's default keyboard handler is
 * disabled at renderer init so we can install the MapML.js parity
 * bindings on the viewer's canvas `keydown`:
 *
 *   - Arrow: pan by 80 CSS px (Leaflet default `keyboardPanDelta`).
 *   - Shift + Arrow: pan by 3\u00d7 the base step (bigger jump).
 *   - Ctrl  + Arrow: pan by 1/5 the base step (finer nudge).
 *   - `=`/`+`: zoom in; `-`/`_`: zoom out. Shift multiplies the
 *     zoom delta by 3.
 *
 * MapLibre's stock Shift+Arrow (change bearing / pitch) is
 * intentionally shadowed \u2014 authors who want tilt/rotate use the
 * NavigationControl compass or the API instead.
 */
test.describe('keyboard pan bindings (MapML.js parity)', () => {
  async function centreAfterKeydown(
    page: Page,
    press: () => Promise<void>
  ): Promise<{ before: { lng: number; lat: number }; after: { lng: number; lat: number } }> {
    const before = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    // Register a `moveend` listener BEFORE pressing the key so we
    // can't miss the event even when `panBy` completes synchronously
    // (duration: 0). Using `map.once('idle', \u2026)` after the fact was
    // flaky in the full suite \u2014 the idle event can fire before the
    // listener is attached when several tests share the page.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { once(e: string, cb: () => void): void } };
      };
      (window as unknown as { __panPromise: Promise<void> }).__panPromise =
        new Promise<void>((resolve) => {
          v.renderer.map.once('moveend', () => resolve());
        });
    });
    await press();
    await page.evaluate(() =>
      (window as unknown as { __panPromise: Promise<void> }).__panPromise
    );
    const after = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    return { before, after };
  }

  test('plain ArrowRight pans by the base step', async ({ page }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const { before, after } = await centreAfterKeydown(page, () =>
      page.keyboard.press('ArrowRight')
    );
    expect(after.lng).toBeGreaterThan(before.lng);
    // Lat should not change for a horizontal pan (within floating-
    // point tolerance).
    expect(Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
  });

  test('Shift+ArrowRight pans by a *larger* step than plain ArrowRight (MapML.js parity: 3\u00d7)', async ({
    page
  }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const plain = await centreAfterKeydown(page, () =>
      page.keyboard.press('ArrowRight')
    );
    // Reset to the same starting view so the two pans are comparable.
    await page.evaluate((start) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { setCenter(c: [number, number]): void } };
      };
      v.renderer.map.setCenter([start.lng, start.lat]);
    }, plain.before);
    const shift = await centreAfterKeydown(page, () =>
      page.keyboard.press('Shift+ArrowRight')
    );

    const plainDelta = plain.after.lng - plain.before.lng;
    const shiftDelta = shift.after.lng - shift.before.lng;
    expect(shiftDelta).toBeGreaterThan(plainDelta);
    // Ratio should be very close to 3 (Leaflet's Shift multiplier),
    // allowing for a small Mercator-projection non-linearity across
    // 240 vs. 80 CSS pixels.
    expect(shiftDelta / plainDelta).toBeGreaterThan(2.5);
    expect(shiftDelta / plainDelta).toBeLessThan(3.5);
  });

  test('Ctrl+ArrowRight pans by a *smaller* step than plain ArrowRight (MapML.js parity: 1/5)', async ({
    page
  }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const plain = await centreAfterKeydown(page, () =>
      page.keyboard.press('ArrowRight')
    );
    await page.evaluate((start) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { setCenter(c: [number, number]): void } };
      };
      v.renderer.map.setCenter([start.lng, start.lat]);
    }, plain.before);
    const ctrl = await centreAfterKeydown(page, () =>
      page.keyboard.press('Control+ArrowRight')
    );

    const plainDelta = plain.after.lng - plain.before.lng;
    const ctrlDelta = ctrl.after.lng - ctrl.before.lng;
    expect(ctrlDelta).toBeGreaterThan(0);
    expect(ctrlDelta).toBeLessThan(plainDelta);
    // Ratio should be very close to 1/5 (0.2).
    expect(plainDelta / ctrlDelta).toBeGreaterThan(4);
    expect(plainDelta / ctrlDelta).toBeLessThan(6);
  });

  test('Shift+ArrowUp does NOT tilt the map (MapLibre default is shadowed)', async ({
    page
  }) => {
    // MapLibre's stock keyboard handler binds Shift+Arrow to
    // pitch/bearing changes. Our replacement pans instead. Assert
    // pitch stays 0 after Shift+ArrowUp.
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const initialPitch = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getPitch(): number; once(e: string, cb: () => void): void } };
      };
      (window as unknown as { __pitchPromise: Promise<void> }).__pitchPromise =
        new Promise<void>((resolve) => {
          v.renderer.map.once('idle', () => resolve());
        });
      return v.renderer.map.getPitch();
    });

    await page.keyboard.press('Shift+ArrowUp');
    // Give MapLibre a full render frame — if our handler panned
    // instead of pitching, moveend fires and idle follows. If (bug)
    // MapLibre's stock handler applied a pitch change, idle also
    // follows. Either way idle settles the assertion.
    await page.evaluate(() =>
      Promise.race([
        (window as unknown as { __pitchPromise: Promise<void> }).__pitchPromise,
        new Promise<void>((r) => setTimeout(r, 300))
      ])
    );

    const finalPitch = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getPitch(): number } };
      };
      return v.renderer.map.getPitch();
    });
    expect(finalPitch).toBe(initialPitch);
  });

  test('`=`/`+` zooms in; `-`/`_` zooms out; Shift+`=` zooms in by 3', async ({
    page
  }) => {
    await stubEmpty(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await focusCanvas(page);

    const readZoom = async (): Promise<number> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getZoom(): number } };
        };
        return v.renderer.map.getZoom();
      });
    const armZoomEnd = async (): Promise<void> => {
      await page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { once(e: string, cb: () => void): void } };
        };
        (window as unknown as { __zoomPromise: Promise<void> }).__zoomPromise =
          new Promise<void>((resolve) => {
            v.renderer.map.once('zoomend', () => resolve());
          });
      });
    };
    const awaitZoomEnd = async (): Promise<void> => {
      await page.evaluate(() =>
        (window as unknown as { __zoomPromise: Promise<void> }).__zoomPromise
      );
    };

    const z0 = await readZoom();
    await armZoomEnd();
    await page.keyboard.press('=');
    await awaitZoomEnd();
    const z1 = await readZoom();
    expect(Math.round(z1 - z0)).toBe(1);

    await armZoomEnd();
    await page.keyboard.press('-');
    await awaitZoomEnd();
    const z2 = await readZoom();
    expect(Math.round(z2 - z1)).toBe(-1);

    await armZoomEnd();
    await page.keyboard.press('Shift+=');
    await awaitZoomEnd();
    const z3 = await readZoom();
    expect(Math.round(z3 - z2)).toBe(3);
  });
});
