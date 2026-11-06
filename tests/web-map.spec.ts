/**
 * `<map is="web-map">` — the customized built-in viewer.
 *
 * Ports MapML.js's `test/e2e/api/domApi-web-map.test.js` scenarios:
 * the element upgrades, hosts its map chrome on a child div's shadow
 * root, honours the default object size + width/height attributes, and
 * its MapML children resolve it as their owning viewer.
 */
import { test, expect, type Page } from '@playwright/test';

const DEFAULT = '[data-testid="default-size"]';
const SIZED = '[data-testid="sized"]';

/** The shadow root of a web-map lives on its `div.mapml-web-map` child. */
async function renderRootChildCount(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel) as HTMLElement & {
      renderRoot: ShadowRoot | null;
    };
    return el.renderRoot?.childElementCount ?? -1;
  }, selector);
}

test.describe('<map is="web-map">', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/demo/web-map.html', { waitUntil: 'networkidle' });
  });

  test('upgrades and hosts the map on a child div shadow root', async ({ page }) => {
    // `<map>` can't be a shadow host, so the chrome lives on a child div.
    await expect(page.locator(`${DEFAULT} > div.mapml-web-map`)).toHaveCount(1);
    expect(await page.evaluate((sel) => document.querySelector(sel)!.shadowRoot, DEFAULT)).toBeNull();
    expect(await renderRootChildCount(page, DEFAULT)).toBeGreaterThan(0);
    await expect(page.locator(`${DEFAULT} canvas.maplibregl-canvas`)).toHaveCount(1);
  });

  test('applies the 300x150 default object size', async ({ page }) => {
    const box = await page.locator(DEFAULT).boundingBox();
    // 2px inset border on each axis, per the UA-iframe-like default.
    expect(box?.width).toBeCloseTo(304, 0);
    expect(box?.height).toBeCloseTo(154, 0);
  });

  test('honours width / height attributes', async ({ page }) => {
    const box = await page.locator(SIZED).boundingBox();
    expect(box?.width).toBeCloseTo(604, 0);
    expect(box?.height).toBeCloseTo(404, 0);

    await page.evaluate((sel) => {
      document.querySelector(sel)!.setAttribute('width', '350');
    }, SIZED);
    await expect
      .poll(async () => (await page.locator(SIZED).boundingBox())?.width)
      .toBeCloseTo(354, 0);
  });

  test('exposes the same element API as <mapml-viewer>', async ({ page }) => {
    const state = await page.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLElement & {
        zoom: number;
        lat: number;
        lon: number;
        projection: string;
        layers: readonly HTMLElement[];
        areas: HTMLCollectionOf<HTMLAreaElement>;
        extent: unknown;
      };
      return {
        zoom: el.zoom,
        lat: el.lat,
        lon: el.lon,
        projection: el.projection,
        layerCount: el.layers.length,
        areaCount: el.areas.length,
        hasExtent: el.extent !== null
      };
    }, SIZED);
    expect(state).toEqual({
      zoom: 10,
      lat: 45.4,
      lon: -75.7,
      projection: 'OSMTILE',
      layerCount: 2,
      areaCount: 0,
      hasExtent: true
    });
  });

  test('MapML children resolve the web-map as their viewer', async ({ page }) => {
    const resolved = await page.evaluate((sel) => {
      const map = document.querySelector(sel)!;
      const layer = map.querySelector('map-layer') as HTMLElement & {
        viewer: HTMLElement | null;
      };
      const feature = map.querySelector('map-feature') as HTMLElement & {
        viewer: HTMLElement | null;
      };
      const input = map.querySelector('map-input') as HTMLElement & {
        getMapEl: () => HTMLElement | null;
      };
      return {
        layer: layer.viewer === map,
        feature: feature.viewer === map,
        input: input.getMapEl() === map
      };
    }, SIZED);
    expect(resolved).toEqual({ layer: true, feature: true, input: true });
  });

  test('installs controls in the render root', async ({ page }) => {
    await expect(page.locator(`${SIZED} .mapml-layer-control`)).toHaveCount(1);
    // Controls are created either way; without `controls` they are hidden.
    await expect(page.locator(`${DEFAULT} .mapml-layer-control`)).toBeHidden();
  });

  test('mirrors <map-caption> into aria-label', async ({ page }) => {
    await expect(page.locator(SIZED)).toHaveAttribute('aria-label', 'Ottawa, 600×400');
  });

  test('hides light-DOM MapML children', async ({ page }) => {
    const display = await page.evaluate((sel) => {
      const layer = document.querySelector(`${sel} map-layer`)!;
      return getComputedStyle(layer).display;
    }, SIZED);
    expect(display).toBe('none');
  });

  test('tears down the render root on disconnect', async ({ page }) => {
    await page.evaluate((sel) => document.querySelector(sel)!.remove(), DEFAULT);
    await expect(page.locator(`${DEFAULT} > div.mapml-web-map`)).toHaveCount(0);
  });
});
