import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * `<mapml-viewer view>` presentation modes + the opt-in view-toggle
 * control (`controlslist="view"`).
 *
 * Covers:
 *  - the `view` / `bearing` / `pitch` init-only attributes,
 *  - the toggle control's install gating + cycling behaviour,
 *  - history recording / restoration across view switches (back / forward),
 *  - `map` view pinning the camera flat + dropping bearing / pitch markup.
 *
 * Fixture: `/demo/view-modes.html`
 *   <mapml-viewer view="perspective" lat="45.4" lon="-75.7" zoom="4"
 *                 pitch="55" bearing="20" controls controlslist="view">
 */

const FIXTURE = '/demo/view-modes.html';
const NO_TOGGLE_FIXTURE = '/demo/';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

type ViewerProbe = HTMLElement & {
  view: string;
  pitch: number;
  bearing: number;
  historyLength: number;
  historyIndex: number;
  setView(o: {
    view?: string;
    lat?: number;
    lon?: number;
    zoom?: number;
    bearing?: number;
    pitch?: number;
  }): void;
  back(): void;
  forward(): void;
  renderer: { map: { once(e: string, cb: () => void): void; loaded(): boolean } };
};

async function stubTiles(page: Page): Promise<void> {
  await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
  );
}

async function waitForReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as ViewerProbe;
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

/** Await one `moveend`, then a short settle so a follow-up op doesn't
 *  overlap the globe projection transition's late frames. */
async function settleAfter(
  page: Page,
  run: (v: ViewerProbe) => void
): Promise<void> {
  await page.evaluate(
    async (runStr) => {
      const v = document.querySelector('mapml-viewer') as unknown as ViewerProbe;
      const fn = new Function('v', `(${runStr})(v)`) as (x: ViewerProbe) => void;
      await new Promise<void>((resolve) => {
        v.renderer.map.once('moveend', () => resolve());
        fn(v);
      });
    },
    run.toString()
  );
  await page.waitForTimeout(80);
}

function readState(page: Page): Promise<{
  view: string;
  pitch: number;
  bearing: number;
  hasPitchAttr: boolean;
  hasBearingAttr: boolean;
  historyLength: number;
  historyIndex: number;
}> {
  return page.locator('mapml-viewer').evaluate((el) => {
    const v = el as unknown as ViewerProbe;
    return {
      view: v.view,
      pitch: Math.round(v.pitch),
      bearing: Math.round(v.bearing),
      hasPitchAttr: el.hasAttribute('pitch'),
      hasBearingAttr: el.hasAttribute('bearing'),
      historyLength: v.historyLength,
      historyIndex: v.historyIndex
    };
  });
}

test.describe('view attributes + toggle control', () => {
  test.beforeEach(async ({ page }) => {
    await stubTiles(page);
  });

  test('initial view="perspective" is reflected with authored pitch', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    const viewer = page.locator('mapml-viewer');
    await expect(viewer).toHaveAttribute('view', 'perspective');
    const state = await readState(page);
    expect(state.view).toBe('perspective');
    expect(state.pitch).toBe(55);
  });

  test('controlslist="view" installs the toggle showing the current view', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    const btn = page.locator('mapml-viewer .mapml-view-button button');
    await expect(btn).toHaveCount(1);
    // Sits below the layer control in the top-right well.
    await expect(page.locator('mapml-viewer .mapml-layer-control')).toHaveCount(1);
    // Current view = perspective -> icon hook + label reflect it.
    await expect(page.locator('mapml-viewer .mapml-view-button-icon')).toHaveClass(
      /mapml-view-icon-perspective/
    );
    await expect(btn).toHaveAttribute('aria-label', /Perspective \(Map\)/);
  });

  test('the toggle is absent without the "view" token', async ({ page }) => {
    await page.goto(NO_TOGGLE_FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect(page.locator('mapml-viewer .mapml-view-button')).toHaveCount(0);
  });

  test('clicking the toggle cycles perspective -> map -> globe -> perspective', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    const viewer = page.locator('mapml-viewer');
    const btn = page.locator('mapml-viewer .mapml-view-button button');
    const icon = page.locator('mapml-viewer .mapml-view-button-icon');

    // force: the tilted / globe camera repaints continuously, so
    // Playwright's default stability wait would time out.
    await btn.click({ force: true });
    await expect(viewer).toHaveAttribute('view', 'map');
    await expect(icon).toHaveClass(/mapml-view-icon-map/);
    await expect(btn).toHaveAttribute('aria-label', /Map \(Globe\)/);

    await btn.click({ force: true });
    await expect(viewer).toHaveAttribute('view', 'globe');
    await expect(icon).toHaveClass(/mapml-view-icon-globe/);

    await btn.click({ force: true });
    await expect(viewer).toHaveAttribute('view', 'perspective');
    await expect(icon).toHaveClass(/mapml-view-icon-perspective/);
  });

  test('switching to map view flattens the camera and drops bearing / pitch markup', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    await settleAfter(page, (v) => v.setView({ view: 'map' }));
    const state = await readState(page);
    expect(state.view).toBe('map');
    expect(state.pitch).toBe(0);
    expect(state.bearing).toBe(0);
    expect(state.hasPitchAttr).toBe(false);
    expect(state.hasBearingAttr).toBe(false);
  });

  test('view attribute is live: setAttribute and .view = switch the regime', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    const viewer = page.locator('mapml-viewer');

    // Author setAttribute('view', …) is honoured — no longer write-once.
    await settleAfter(page, (v) => {
      (v as unknown as HTMLElement).setAttribute('view', 'globe');
    });
    let s = await readState(page);
    expect(s.view).toBe('globe');
    await expect(viewer).toHaveAttribute('view', 'globe');

    // The `.view =` setter switches into perspective and, like setView,
    // seeds the target view's default pitch on the fresh switch.
    await settleAfter(page, (v) => {
      v.view = 'perspective';
    });
    s = await readState(page);
    expect(s.view).toBe('perspective');
    expect(s.pitch).toBe(60);
    await expect(viewer).toHaveAttribute('view', 'perspective');
  });

  test('perspective view seeds its 60deg default pitch when none is given', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    // Leave perspective for map, then return without an explicit pitch.
    await settleAfter(page, (v) => v.setView({ view: 'map' }));
    await settleAfter(page, (v) => v.setView({ view: 'perspective' }));
    const state = await readState(page);
    expect(state.view).toBe('perspective');
    expect(state.pitch).toBe(60);
  });

  test('history records each view switch and back / forward restore view + pitch', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);

    const start = await readState(page);
    expect(start.historyLength).toBe(1);
    expect(start.historyIndex).toBe(0);
    expect(start.view).toBe('perspective');

    // Build: perspective(initial) -> globe -> map -> perspective.
    await settleAfter(page, (v) => v.setView({ view: 'globe' }));
    await settleAfter(page, (v) => v.setView({ view: 'map' }));
    await settleAfter(page, (v) => v.setView({ view: 'perspective' }));

    const built = await readState(page);
    expect(built.historyLength).toBe(4);
    expect(built.historyIndex).toBe(3);
    expect(built.view).toBe('perspective');
    expect(built.pitch).toBe(60);

    // Back through the chain: index decrements cleanly, views restore.
    await settleAfter(page, (v) => v.back());
    let s = await readState(page);
    expect(s.historyIndex).toBe(2);
    expect(s.view).toBe('map');
    expect(s.pitch).toBe(0);

    await settleAfter(page, (v) => v.back());
    s = await readState(page);
    expect(s.historyIndex).toBe(1);
    expect(s.view).toBe('globe');

    await settleAfter(page, (v) => v.back());
    s = await readState(page);
    expect(s.historyIndex).toBe(0);
    expect(s.view).toBe('perspective');
    // The initial entry preserved the authored pitch (55), not the 60 default.
    expect(s.pitch).toBe(55);
    // Length never grew during traversal.
    expect(s.historyLength).toBe(4);

    // Forward restores the outbound order.
    await settleAfter(page, (v) => v.forward());
    s = await readState(page);
    expect(s.historyIndex).toBe(1);
    expect(s.view).toBe('globe');

    await settleAfter(page, (v) => v.forward());
    s = await readState(page);
    expect(s.historyIndex).toBe(2);
    expect(s.view).toBe('map');
  });

  test('deprecated projection="GLOBE" resolves the view to globe', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    // Inject a fresh viewer that uses the legacy alias.
    await page.evaluate(() => {
      const el = document.createElement('mapml-viewer');
      el.setAttribute('projection', 'GLOBE');
      el.setAttribute('lat', '0');
      el.setAttribute('lon', '0');
      el.setAttribute('zoom', '1');
      el.id = 'legacy';
      document.body.appendChild(el);
    });
    const legacyView = await page.evaluate(
      () => (document.getElementById('legacy') as unknown as ViewerProbe).view
    );
    expect(legacyView).toBe('globe');
  });

  test('globe initial view centers the authored latitude at the viewport center', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForReady(page);
    // Fresh globe viewer at a far-northern latitude. The center *pixel*
    // must unproject back to that latitude — guards against the globe
    // camera initialising at latitude 0 (equator) until the first
    // explicit camera command (the construction-time race #initialView's
    // re-assert jumpTo defends against).
    await page.evaluate(() => {
      const el = document.createElement('mapml-viewer');
      el.setAttribute('view', 'globe');
      el.setAttribute('lat', '62.63046122387744');
      el.setAttribute('lon', '-101.98858304311011');
      el.setAttribute('zoom', '1');
      el.id = 'northglobe';
      el.style.width = '500px';
      el.style.height = '500px';
      document.body.appendChild(el);
    });
    await page.locator('#northglobe canvas.maplibregl-canvas').waitFor();
    const centerLat = await page.evaluate(async () => {
      const v = document.getElementById('northglobe') as unknown as ViewerProbe & {
        whenReady(): Promise<void>;
        renderer: { map: { getContainer(): HTMLElement; unproject(p: [number, number]): { lat: number } } };
      };
      await v.whenReady();
      const map = v.renderer.map;
      const c = map.getContainer();
      return map.unproject([c.clientWidth / 2, c.clientHeight / 2]).lat;
    });
    expect(centerLat).toBeGreaterThan(55);
  });
});
