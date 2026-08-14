import { expect, test, type Page } from '@playwright/test';

/**
 * `<map-layer media="...">` — the "REALLY disabled" gate.
 *
 * Ports MapML.js's
 * `test/e2e/elements/map-layer/map-layer-media.test.js` shape onto
 * MapML-MapLibre. Unlike `<map-link media>` (which flips the link's
 * `disabled` attribute and lets the extent/layer tally cascade) and
 * `<map-style media>` (which flips the style aggregator's
 * `isActive` contribution filter), a media-mismatched `<map-layer>`
 * must fully drop off both:
 *   1. The layer control — no fieldset for it.
 *   2. The renderer — its group is detached from `renderer.root`
 *      so nothing paints, and any in-flight `<map-layer src=...>`
 *      fetch is aborted via `#remoteLoadToken`.
 *
 * Matches MapML.js's `<map-layer>._registerMediaQuery` +
 * `_onRemove` / `_onAdd` semantic: "the layer should not be
 * present on the map, nor in the layer control, and it should not
 * fetch stuff or be active in any way." The `disabled` attribute
 * is written as a state marker so authors can observe the flip.
 *
 * Fixture: [demo/map-layer-media.html](../demo/map-layer-media.html).
 * Uses OSMTILE + inline `<map-feature>` children (upstream uses
 * CBMTILE + a `<map-layer src=...>`; neither is a v1 target for the
 * shape being pinned here).
 */

const FIXTURE = '/demo/map-layer-media.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement & {
      whenReady?: () => Promise<void>;
    };
    return v.whenReady?.();
  });
}

/**
 * Returns whether the layer's fieldset is currently rendered in the
 * viewer's layer control. Reads the `label` attribute of the layer
 * and looks for a matching `.mapml-layer-item-name` inside the
 * `.mapml-layer-control`.
 */
async function isInLayerControl(page: Page, testid: string): Promise<boolean> {
  return page.evaluate((id) => {
    const layer = document.querySelector(
      `map-layer[data-testid="${id}"]`
    ) as HTMLElement | null;
    if (!layer) return false;
    const label = layer.getAttribute('label') ?? '';
    const viewer = document.querySelector('mapml-viewer') as HTMLElement;
    const items =
      viewer.shadowRoot?.querySelectorAll('.mapml-layer-item-name') ?? [];
    for (const el of Array.from(items)) {
      if ((el.textContent ?? '').trim() === label) return true;
    }
    return false;
  }, testid);
}

test.describe('<map-layer media="…">', () => {
  test('initial matching media query keeps the layer enabled and in the layer control', async ({ page }) => {
    await gotoFixture(page);
    const layer = page.getByTestId('initial-mq');
    // Fixture zoom is 2, query is `(0 <= map-zoom <= 3)` → matches.
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
    expect(await isInLayerControl(page, 'initial-mq')).toBe(true);
  });

  test('a layer with no media stays enabled when the map zooms', async ({ page }) => {
    await gotoFixture(page);
    const layer = page.getByTestId('no-initial-mq');
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45, -75, 4);
    });
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
  });

  test('setting a non-matching media disables + removes from the layer control', async ({ page }) => {
    await gotoFixture(page);
    // First move to zoom 4 so `(0 <= map-zoom <= 3)` no longer matches
    // once we install it on `no-initial-mq`.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45, -75, 4);
    });

    const layer = page.getByTestId('no-initial-mq');
    expect(await isInLayerControl(page, 'no-initial-mq')).toBe(true);

    await layer.evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '(0 <= map-zoom <= 3)';
    });

    await expect(layer).toHaveAttribute('disabled', '');
    // Give the layer control a paint frame to rebuild.
    await page.waitForFunction(async () => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      const items = viewer.shadowRoot?.querySelectorAll(
        '.mapml-layer-item-name'
      );
      return (
        !!items &&
        !Array.from(items).some((el) =>
          (el.textContent ?? '').includes('no-initial-mq layer')
        )
      );
    });
    expect(await isInLayerControl(page, 'no-initial-mq')).toBe(false);
  });

  test('removing a non-matching media re-enables + re-adds to the layer control', async ({ page }) => {
    await gotoFixture(page);
    // Same drive as the previous test to reach the disabled state.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45, -75, 4);
    });
    const layer = page.getByTestId('no-initial-mq');
    await layer.evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '(0 <= map-zoom <= 3)';
    });
    await expect(layer).toHaveAttribute('disabled', '');

    // Remove the media attribute — should re-enable.
    await layer.evaluate((el: Element) => el.removeAttribute('media'));
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
    await page.waitForFunction(async () => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      const items = viewer.shadowRoot?.querySelectorAll(
        '.mapml-layer-item-name'
      );
      return (
        !!items &&
        Array.from(items).some((el) =>
          (el.textContent ?? '').includes('no-initial-mq layer')
        )
      );
    });
    expect(await isInLayerControl(page, 'no-initial-mq')).toBe(true);
  });

  test('empty / whitespace-only media matches unconditionally', async ({ page }) => {
    await gotoFixture(page);
    // Drive to zoom 4 first, then apply a whitespace-only media —
    // should still be enabled.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45, -75, 4);
    });
    const layer = page.getByTestId('no-initial-mq');
    await layer.evaluate((el: Element) => el.setAttribute('media', '   '));
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
  });

  test('invalid media query is treated as non-matching (layer disabled)', async ({ page }) => {
    await gotoFixture(page);
    const layer = page.getByTestId('no-initial-mq');
    await layer.evaluate((el: Element) => el.setAttribute('media', '(foo '));
    await expect(layer).toHaveAttribute('disabled', '', { timeout: 3000 });
    expect(await isInLayerControl(page, 'no-initial-mq')).toBe(false);
  });

  test('zoom flip drives the initial-mq layer between enabled and disabled', async ({ page }) => {
    await gotoFixture(page);
    const layer = page.getByTestId('initial-mq');
    await expect(layer).not.toHaveAttribute('disabled', /.*/);

    // Zoom past the query threshold — layer disables.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45, -75, 5);
    });
    await expect(layer).toHaveAttribute('disabled', '');
    expect(await isInLayerControl(page, 'initial-mq')).toBe(false);

    // Zoom back inside — layer re-enables.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45, -75, 2);
    });
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
    expect(await isInLayerControl(page, 'initial-mq')).toBe(true);
  });
});
