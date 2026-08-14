import { expect, test, type Page } from '@playwright/test';

/**
 * Port of MapML.js's
 * `test/e2e/elements/map-extent/map-extent-checked-ordering.test.js`.
 *
 * Regression target from upstream issue Maps4HTML/MapML.js#935:
 * cycling the `checked` attribute on a `<map-extent>` via the layer
 * control must **NOT** change the extent's z-order in the map stack
 * or its fieldset order in the settings panel. The visible extent
 * must reappear in exactly the same slot it left.
 *
 * Fixture: [demo/layer-reorder.html](../demo/layer-reorder.html) —
 * `#layer-three` carries two `<map-extent>` siblings (`#extent-a` +
 * `#extent-b`) each with one `<map-link rel="tile">`, so each extent
 * installs exactly one MapLibre raster layer. DOM order = z-order
 * (bottom → top): `extent-a` under `extent-b` after mount, and that
 * relationship must survive both cycle-checked and a drag-reorder
 * + cycle-checked sequence.
 *
 * We assert against the MapLibre layer stack rather than the
 * Leaflet `_extentLayer._container.style.zIndex` that upstream
 * inspects — same semantic (DOM-order-is-z-order preserved) via
 * the renderer's own truth.
 */

const FIXTURE = '/demo/layer-reorder.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Wait for the renderer to install both extents' raster layers.
  await page.locator('mapml-viewer').evaluate(async (host) => {
    const v = host as HTMLElement & { renderer?: { whenReady(): Promise<void> } };
    if (v.renderer) await v.renderer.whenReady();
  });
}

/**
 * Read the renderer layer id owned by the extent selected by `id`.
 * Each extent in the fixture registers exactly one raster layer, so
 * `childLayerIds()` yields a single id we can compare against
 * MapLibre's style-layer order.
 */
async function extentRenderId(page: Page, id: string): Promise<string> {
  return page.evaluate((extentId) => {
    const ext = document.querySelector(
      `map-extent#${extentId}`
    ) as unknown as { childLayerIds(): IterableIterator<string> };
    const ids = Array.from(ext.childLayerIds());
    if (ids.length !== 1) {
      throw new Error(
        `extent #${extentId} has ${ids.length} renderer layers; expected 1`
      );
    }
    return ids[0]!;
  }, id);
}

/**
 * Return the MapLibre style-layer ids in stacking order (bottom → top).
 */
async function styleLayerOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
    };
    return v.renderer.map.getStyle().layers.map((l) => l.id);
  });
}

/**
 * Return the labels of `<map-extent>` fieldsets inside `#layer-three`'s
 * settings panel in visual (top → bottom) order — same order the drag
 * helper reads. Scoped to Layer Three's own fieldset because the two
 * sibling layers each carry an unnamed `<map-extent>` (label falls
 * back to "Sub-layer") that would otherwise leak into the result.
 */
async function extentFieldsetLabels(page: Page): Promise<string[]> {
  return page.locator('mapml-viewer').evaluate((v) => {
    const shadow = (v as HTMLElement).shadowRoot!;
    const layerFieldsets = shadow.querySelectorAll(
      'fieldset.mapml-layer-item'
    );
    let target: Element | null = null;
    for (const fs of Array.from(layerFieldsets)) {
      const name = fs.querySelector('.mapml-layer-item-name')?.textContent ?? '';
      if (name.trim() === 'Layer Three') {
        target = fs;
        break;
      }
    }
    if (!target) return [];
    const extents = target.querySelectorAll('fieldset.mapml-layer-extent');
    return Array.from(extents).map((fs) =>
      (fs.querySelector('.mapml-extent-item-name')?.textContent ?? '').trim()
    );
  });
}

/**
 * Locate the checkbox for the extent fieldset carrying the given
 * label text (as rendered inside the layer's settings panel).
 */
function extentCheckbox(page: Page, label: string): ReturnType<Page['locator']> {
  return page
    .locator('mapml-viewer')
    .locator('fieldset.mapml-layer-extent', { hasText: label })
    .locator(':scope > .mapml-layer-item-properties input.leaflet-control-layers-selector');
}

async function openLayerThreeSettings(page: Page): Promise<void> {
  const viewer = page.locator('mapml-viewer');
  const control = viewer.locator('.mapml-layer-control');
  await control.hover();
  await expect(control).toHaveClass(/leaflet-control-layers-expanded/);
  // Layer Three is the only layer with sub-extents; open its settings.
  const layerThree = viewer.locator('fieldset.mapml-layer-item', {
    hasText: 'Layer Three'
  });
  await layerThree
    .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
    .click();
}

test.describe('<map-extent> checked-cycle preserves order', () => {
  test('cycling `checked` on an extent preserves MapLibre z-order and fieldset order', async ({
    page
  }) => {
    await gotoFixture(page);
    await openLayerThreeSettings(page);

    // Baseline: `extent-a` renders BELOW `extent-b` (DOM order =
    // z-order, so `extent-a` appears earlier in MapLibre's style-
    // layer array).
    const [aIdBefore, bIdBefore] = await Promise.all([
      extentRenderId(page, 'extent-a'),
      extentRenderId(page, 'extent-b')
    ]);
    const stackBefore = await styleLayerOrder(page);
    expect(stackBefore.indexOf(aIdBefore)).toBeGreaterThanOrEqual(0);
    expect(stackBefore.indexOf(bIdBefore)).toBeGreaterThan(stackBefore.indexOf(aIdBefore));

    const labelsBefore = await extentFieldsetLabels(page);
    expect(labelsBefore).toEqual(['Extent A', 'Extent B']);

    // Uncheck + re-check `extent-a` via its layer-control checkbox
    // (the upstream regression: this used to demote the extent to
    // the top of the stack when re-added).
    const extACheckbox = extentCheckbox(page, 'Extent A');
    await extACheckbox.click(); // off
    await expect(extACheckbox).not.toBeChecked();
    await extACheckbox.click(); // back on
    await expect(extACheckbox).toBeChecked();

    // Renderer-layer id must be the same object (no teardown / re-add)
    // and its stack slot must be unchanged.
    const aIdAfter = await extentRenderId(page, 'extent-a');
    const bIdAfter = await extentRenderId(page, 'extent-b');
    expect(aIdAfter).toBe(aIdBefore);
    expect(bIdAfter).toBe(bIdBefore);

    const stackAfter = await styleLayerOrder(page);
    expect(stackAfter.indexOf(aIdAfter)).toBe(stackBefore.indexOf(aIdBefore));
    expect(stackAfter.indexOf(bIdAfter)).toBe(stackBefore.indexOf(bIdBefore));

    // Fieldset order under the settings panel must also be untouched
    // — the layer control is rebuilt only on `hidden` toggles, not
    // `checked` toggles, so cycle-checked mustn't collapse or resort
    // the panel.
    const labelsAfter = await extentFieldsetLabels(page);
    expect(labelsAfter).toEqual(labelsBefore);
  });

  test('after a drag-reorder, cycling `checked` preserves the new order', async ({
    page
  }) => {
    await gotoFixture(page);
    await openLayerThreeSettings(page);

    // Programmatically swap the two extents (same viewer entry point
    // the drag helper uses on drop). Upstream drives this with mouse
    // events; the observable claim is the same either way, and the
    // pointer-drag path itself is covered by
    // `tests/layer-reorder.spec.ts`.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement & {
        applyExtentReorder(layer: Element, order: Element[]): void;
      };
      const parent = viewer.querySelector('#layer-three')!;
      const a = viewer.querySelector('#extent-a')!;
      const b = viewer.querySelector('#extent-b')!;
      viewer.applyExtentReorder(parent, [b, a]);
    });

    // After the reorder, `extent-b` should be BELOW `extent-a` in
    // MapLibre's stack (DOM order = z-order).
    const [aIdAfterReorder, bIdAfterReorder] = await Promise.all([
      extentRenderId(page, 'extent-a'),
      extentRenderId(page, 'extent-b')
    ]);
    const stackReordered = await styleLayerOrder(page);
    expect(stackReordered.indexOf(bIdAfterReorder)).toBeGreaterThanOrEqual(0);
    expect(stackReordered.indexOf(aIdAfterReorder)).toBeGreaterThan(
      stackReordered.indexOf(bIdAfterReorder)
    );

    // Cycle `checked` on `extent-a`. The stack slot for both extents
    // must survive — this is upstream's second-cycle assertion.
    const extACheckbox = extentCheckbox(page, 'Extent A');
    await extACheckbox.click(); // off
    await expect(extACheckbox).not.toBeChecked();
    await extACheckbox.click(); // back on
    await expect(extACheckbox).toBeChecked();

    const stackFinal = await styleLayerOrder(page);
    expect(stackFinal.indexOf(aIdAfterReorder)).toBe(
      stackReordered.indexOf(aIdAfterReorder)
    );
    expect(stackFinal.indexOf(bIdAfterReorder)).toBe(
      stackReordered.indexOf(bIdAfterReorder)
    );
  });
});
