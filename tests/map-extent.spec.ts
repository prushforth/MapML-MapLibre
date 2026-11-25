import { expect, test, type Page } from './hermetic-test';

/**
 * `<map-link rel="tile">` outside a `<map-extent>`: the port warns and
 * registers no renderer layer.
 *
 * The rest of this file (hidden, label, checked, removing and adding
 * extents) moved to mapml-test's cross-port suite,
 * test/e2e/elements/map-extent/map-extent.test.js.
 *
 * Fixture: [demo/map-extent.html](../demo/map-extent.html).
 */

const FIXTURE = '/demo/map-extent.html';

interface LayerSnapshot {
  id: string;
  visibility: string;
}

async function rasterLayers(page: Page): Promise<LayerSnapshot[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): { layers: Array<{ id: string }> };
          getLayoutProperty(id: string, prop: string): unknown;
        };
      };
    };
    const map = v.renderer.map;
    return map.getStyle().layers
      .filter((l) => l.id.startsWith('map-link-'))
      .map((l) => ({
        id: l.id,
        visibility:
          (map.getLayoutProperty(l.id, 'visibility') as string | undefined) ?? 'visible'
      }));
  });
}

async function waitForRasterLayerCount(page: Page, count: number): Promise<void> {
  await page.waitForFunction((expected) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer?: { map?: { getStyle?(): { layers?: Array<{ id: string }> } | undefined } };
    };
    const style = v?.renderer?.map?.getStyle?.();
    const layers = style?.layers ?? [];
    return layers.filter((l) => l.id.startsWith('map-link-')).length === expected;
  }, count);
}

test.describe('map-extent', () => {
  test('<map-link rel="tile"> with no <map-extent> ancestor warns and registers nothing', async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'warning') warnings.push(m.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);
    const before = (await rasterLayers(page)).length;

    await page.evaluate(() => {
      const layer = document.querySelector('map-layer[data-testid="lyr-a"]') as HTMLElement;
      const link = document.createElement('map-link');
      link.setAttribute('rel', 'tile');
      link.setAttribute('type', 'image/png');
      link.setAttribute('tref', 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
      layer.appendChild(link);
    });

    // The link's #apply runs synchronously up to the `await whenReady()`,
    // which has already resolved by now — but allow a microtask for the
    // warning to surface before we read.
    await page.waitForFunction(() =>
      // eslint-disable-next-line no-console
      true
    );
    expect((await rasterLayers(page)).length).toBe(before);
    expect(
      warnings.some(
        (w) => /<map-link rel="tile">/.test(w) && /<map-extent>/.test(w)
      ),
      warnings.join('\n')
    ).toBe(true);
  });
});
