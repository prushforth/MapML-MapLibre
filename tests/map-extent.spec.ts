import { expect, test, type Page } from '@playwright/test';

/**
 * Element-level tests for `<map-extent>` and its `<map-input>` / `<map-link>`
 * children. Replaces the observable parts of the upstream MapML.js suites
 * `test/e2e/elements/map-extent/{map-extent,handleChange-bug}.test.js` and
 * `test/e2e/layers/multipleExtents.test.js` — the upstream tests probe
 * Leaflet internals (`_extentLayer._container`, `_layerControlHTML`, …)
 * that we don't expose; here we assert against the public custom-element
 * API and observable MapLibre layer state.
 *
 * Fixture: [demo/map-extent.html](../demo/map-extent.html) — one
 * `<map-layer>` with three `<map-extent>` siblings: visible-checked,
 * checked-but-hidden, and second-visible. A `<template>` provides a
 * fourth extent for dynamic-add tests.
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
  test('initial state: all checked extents render regardless of `hidden`', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);

    // Per the MapML spec, `hidden` on `<map-extent>` hides the item
    // from the layer control but does NOT affect rendering \u2014 all
    // three tile layers are `checked` so all three should render.
    const snap = await rasterLayers(page);
    expect(snap).toHaveLength(3);
    expect(snap.filter((l) => l.visibility === 'visible')).toHaveLength(3);
  });

  test('extent.checked = false hides its renderer layer; reverting restores it', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);

    expect(
      (await rasterLayers(page)).filter((l) => l.visibility === 'visible')
    ).toHaveLength(3);

    await page.evaluate(() => {
      const ext = document.querySelector(
        'map-extent[data-testid="ext-visible"]'
      ) as unknown as { checked: boolean };
      ext.checked = false;
    });
    expect(
      (await rasterLayers(page)).filter((l) => l.visibility === 'visible')
    ).toHaveLength(2);

    await page.evaluate(() => {
      const ext = document.querySelector(
        'map-extent[data-testid="ext-visible"]'
      ) as unknown as { checked: boolean };
      ext.checked = true;
    });
    expect(
      (await rasterLayers(page)).filter((l) => l.visibility === 'visible')
    ).toHaveLength(3);
  });

  test('extent.hidden = false reveals a previously hidden extent in the control (rendering unaffected)', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);

    // Rendering: all three checked extents render regardless of `hidden`.
    expect(
      (await rasterLayers(page)).filter((l) => l.visibility === 'visible')
    ).toHaveLength(3);

    const control = page.locator('.mapml-layer-control');
    await control.hover();
    const item = control.locator('fieldset.mapml-layer-item').first();
    await item
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();

    // Layer control: hidden extent is excluded from the grouped-extents fieldset.
    await expect(item.locator('fieldset.mapml-layer-extent')).toHaveCount(2);

    await page.evaluate(() => {
      const ext = document.querySelector(
        'map-extent[data-testid="ext-hidden"]'
      ) as HTMLElement;
      ext.removeAttribute('hidden');
    });

    // Removing `hidden` triggers a control rebuild via
    // `mapml:layerschanged`; the sub-layer fieldset count now
    // reflects all three extents.
    await expect(item.locator('fieldset.mapml-layer-extent')).toHaveCount(3);

    // Rendering count didn't change \u2014 all three were rendering all along.
    expect(
      (await rasterLayers(page)).filter((l) => l.visibility === 'visible')
    ).toHaveLength(3);
  });

  test('extent label reflects to the control name span; removing the attribute falls back to locale.dfExtent', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);

    const control = page.locator('.mapml-layer-control');
    await control.hover();
    const item = control.locator('fieldset.mapml-layer-item').first();
    await item
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();

    const firstExtName = item
      .locator('fieldset.mapml-layer-extent')
      .first()
      .locator('.mapml-extent-item-name');
    await expect(firstExtName).toHaveText('Visible');

    await page.evaluate(() => {
      document
        .querySelector('map-extent[data-testid="ext-visible"]')!
        .removeAttribute('label');
    });
    // The control rebuilds on `label` change via `notifyLayersChanged`;
    // re-acquire the name span. Fallback is `locale.dfExtent`
    // ("Sub-layer" in English) — matches MapML.js's default.
    await expect(
      item.locator('fieldset.mapml-layer-extent').first().locator('.mapml-extent-item-name')
    ).toHaveText('Sub-layer');
  });

  test('programmatic extent.remove() removes its renderer layer', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);

    await page.evaluate(() => {
      document.querySelector('map-extent[data-testid="ext-second"]')!.remove();
    });

    await waitForRasterLayerCount(page, 2);
  });

  test('dynamically appended <map-extent> registers a renderer layer', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="extra-extent"]'
      ) as HTMLTemplateElement;
      const layer = document.querySelector('map-layer[data-testid="lyr-a"]') as HTMLElement;
      layer.appendChild(tpl.content.cloneNode(true));
    });

    await waitForRasterLayerCount(page, 4);
  });

  test('removing and re-inserting a <map-layer> via outerHTML does not throw', async ({ page }) => {
    // Upstream analogue: test/e2e/elements/map-extent/handleChange-bug.test.js.
    // Regression sentinel for ancestor caching at connect-time so that
    // disconnectedCallback can still find its viewer/layer.
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`${err.message}\n${err.stack ?? ''}`));

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForRasterLayerCount(page, 3);

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      const layer = viewer.querySelector('map-layer[data-testid="lyr-a"]') as HTMLElement;
      const html = layer.outerHTML;
      layer.remove();
      viewer.insertAdjacentHTML('afterbegin', html);
    });

    // Wait for the re-inserted layer to register its three extents again.
    await waitForRasterLayerCount(page, 3);
    expect(errors, errors.join('\n')).toEqual([]);
  });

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
