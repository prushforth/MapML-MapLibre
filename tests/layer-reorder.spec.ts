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
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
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
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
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
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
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

/**
 * Ports MapML.js's `test/e2e/core/drag.test.js`. Upstream fixture is
 * a CBMTILE `<web-map>` (both out of v1 scope), so we retarget to the
 * OSMTILE `<mapml-viewer>` fixture at
 * [demo/layer-reorder.html](../demo/layer-reorder.html) that already
 * backs `layer drag-to-reorder` above.
 *
 * Upstream test map (5 cases):
 *   1. "Drag and drop of invalid HTML page" — Leaflet-era regression
 *      that a bogus `text/uri-list` drop on the map didn't corrupt
 *      the layer control. Our port has no map-level drop handler
 *      (the whole map drag-drop feature is DEFER; see
 *      `dragDrop.test.js`), so a dispatched drop event is a no-op
 *      by construction — nothing to assert here.
 *   2. "Drag and drop of layers (outside the control)" — covered
 *      below by "dropping a fieldset outside the layer control
 *      leaves DOM order unchanged".
 *   3. "Moving layer down one in control overlay" — covered below
 *      by "single-step drag past the next neighbour swaps just
 *      those two".
 *   4. "Moving layer up one in control overlay" — mirror of (3);
 *      the drag-helper is direction-symmetric so a single-direction
 *      test is enough. `layer drag-to-reorder` above already covers
 *      the reverse-direction happy path.
 *   5. "Re-order checked bug (#955) test" — covered below by
 *      "cycling `checked` on a `<map-layer>` after drag preserves
 *      the new order". Layer-scope counterpart to the extent-scope
 *      coverage in
 *      [tests/map-extent-checked-ordering.spec.ts](map-extent-checked-ordering.spec.ts).
 */
test.describe('drag.test.js port (layer drag regressions)', () => {
  test('dropping a fieldset outside the layer control leaves DOM order unchanged', async ({
    page
  }) => {
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);

    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    await expect(control).toHaveClass(/leaflet-control-layers-expanded/);

    const from = await viewer.evaluate((v) => {
      const label = v.shadowRoot!.querySelector<HTMLElement>(
        'fieldset.mapml-layer-item label.mapml-layer-item-toggle'
      )!;
      const r = label.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });

    // Drag the first fieldset out toward the top-left of the page
    // (well outside the layer control). Upstream drives (50, 50);
    // matches the "released away from any legal swap target" path.
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + 20, { steps: 4 });
    await page.mouse.move(50, 50, { steps: 8 });
    await page.mouse.up();

    // Layer control still shows all three fieldsets.
    const fieldsetCount = await viewer.evaluate(
      (v) =>
        v.shadowRoot!.querySelectorAll('fieldset.mapml-layer-item').length
    );
    expect(fieldsetCount).toBe(3);

    // Light-DOM order is unchanged: no swap target was ever hit, so
    // the drag helper's `startIndex === endIndex` guard suppressed
    // the `onDrop` callback.
    const layerIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer')).map(
        (el) => el.id
      )
    );
    expect(layerIds).toEqual(['layer-one', 'layer-two', 'layer-three']);
  });

  test('single-step drag past the next neighbour swaps just those two', async ({
    page
  }) => {
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);

    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    await expect(control).toHaveClass(/leaflet-control-layers-expanded/);

    // Read the first two fieldsets' label mid-points so we can drag
    // "Layer One" *just past* "Layer Two". Upstream drives a fixed
    // 48px delta; we compute it from the actual layout so the test
    // is resilient to font/CSS tweaks.
    const positions = await viewer.evaluate((v) => {
      const items = v.shadowRoot!.querySelectorAll<HTMLElement>(
        'fieldset.mapml-layer-item'
      );
      return Array.from(items).map((fs) => {
        const label = fs.querySelector<HTMLElement>(
          'label.mapml-layer-item-toggle'
        )!;
        const r = label.getBoundingClientRect();
        return {
          id: (fs.querySelector('span.mapml-layer-item-name')?.textContent ??
            '').trim(),
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          height: r.height
        };
      });
    });
    expect(positions.map((p) => p.id)).toEqual([
      'Layer One',
      'Layer Two',
      'Layer Three'
    ]);

    const from = positions[0]!;
    const to = positions[1]!;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // First move past the 15px dead-zone, then land just past the
    // second fieldset's mid-point so only the [one, two] pair swaps
    // (we don't want to drift down into Layer Three's slot).
    await page.mouse.move(from.x, from.y + 20, { steps: 4 });
    await page.mouse.move(from.x, to.y + to.height / 2 + 5, { steps: 8 });
    await page.mouse.up();

    // Layer One and Layer Two swap; Layer Three stays put.
    const newLayerIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer')).map(
        (el) => el.id
      )
    );
    expect(newLayerIds).toEqual(['layer-two', 'layer-one', 'layer-three']);

    // Fieldset order in the panel mirrors the DOM.
    const fieldsetLabels = await viewer.evaluate((v) =>
      Array.from(
        v.shadowRoot!.querySelectorAll<HTMLElement>(
          'fieldset.mapml-layer-item span.mapml-layer-item-name'
        )
      ).map((s) => (s.textContent ?? '').trim())
    );
    expect(fieldsetLabels).toEqual(['Layer Two', 'Layer One', 'Layer Three']);
  });

  test('cycling `checked` on a `<map-layer>` after drag preserves the new order', async ({
    page
  }) => {
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);

    // Programmatically move `layer-one` to the top of the stack —
    // same viewer entry point the pointer-drag helper invokes on
    // drop. New light-DOM order = [layer-two, layer-three, layer-one].
    // The pointer path itself is covered by `layer drag-to-reorder`
    // above; here we're pinning the check-cycle regression from
    // upstream issue Maps4HTML/MapML.js#955.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement & {
        applyLayerReorder(order: Element[]): void;
      };
      const l1 = viewer.querySelector('#layer-one')!;
      const l2 = viewer.querySelector('#layer-two')!;
      const l3 = viewer.querySelector('#layer-three')!;
      viewer.applyLayerReorder([l2, l3, l1]);
    });

    // Snapshot the renderer stack + fieldset order + renderer ids
    // per layer right after the reorder — these are the invariants
    // check-cycling must not disturb.
    const stackBefore = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return v.renderer.map.getStyle().layers.map((l) => l.id);
    });
    const renderIdsByLayerBefore = await page.evaluate(() => {
      const out: Record<string, string[]> = {};
      for (const l of document.querySelectorAll('mapml-viewer > map-layer')) {
        const el = l as unknown as {
          renderedLayerIds(): Iterable<string>;
          id: string;
        };
        out[el.id] = Array.from(el.renderedLayerIds());
      }
      return out;
    });
    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    await expect(control).toHaveClass(/leaflet-control-layers-expanded/);
    const fieldsetLabelsBefore = await viewer.evaluate((v) =>
      Array.from(
        v.shadowRoot!.querySelectorAll<HTMLElement>(
          'fieldset.mapml-layer-item span.mapml-layer-item-name'
        )
      ).map((s) => (s.textContent ?? '').trim())
    );
    expect(fieldsetLabelsBefore).toEqual([
      'Layer Two',
      'Layer Three',
      'Layer One'
    ]);

    // Cycle `checked` on the now-top-most layer (layer-one). The
    // upstream regression: this used to demote it back to its
    // original slot in the layer control when re-added.
    const layerOneCheckbox = viewer
      .locator('fieldset.mapml-layer-item', { hasText: 'Layer One' })
      .locator(
        ':scope > .mapml-layer-item-properties input.leaflet-control-layers-selector'
      );
    await expect(layerOneCheckbox).toBeChecked();
    await layerOneCheckbox.click(); // off
    await expect(layerOneCheckbox).not.toBeChecked();

    // Unchecked layer must stay at the top of the layer control —
    // panel is NOT rebuilt on `checked` cycles (rendering follows
    // `checked`, panel order does not).
    let fieldsetLabelsAfter = await viewer.evaluate((v) =>
      Array.from(
        v.shadowRoot!.querySelectorAll<HTMLElement>(
          'fieldset.mapml-layer-item span.mapml-layer-item-name'
        )
      ).map((s) => (s.textContent ?? '').trim())
    );
    expect(fieldsetLabelsAfter).toEqual(fieldsetLabelsBefore);

    // Light-DOM order held.
    let layerIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer')).map(
        (el) => el.id
      )
    );
    expect(layerIds).toEqual(['layer-two', 'layer-three', 'layer-one']);

    await layerOneCheckbox.click(); // back on
    await expect(layerOneCheckbox).toBeChecked();

    // After re-check: renderer layer ids for layer-one must be the
    // SAME objects as before the cycle (no teardown / re-add), and
    // they must occupy the SAME slots in the MapLibre style-layer
    // stack. Fieldset order + light-DOM order also held.
    const renderIdsByLayerAfter = await page.evaluate(() => {
      const out: Record<string, string[]> = {};
      for (const l of document.querySelectorAll('mapml-viewer > map-layer')) {
        const el = l as unknown as {
          renderedLayerIds(): Iterable<string>;
          id: string;
        };
        out[el.id] = Array.from(el.renderedLayerIds());
      }
      return out;
    });
    for (const id of ['layer-one', 'layer-two', 'layer-three']) {
      expect(renderIdsByLayerAfter[id]).toEqual(renderIdsByLayerBefore[id]);
    }

    const stackAfter = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return v.renderer.map.getStyle().layers.map((l) => l.id);
    });
    for (const id of renderIdsByLayerBefore['layer-one']!) {
      expect(stackAfter.indexOf(id)).toBe(stackBefore.indexOf(id));
    }

    fieldsetLabelsAfter = await viewer.evaluate((v) =>
      Array.from(
        v.shadowRoot!.querySelectorAll<HTMLElement>(
          'fieldset.mapml-layer-item span.mapml-layer-item-name'
        )
      ).map((s) => (s.textContent ?? '').trim())
    );
    expect(fieldsetLabelsAfter).toEqual(fieldsetLabelsBefore);

    layerIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer')).map(
        (el) => el.id
      )
    );
    expect(layerIds).toEqual(['layer-two', 'layer-three', 'layer-one']);
  });
});

/**
 * Regression: a `<map-layer>` whose renderer handle is created *after*
 * the initial layout (a remote WMS/image layer, a `rel="tile"
 * type="text/mapml"` layer, or — as reproduced here — a layer inserted
 * programmatically once the map is live) must still stack in DOM order.
 *
 * MapLibre's `addLayer` with no `beforeId` appends to the TOP of the
 * style stack, so a late-loading handle used to paint above every
 * earlier layer regardless of its position. The `mapml:layerschanged`
 * restack now snaps the whole tree back to DOM order.
 */
test.describe('async-loaded layer respects DOM z-order', () => {
  test('a <map-layer> inserted at the bottom of the DOM after load lands at the bottom of the stack', async ({
    page
  }) => {
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);

    // Insert a fourth layer as the FIRST light-DOM child — bottom of
    // the z-order — only now that the three original layers have
    // already installed their MapLibre layers on top of the stack.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      viewer.insertAdjacentHTML(
        'afterbegin',
        `<map-layer id="layer-zero" label="Layer Zero" checked>
           <map-extent units="OSMTILE" checked>
             <map-input name="z" type="zoom" min="0" max="19"></map-input>
             <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
             <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
             <map-link rel="tile" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"></map-link>
           </map-extent>
         </map-layer>`
      );
    });

    // Wait for the new layer to install its renderer layer.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const el = document.querySelector('#layer-zero') as unknown as {
            renderedLayerIds(): Iterable<string>;
          } | null;
          return el ? Array.from(el.renderedLayerIds()).length : 0;
        })
      )
      .toBeGreaterThan(0);

    // DOM order is now [layer-zero, layer-one, layer-two, layer-three].
    const domOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll('mapml-viewer > map-layer')).map(
        (el) => el.id
      )
    );
    expect(domOrder).toEqual([
      'layer-zero',
      'layer-one',
      'layer-two',
      'layer-three'
    ]);

    // The MapLibre style stack (bottom → top) must be the concatenation
    // of each layer's renderer ids in DOM order — i.e. layer-zero's
    // freshly-added layer sits at the BOTTOM, not the top.
    const { stack, renderIdsByLayer } = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      const byLayer: Record<string, string[]> = {};
      for (const l of document.querySelectorAll('mapml-viewer > map-layer')) {
        const el = l as unknown as {
          renderedLayerIds(): Iterable<string>;
          id: string;
        };
        byLayer[el.id] = Array.from(el.renderedLayerIds());
      }
      return {
        stack: viewer.renderer.map.getStyle().layers.map((l) => l.id),
        renderIdsByLayer: byLayer
      };
    });

    const expectedStack = [
      ...renderIdsByLayer['layer-zero']!,
      ...renderIdsByLayer['layer-one']!,
      ...renderIdsByLayer['layer-two']!,
      ...renderIdsByLayer['layer-three']!
    ];
    expect(stack).toEqual(expectedStack);
  });

  test('a <map-extent> inserted at the top of a layer after load lands at the bottom of that layer\u2019s sub-stack', async ({
    page
  }) => {
    await page.goto('/demo/layer-reorder.html', { waitUntil: 'networkidle' });
    await waitForViewer(page);

    // layer-three already renders extent-a (bottom) + extent-b (top).
    // Insert extent-zero as the FIRST extent child — bottom of the
    // layer's z-order — now that both originals are installed on top.
    await page.evaluate(() => {
      const layer = document.querySelector('#layer-three')!;
      layer.insertAdjacentHTML(
        'afterbegin',
        `<map-extent id="extent-zero" label="Extent Zero" units="OSMTILE" checked>
           <map-input name="z" type="zoom" min="0" max="19"></map-input>
           <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
           <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
           <map-link rel="tile" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"></map-link>
         </map-extent>`
      );
    });

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const el = document.querySelector('#extent-zero') as unknown as {
            childLayerIds(): Iterable<string>;
          } | null;
          return el ? Array.from(el.childLayerIds()).length : 0;
        })
      )
      .toBeGreaterThan(0);

    // DOM order of extents in layer-three is now [zero, a, b].
    const extentOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#layer-three > map-extent')).map(
        (el) => el.id
      )
    );
    expect(extentOrder).toEqual(['extent-zero', 'extent-a', 'extent-b']);

    // layer-three's leaves, in tree order, must follow that DOM order:
    // extent-zero's renderer layer sits BELOW extent-a's and extent-b's.
    const { layerThreeLeaves, extentIds } = await page.evaluate(() => {
      const leavesOf = (id: string): string[] => {
        const el = document.querySelector(id) as unknown as {
          renderedLayerIds?(): Iterable<string>;
          childLayerIds?(): Iterable<string>;
        } | null;
        if (!el) return [];
        const it = el.renderedLayerIds?.() ?? el.childLayerIds?.() ?? [];
        return Array.from(it);
      };
      return {
        layerThreeLeaves: leavesOf('#layer-three'),
        extentIds: {
          zero: leavesOf('#extent-zero'),
          a: leavesOf('#extent-a'),
          b: leavesOf('#extent-b')
        }
      };
    });

    // Every extent-zero leaf precedes every extent-a / extent-b leaf.
    const lastZero = Math.max(
      ...extentIds.zero.map((id) => layerThreeLeaves.indexOf(id))
    );
    const firstAB = Math.min(
      ...[...extentIds.a, ...extentIds.b].map((id) =>
        layerThreeLeaves.indexOf(id)
      )
    );
    expect(lastZero).toBeGreaterThanOrEqual(0);
    expect(lastZero).toBeLessThan(firstAB);

    // And the global MapLibre stack agrees with that tree order.
    const stack = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      return viewer.renderer.map.getStyle().layers.map((l) => l.id);
    });
    const zeroIdx = extentIds.zero.map((id) => stack.indexOf(id));
    const abIdx = [...extentIds.a, ...extentIds.b].map((id) =>
      stack.indexOf(id)
    );
    expect(Math.max(...zeroIdx)).toBeLessThan(Math.min(...abIdx));
  });
});
