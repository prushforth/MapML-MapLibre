import { expect, test, type Page } from '@playwright/test';

/**
 * Drag-to-reorder in the layer control moves both the fieldset in the
 * panel *and* the `<map-layer>` / `<map-extent>` in the light DOM,
 * and it re-stacks the MapLibre layers so DOM order = z-order.
 *
 * Ports the behavioural contract from MapML.js's mouse/touch drop
 * handler in `createLayerControlForLayer.js` and
 * `createLayerControlForExtent.js`. Instead of driving pointer events
 * (which are timing-sensitive and shadow-DOM-hostile) we exercise the
 * viewer API entry points (`applyLayerReorder`,
 * `applyExtentReorder`) that the drag helper invokes on drop — the
 * pointer plumbing is covered separately below.
 */

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Wait for the initial tile source registration to finish (the layer
  // control is populated after the first mapml:layerschanged
  // microtask fires).
  await page.locator('mapml-viewer').evaluate(async (host) => {
    const v = host as HTMLElement & { renderer?: { whenReady(): Promise<void> } };
    if (v.renderer) await v.renderer.whenReady();
  });
}

test.describe('layer drag-to-reorder', () => {
  test('applyLayerReorder swaps <map-layer> DOM order and MapLibre z-order', async ({ page }) => {
    await page.goto('/demo/layer-reorder.html');
    await waitForViewer(page);

    // Initial light-DOM order.
    const initialOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer'))
        .map((el) => el.id)
    );
    expect(initialOrder).toEqual(['layer-one', 'layer-two', 'layer-three']);

    // Snapshot renderer layer ids per <map-layer> before the reorder.
    const renderIdsByLayerBefore = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      const out: Record<string, string[]> = {};
      for (const l of viewer.querySelectorAll('map-layer')) {
        const el = l as unknown as { renderedLayerIds(): Iterable<string>; id: string };
        out[el.id] = Array.from(el.renderedLayerIds());
      }
      return out;
    });
    // Each of our three layers should have exactly one renderer layer.
    for (const id of ['layer-one', 'layer-two', 'layer-three']) {
      expect(renderIdsByLayerBefore[id]).toHaveLength(id === 'layer-three' ? 2 : 1);
    }

    // Move layer-one to the top of the stack: new order = [two, three, one].
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement & {
        applyLayerReorder(order: Element[]): void;
      };
      const l1 = viewer.querySelector('#layer-one')!;
      const l2 = viewer.querySelector('#layer-two')!;
      const l3 = viewer.querySelector('#layer-three')!;
      viewer.applyLayerReorder([l2, l3, l1]);
    });

    // Light-DOM order was rewritten.
    const newOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer'))
        .map((el) => el.id)
    );
    expect(newOrder).toEqual(['layer-two', 'layer-three', 'layer-one']);

    // Renderer ids per layer must be *stable* across the reorder — the
    // `data-moving` guard means the underlying MapLibre layers survive
    // the DOM move without teardown/re-add.
    const renderIdsByLayerAfter = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      const out: Record<string, string[]> = {};
      for (const l of viewer.querySelectorAll('map-layer')) {
        const el = l as unknown as { renderedLayerIds(): Iterable<string>; id: string };
        out[el.id] = Array.from(el.renderedLayerIds());
      }
      return out;
    });
    for (const id of ['layer-one', 'layer-two', 'layer-three']) {
      expect(renderIdsByLayerAfter[id]).toEqual(renderIdsByLayerBefore[id]);
    }

    // MapLibre's own layer stack has been restacked so it matches the
    // new DOM order (bottom → top).
    const mapLibreOrder = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement & {
        renderer: { map: { getStyle(): { layers: { id: string }[] } } };
      };
      return viewer.renderer.map.getStyle().layers.map((l) => l.id);
    });
    const expected = [
      ...renderIdsByLayerBefore['layer-two']!,
      ...renderIdsByLayerBefore['layer-three']!,
      ...renderIdsByLayerBefore['layer-one']!
    ];
    expect(mapLibreOrder).toEqual(expected);
  });

  test('applyExtentReorder swaps sibling <map-extent> DOM order within their parent <map-layer>', async ({ page }) => {
    await page.goto('/demo/layer-reorder.html');
    await waitForViewer(page);

    const initialExtentOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#layer-three > map-extent'))
        .map((el) => el.id)
    );
    expect(initialExtentOrder).toEqual(['extent-a', 'extent-b']);

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement & {
        applyExtentReorder(layer: Element, order: Element[]): void;
      };
      const parent = viewer.querySelector('#layer-three')!;
      const a = viewer.querySelector('#extent-a')!;
      const b = viewer.querySelector('#extent-b')!;
      viewer.applyExtentReorder(parent, [b, a]);
    });

    const newExtentOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#layer-three > map-extent'))
        .map((el) => el.id)
    );
    expect(newExtentOrder).toEqual(['extent-b', 'extent-a']);

    // Sibling layers were not disturbed.
    const layerOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer'))
        .map((el) => el.id)
    );
    expect(layerOrder).toEqual(['layer-one', 'layer-two', 'layer-three']);
  });

  test('dragging a fieldset by its toggle label re-orders the layers', async ({ page }) => {
    await page.goto('/demo/layer-reorder.html');
    await waitForViewer(page);

    // Expand the layer control by hovering it.
    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    await expect(control).toHaveClass(/leaflet-control-layers-expanded/);

    // Get the three layer fieldsets and their label mid-points.
    const positions = await viewer.evaluate((v) => {
      const items = v.shadowRoot!.querySelectorAll<HTMLElement>(
        'fieldset.mapml-layer-item'
      );
      return Array.from(items).map((fs) => {
        const label = fs.querySelector<HTMLElement>('label.mapml-layer-item-toggle')!;
        const r = label.getBoundingClientRect();
        return {
          id: (fs.querySelector('span.mapml-layer-item-name')?.textContent ?? '').trim(),
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          height: r.height
        };
      });
    });
    expect(positions.map((p) => p.id)).toEqual(['Layer One', 'Layer Two', 'Layer Three']);

    // Drag "Layer One" downward past "Layer Three" — the resulting
    // order should be [Layer Two, Layer Three, Layer One]. We use raw
    // Playwright pointer events; the 15px dead-zone in the drag
    // helper means we need several intermediate steps.
    const from = positions[0]!;
    const to = positions[2]!;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // First move past the dead-zone.
    await page.mouse.move(from.x, from.y + 20, { steps: 4 });
    await page.mouse.move(from.x, to.y + to.height / 2 + 5, { steps: 8 });
    await page.mouse.up();

    // Verify the light-DOM order was updated by the drop handler.
    const newLayerIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer'))
        .map((el) => el.id)
    );
    expect(newLayerIds).toEqual(['layer-two', 'layer-three', 'layer-one']);
  });
});
