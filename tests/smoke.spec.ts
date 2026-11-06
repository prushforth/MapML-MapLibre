import { expect, test } from './hermetic-test';

/**
 * Smoke tests: load the demo, assert the fundamental MapLibre + MapML wiring
 * works. These are deliberately broad — if any of them fail something
 * catastrophic regressed. Detailed behaviour belongs in narrower specs.
 */

test.describe('demo page', () => {
  test('mapml-viewer renders a MapLibre canvas inside its shadow root', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer').locator('canvas.maplibregl-canvas');
    await expect(canvas).toBeVisible();
  });

  test('an OSM raster tile is requested for the configured layer', async ({ page }) => {
    const tileRequest = page.waitForRequest((req) =>
      /tile\.openstreetmap\.org\/.+\.png$/.test(req.url())
    );
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const req = await tileRequest;
    expect(req.url()).toMatch(/tile\.openstreetmap\.org/);
  });

  test('no MapML console warnings on load', async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    // Allow time for <map-link> processing to finish.
    await page.locator('mapml-viewer').locator('canvas.maplibregl-canvas').waitFor();
    const mapmlWarnings = warnings.filter((w) => /<map-/.test(w));
    expect(mapmlWarnings, mapmlWarnings.join('\n')).toEqual([]);
  });
});

test.describe('controls', () => {
  test('LayerControl is collapsed by default and expands on hover', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await expect(control).toBeVisible();
    await expect(control).not.toHaveClass(/leaflet-control-layers-expanded/);

    // Hover triggers expand.
    await control.hover();
    await expect(control).toHaveClass(/leaflet-control-layers-expanded/);

    // The layer label appears in the list under the MapML.js-style markup.
    const itemName = control.locator('.mapml-layer-item-name').first();
    await expect(itemName).toContainText('OpenStreetMap');
  });

  test('LayerControl renders a MapML.js-shaped fieldset per <map-layer>', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();

    const item = control.locator('fieldset.mapml-layer-item').first();
    await expect(item).toBeVisible();

    // Required descendants of the layer-item fieldset. Use direct-child
    // scoping for class names that are reused inside the nested
    // mapml-layer-extent fieldset (properties/toggle/controls).
    const props = item.locator(':scope > .mapml-layer-item-properties');
    await expect(props).toBeVisible();
    await expect(props.locator(':scope > .mapml-layer-item-toggle')).toBeVisible();
    await expect(props.locator('input.leaflet-control-layers-selector')).toBeVisible();
    await expect(props.locator('.mapml-layer-item-name')).toBeVisible();
    await expect(props.locator('.mapml-layer-item-remove-control')).toBeVisible();
    await expect(props.locator('.mapml-layer-item-settings-control')).toBeVisible();
  });

  test('Settings button expands the settings panel and shows opacity slider', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();

    const item = control.locator('fieldset.mapml-layer-item').first();
    const settings = item.locator(':scope > .mapml-layer-item-settings');
    // Hidden by default (the `hidden` attribute is set).
    await expect(settings).toHaveAttribute('hidden', '');

    await item
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();
    await expect(settings).not.toHaveAttribute('hidden', '');

    // Opacity slider is present inside the layer-item-opacity details.
    // The <details> is closed by default so the input isn't "visible" — we
    // only assert it's in the DOM (and has the expected default value).
    const opacity = settings.locator(':scope > .mapml-layer-item-opacity input[type="range"]');
    await expect(opacity).toBeAttached();
    await expect(opacity).toHaveValue('1');
  });

  test('Sublayer (map-extent) fieldset is present inside the layer settings', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    const control = viewer.locator('.mapml-layer-control');
    await control.hover();

    const item = control.locator('fieldset.mapml-layer-item').first();
    await item
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();

    // The grouped-extents fieldset is unhidden because the demo has one
    // non-hidden <map-extent>.
    const grouped = item.locator('fieldset.mapml-layer-grouped-extents');
    await expect(grouped).not.toHaveAttribute('hidden', '');
    await expect(grouped.locator('fieldset.mapml-layer-extent')).toHaveCount(1);
    // Unlabelled <map-extent> falls back to `locale.dfExtent` ("Sub-layer" in
    // English) — matches MapML.js's `<map-extent>` default label, not the
    // `units` attribute.
    await expect(grouped.locator('.mapml-extent-item-name')).toContainText('Sub-layer');
  });

  test('Clicking the layer checkbox hides and re-shows the raster layer', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');

    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      const layers = v?.renderer?.map?.getStyle().layers;
      return Boolean(layers && layers.some((l) => l.id.startsWith('map-link-')));
    });

    const getVisibility = async (): Promise<string> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getStyle(): { layers: Array<{ id: string }> };
              getLayoutProperty(id: string, prop: string): unknown;
            };
          };
        };
        const map = v.renderer.map;
        const layer = map.getStyle().layers.find((l) => l.id.startsWith('map-link-'));
        if (!layer) throw new Error('no raster layer present');
        return (map.getLayoutProperty(layer.id, 'visibility') as string | undefined) ?? 'visible';
      });

    expect(await getVisibility()).toBe('visible');

    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    const item = control.locator('fieldset.mapml-layer-item').first();
    const cb = item.locator(
      ':scope > .mapml-layer-item-properties input.leaflet-control-layers-selector'
    );

    await cb.click();
    expect(await getVisibility()).toBe('none');

    await cb.click();
    expect(await getVisibility()).toBe('visible');
  });

  test('Toggling the extent checkbox does not collapse the open settings panel', async ({ page }) => {
    // Regression: previously, every <map-extent> checkbox click fired
    // `mapml:layerschanged`, which rebuilt the entire layer control DOM
    // and re-hid the settings panel the user had just opened — making
    // it impossible to click the extent checkbox a second time.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    const item = control.locator('fieldset.mapml-layer-item').first();
    const settings = item.locator(':scope > .mapml-layer-item-settings');
    await item
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();
    await expect(settings).not.toHaveAttribute('hidden', '');

    const extentCb = item
      .locator('fieldset.mapml-layer-extent')
      .first()
      .locator(':scope > .mapml-layer-item-properties input.leaflet-control-layers-selector');
    await expect(extentCb).toBeChecked();

    await extentCb.click();
    await expect(settings).not.toHaveAttribute('hidden', '');
    await expect(extentCb).not.toBeChecked();

    await extentCb.click();
    await expect(settings).not.toHaveAttribute('hidden', '');
    await expect(extentCb).toBeChecked();
  });

  test('Layer remove (X) button removes the <map-layer> and its renderer layer', async ({ page }) => {
    // Regression: disconnectedCallback used `closest('mapml-viewer')`, which
    // returns `null` once the element is already detached — so removing the
    // <map-layer> left it registered with the viewer and its raster layer
    // installed in MapLibre. The "X" button looked inoperable.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const layerCount = await viewer.locator('map-layer').count();
    expect(layerCount).toBeGreaterThanOrEqual(1);

    const countRendererLayers = (): Promise<number> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
        };
        return v.renderer.map.getStyle().layers.filter((l) => l.id.startsWith('map-link-')).length;
      });
    const beforeRendererCount = await countRendererLayers();
    expect(beforeRendererCount).toBeGreaterThanOrEqual(1);

    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    await control
      .locator('fieldset.mapml-layer-item')
      .first()
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-remove-control')
      .click();

    await expect(viewer.locator('map-layer')).toHaveCount(layerCount - 1);
    await expect(control.locator('fieldset.mapml-layer-item')).toHaveCount(layerCount - 1);
    expect(await countRendererLayers()).toBe(beforeRendererCount - 1);
  });

  test('Extent remove (X) button removes the <map-extent> from the settings panel', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    const item = control.locator('fieldset.mapml-layer-item').first();
    await item
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();

    const firstLayer = viewer.locator('map-layer').first();
    const extentsBefore = await firstLayer.locator('map-extent').count();
    expect(extentsBefore).toBeGreaterThanOrEqual(1);

    await item
      .locator('fieldset.mapml-layer-extent')
      .first()
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-remove-control')
      .click();

    await expect(firstLayer.locator('map-extent')).toHaveCount(extentsBefore - 1);
  });

  test('AttributionControl starts collapsed (no `open` attribute)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const attrib = page.locator('mapml-viewer').locator('.maplibregl-ctrl-attrib');
    await expect(attrib).toBeVisible();
    // Wait for the renderer to settle and our close-once handler to run.
    await expect(attrib).not.toHaveAttribute('open', '');
  });

  test('All expected control positions are populated when `controls` is set', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    // top-left: zoom (navigation), reload, fullscreen
    await expect(viewer.locator('.maplibregl-ctrl-top-left .maplibregl-ctrl-zoom-in')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-top-left .mapml-reload-button')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-top-left .maplibregl-ctrl-fullscreen')).toBeVisible();

    // top-right: layer control
    await expect(viewer.locator('.maplibregl-ctrl-top-right .mapml-layer-control')).toBeVisible();

    // bottom-left: scale
    await expect(viewer.locator('.maplibregl-ctrl-bottom-left .maplibregl-ctrl-scale')).toBeVisible();

    // bottom-right: attribution (geolocate is opt-in via
    // `controlslist="geolocation"`, see mapml-test
    // test/e2e/api/domApi-mapml-viewer.test.js, and is hidden by default).
    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib')).toBeVisible();
    await expect(viewer.locator('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-geolocate')).toBeHidden();
  });

  test('Layer control container gets `hidden` when every <map-layer> is hidden, and unhidden when one comes back', async ({
    page
  }) => {
    // Upstream parity: MapML.js `core/layerAttributes.test.js` "Control
    // panel hidden when no layers/all layers hidden" +
    // "Control panel unhidden when at least one layer with no hidden
    // attribute". Per the MapML spec, `<map-layer hidden>` hides the
    // layer from the layer control (but rendering follows `checked`
    // only). Our `LayerControl.#rebuild` sets `hidden` on the container
    // when there are no non-`hidden` layers and clears it otherwise.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const container = viewer.locator('.mapml-layer-control');
    await expect(container).not.toHaveAttribute('hidden', '');

    // Demo has a single <map-layer>; hiding it empties the visible-layer
    // set, so the container must pick up `hidden`.
    await viewer.evaluate(() => {
      document.querySelector('map-layer')?.setAttribute('hidden', '');
    });
    await expect(container).toHaveAttribute('hidden', '');

    // Removing the attribute puts the layer back in the visible set;
    // the container un-hides itself on the next `notifyLayersChanged`
    // rebuild.
    await viewer.evaluate(() => {
      document.querySelector('map-layer')?.removeAttribute('hidden');
    });
    await expect(container).not.toHaveAttribute('hidden', '');
  });

  test('Author-set `disabled` on a <map-layer> is overwritten by validation', async ({
    page
  }) => {
    // Upstream parity: MapML.js `core/layerAttributes.test.js`
    // "Setting disabled, attribute reset on update/move". `disabled` on
    // `<map-layer>` is a read-only reflection of the layer's own tally
    // (true iff every non-hidden `<map-extent>` child is disabled). The
    // demo's single OSMTILE layer/extent pair is enabled under the
    // default OSMTILE viewer, so any author-written `disabled` snaps
    // back to unset on the next microtask via
    // `attributeChangedCallback` → `validateDisabled`.
    // (See tests/disabled-layers.spec.ts for the extent-level analogue.)
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();
    const layer = viewer.locator('map-layer').first();

    await layer.evaluate((l) => l.setAttribute('disabled', ''));
    await expect(layer).not.toHaveAttribute('disabled', '');
  });
});

test.describe('history + reload', () => {
  test('ReloadButton starts disabled and becomes enabled once history has more than one entry', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const reload = viewer.locator('.mapml-reload-button button');
    await expect(reload).toHaveAttribute('aria-disabled', 'true');
    await expect(reload).toBeDisabled();

    // A programmatic jump (which fires moveend) pushes a second entry.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          const v = el as unknown as {
            renderer: { map: { jumpTo(opts: { center: [number, number]; zoom: number }): void } };
          };
          v.renderer.map.jumpTo({ center: [10, 20], zoom: 3 });
        })
    );

    await expect(reload).toHaveAttribute('aria-disabled', 'false');
    await expect(reload).toBeEnabled();
  });

  test('Clicking ReloadButton rewinds the viewer to the initial center/zoom and re-disables itself', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const reload = viewer.locator('.mapml-reload-button button');
    await expect(reload).toBeDisabled();

    const getView = (): Promise<{ lng: number; lat: number; zoom: number }> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: { getCenter(): { lng: number; lat: number }; getZoom(): number };
          };
        };
        const c = v.renderer.map.getCenter();
        return { lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() };
      });
    const initial = await getView();

    // Move away (pushes a second history entry).
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          const v = el as unknown as {
            renderer: { map: { jumpTo(opts: { center: [number, number]; zoom: number }): void } };
          };
          v.renderer.map.jumpTo({ center: [-50, 40], zoom: 5 });
        })
    );
    await expect(reload).toBeEnabled();

    // Click and wait for the reload to settle.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          const button = (el.shadowRoot as ShadowRoot).querySelector<HTMLButtonElement>(
            '.mapml-reload-button button'
          );
          button?.click();
        })
    );

    const after = await getView();
    expect(after.zoom).toBeCloseTo(initial.zoom, 5);
    expect(after.lng).toBeCloseTo(initial.lng, 5);
    expect(after.lat).toBeCloseTo(initial.lat, 5);
    await expect(reload).toBeDisabled();
  });

  test('back() and forward() navigate through the history ring', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const getView = (): Promise<{ lng: number; zoom: number }> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: { getCenter(): { lng: number }; getZoom(): number };
          };
        };
        return { lng: v.renderer.map.getCenter().lng, zoom: v.renderer.map.getZoom() };
      });
    const initial = await getView();

    // Push two more history entries.
    for (const target of [
      [10, 2],
      [20, 3]
    ] as Array<[number, number]>) {
      await viewer.evaluate(
        (el, t) =>
          new Promise<void>((resolve) => {
            el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
            const v = el as unknown as {
              renderer: { map: { jumpTo(opts: { center: [number, number]; zoom: number }): void } };
            };
            v.renderer.map.jumpTo({ center: [t[0], 0], zoom: t[1] });
          }),
        target
      );
    }

    // back() goes one step back; back() again returns to initial.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          (el as unknown as { back(): void }).back();
        })
    );
    expect((await getView()).zoom).toBeCloseTo(2, 5);

    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          (el as unknown as { back(): void }).back();
        })
    );
    const back2 = await getView();
    expect(back2.zoom).toBeCloseTo(initial.zoom, 5);
    expect(back2.lng).toBeCloseTo(initial.lng, 5);

    // forward() moves toward the most-recent entry.
    await viewer.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('mapml:historychanged', () => resolve(), { once: true });
          (el as unknown as { forward(): void }).forward();
        })
    );
    expect((await getView()).zoom).toBeCloseTo(2, 5);
  });

  test('moveend that does not change the view is not recorded as a new history entry', async ({ page }) => {
    // Regression target: MapLibre fires `moveend` even when a programmatic
    // jump is a no-op (e.g. clamped at min zoom). Without dedup, every
    // such no-op would enable the reload button spuriously.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const initialLength = await viewer.evaluate(
      (el) => (el as unknown as { historyLength: number }).historyLength
    );
    expect(initialLength).toBe(1);

    // Issue a jumpTo to the *current* center/zoom. moveend fires but no
    // movement happened.
    await viewer.evaluate(async (el) => {
      const v = el as unknown as {
        renderer: {
          map: {
            getCenter(): { lng: number; lat: number };
            getZoom(): number;
            jumpTo(opts: { center: [number, number]; zoom: number }): void;
            once(name: string, cb: () => void): void;
          };
        };
      };
      const c = v.renderer.map.getCenter();
      const z = v.renderer.map.getZoom();
      await new Promise<void>((resolve) => {
        v.renderer.map.once('moveend', () => resolve());
        v.renderer.map.jumpTo({ center: [c.lng, c.lat], zoom: z });
      });
    });

    const afterLength = await viewer.evaluate(
      (el) => (el as unknown as { historyLength: number }).historyLength
    );
    expect(afterLength).toBe(1);

    await expect(viewer.locator('.mapml-reload-button button')).toBeDisabled();
  });
});

test.describe('element API', () => {
  test('Unnamed <map-layer> defaults its label to "Layer" and renders that in the control', async ({ page }) => {
    // Source: MapML.js test/e2e/layers/layerLabel.test.js
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // Replace the viewer's children with one unlabelled <map-layer>.
    await viewer.evaluate((el) => {
      el.innerHTML = '<map-layer checked></map-layer>';
    });

    const newLayer = page.locator('map-layer').first();
    const label = await newLayer.evaluate((el) => (el as unknown as { label: string }).label);
    expect(label).toBe('Layer');

    const control = viewer.locator('.mapml-layer-control');
    await control.hover();
    const text = await control.locator('.mapml-layer-item-name').first().textContent();
    expect(text).toBe('Layer');
  });

  test('Setting projection to an unknown value warns to the console', async ({ page }) => {
    // Source: MapML.js test/e2e/elements/mapml-viewer/mapml-viewer-unknown-projection.test.js
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await viewer.evaluate((el) => {
      (el as unknown as { projection: string }).projection = 'unknown';
    });

    await expect.poll(() => warnings.find((w) => /Undefined projection: unknown/.test(w))).toBeDefined();
  });

  test('MapML-defined-but-renderer-unsupported projections warn with rel="alternate" guidance and fall back to OSMTILE', async ({ page }) => {
    // The three names below are valid MapML projections but cannot be
    // rendered by MapLibre. The viewer must emit a distinct warning for
    // them (pointing at the rel="alternate" escape hatch) instead of the
    // generic "Undefined projection" message.
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    for (const name of ['WGS84', 'CBMTILE', 'APSTILE']) {
      warnings.length = 0;
      await viewer.evaluate((el, value) => {
        (el as unknown as { projection: string }).projection = value;
      }, name);

      await expect
        .poll(() =>
          warnings.find((w) =>
            new RegExp(
              `MapML projection "${name}" is not supported by the MapLibre renderer`
            ).test(w)
          )
        )
        .toBeDefined();
      // Should NOT have emitted the generic "Undefined projection" message.
      expect(warnings.find((w) => /^Undefined projection:/.test(w))).toBeUndefined();
      // And the viewer reports OSMTILE via its getter (fallback).
      const projection = await viewer.evaluate(
        (el) => (el as unknown as { projection: string }).projection
      );
      expect(projection).toBe('OSMTILE');
    }
  });

  test('width and height attributes resize the host element', async ({ page }) => {
    // Source: MapML.js test/e2e/mapml-viewer/mapml-viewerHeightAndWidthAttributes.test.js
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await viewer.evaluate((el) => {
      el.setAttribute('width', '700');
      el.setAttribute('height', '500');
    });

    const sizes = await viewer.evaluate((el) => {
      const v = el as unknown as { width: number; height: number };
      const s = window.getComputedStyle(el);
      return { propWidth: v.width, propHeight: v.height, cssWidth: s.width, cssHeight: s.height };
    });

    expect(sizes.propWidth).toBe(700);
    expect(sizes.propHeight).toBe(500);
    expect(sizes.cssWidth).toBe('700px');
    expect(sizes.cssHeight).toBe('500px');
  });

  test('width/height setters reflect to the attribute', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    await viewer.evaluate((el) => {
      const v = el as unknown as { width: number; height: number };
      v.width = 640;
      v.height = 320;
    });

    expect(await viewer.getAttribute('width')).toBe('640');
    expect(await viewer.getAttribute('height')).toBe('320');
  });

  test('viewer.zoomTo(lat, lon, zoom) pans and zooms the underlying map', async ({ page }) => {
    // Source: behavioural equivalent of MapML.js mapml-viewer.zoomTo().
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const after = await viewer.evaluate(
      (el) =>
        new Promise<{ lng: number; lat: number; zoom: number }>((resolve) => {
          const v = el as unknown as {
            zoomTo(lat: number, lon: number, zoom: number): void;
            renderer: {
              map: {
                getCenter(): { lng: number; lat: number };
                once(name: string, cb: () => void): void;
              };
              getZoom(): number;
            };
          };
          v.renderer.map.once('moveend', () => {
            const c = v.renderer.map.getCenter();
            resolve({ lng: c.lng, lat: c.lat, zoom: v.renderer.getZoom() });
          });
          v.zoomTo(45, -75, 4);
        })
    );

    expect(after.zoom).toBeCloseTo(4, 5);
    expect(after.lng).toBeCloseTo(-75, 4);
    expect(after.lat).toBeCloseTo(45, 4);
  });

  test('AttributionControl exposes ARIA group role and label', async ({ page }) => {
    // Source: MapML.js test/e2e/core/mapElement.test.js
    //   "Ensure attribution control has role='group' aria-label='Map data attribution'"
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    const attrib = page.locator('mapml-viewer').locator('.maplibregl-ctrl-attrib');
    await expect(attrib).toHaveAttribute('role', 'group');
    await expect(attrib).toHaveAttribute('aria-label', 'Map data attribution');
  });
});

test.describe('<map-meta>', () => {
  test('viewer-level <map-meta name="extent"> drives the initial view via fitBounds', async ({ page }) => {
    // Source: MapML.js test/e2e/core/mapElement.test.js
    //   "Initial map element extent" (GCRS variant — see TODO.md for the
    //   PCRS variant which needs proj4 + the CRS axis tables).
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Swap in a viewer that declares its initial view via <map-meta>
    // (and crucially, no lat/lon/zoom attributes).
    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.style.width = '500px';
      v.style.height = '400px';
      v.innerHTML =
        '<map-meta name="extent" content="' +
        'top-left-longitude=-100,top-left-latitude=50,' +
        'bottom-right-longitude=-50,bottom-right-latitude=20"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // The fitted view's centre should match the bbox centre (±a couple
    // of degrees; fitBounds picks the highest integer zoom that contains
    // the bbox, which can offset the centre slightly).
    const view = await viewer.evaluate(
      (el) =>
        new Promise<{ lng: number; lat: number; zoom: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getCenter(): { lng: number; lat: number };
                getZoom(): number;
              };
            };
          };
          void v.whenReady().then(() => {
            // Settle one animation frame after whenReady so any
            // fitBounds dispatched in #initialView has flushed.
            requestAnimationFrame(() => {
              const c = v.renderer.map.getCenter();
              resolve({ lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() });
            });
          });
        })
    );

    // The fitted view's longitude should be the bbox centre (-75); the
    // latitude lands somewhere inside the bbox but not on its arithmetic
    // mean — fitBounds centres in Mercator-projected space, which skews
    // northward for bboxes that don't straddle the equator.
    expect(view.lng).toBeCloseTo(-75, 0);
    expect(view.lat).toBeGreaterThan(20);
    expect(view.lat).toBeLessThan(50);
    // Zoom should be > 0 (a 50°×30° bbox in a 500×400 viewport fits at
    // roughly zoom 2–3; exact value is MapLibre's call).
    expect(view.zoom).toBeGreaterThan(1);
    expect(view.zoom).toBeLessThan(5);
  });

  test('explicit lat/lon/zoom attributes win over <map-meta name="extent">', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.setAttribute('lat', '0');
      v.setAttribute('lon', '0');
      v.setAttribute('zoom', '0');
      v.style.width = '500px';
      v.style.height = '400px';
      v.innerHTML =
        '<map-meta name="extent" content="' +
        'top-left-longitude=-100,top-left-latitude=50,' +
        'bottom-right-longitude=-50,bottom-right-latitude=20"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const view = await viewer.evaluate(
      (el) =>
        new Promise<{ lng: number; lat: number; zoom: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getCenter(): { lng: number; lat: number };
                getZoom(): number;
              };
            };
          };
          void v.whenReady().then(() => {
            requestAnimationFrame(() => {
              const c = v.renderer.map.getCenter();
              resolve({ lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() });
            });
          });
        })
    );

    // The explicit lat/lon attributes win; the meta extent must not
    // have been applied. MapLibre may clamp our requested zoom=0 up to
    // the minimum viewable zoom for the viewport (about 0.49 for 500×400),
    // so we only assert that we're still at “globe”-ish zoom.
    expect(view.lng).toBeCloseTo(0, 5);
    expect(view.lat).toBeCloseTo(0, 5);
    expect(view.zoom).toBeLessThan(1);
  });

  test('a PCRS-flavoured <map-meta name="extent"> is honoured (upstream-parity CS dispatch)', async ({ page }) => {
    // MapML.js's `Util.getBoundsFromMeta` dispatches on the axis in the
    // first `top-left-<axis>` key and accepts GCRS / PCRS / TCRS /
    // TILEMATRIX uniformly. This test asserts that PCRS-flavoured
    // content is fit-to-bounds rather than warned-and-ignored.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.style.width = '500px';
      v.style.height = '400px';
      // Roughly the OSMTILE projection extent in PCRS meters (±HALF_C).
      // Author supplies top-left = NW (min-x, max-y) and
      // bottom-right = SE (max-x, min-y); the parser normalises.
      v.innerHTML =
        '<map-meta name="extent" content="' +
        'top-left-easting=-7786477,top-left-northing=7928344,' +
        'bottom-right-easting=7148753,bottom-right-northing=-927808"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    // The viewer should have moved off the world-centred default view
    // to fit the declared PCRS extent (roughly North-America-wide).
    const view = await viewer.evaluate(
      (el) =>
        new Promise<{ lng: number; lat: number; zoom: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getCenter(): { lng: number; lat: number };
                getZoom(): number;
              };
            };
          };
          void v.whenReady().then(() => {
            requestAnimationFrame(() => {
              const c = v.renderer.map.getCenter();
              resolve({ lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() });
            });
          });
        })
    );
    // Fit-bounds of a wide PCRS extent at 500×400 px should still land
    // at some positive zoom and non-zero centre. If the PCRS branch
    // were still ignored, the viewer would sit at the [0,0,0] default.
    expect(view.zoom).toBeGreaterThan(0);
    expect(Math.abs(view.lat) + Math.abs(view.lng)).toBeGreaterThan(0);
  });

  test('viewer-level <map-meta name="zoom"> sets the renderer\'s min/max zoom bounds', async ({ page }) => {
    // The parser supports `min=N,max=M`; the viewer must forward that
    // to MapLibre as `minZoom`/`maxZoom` at construction time so that
    // out-of-range zoom requests are clamped to the author-declared
    // range. Cross-check: an explicit `zoom="0"` attribute below the
    // declared `min=3` should be lifted to 3 by MapLibre's clamping.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.setAttribute('lat', '0');
      v.setAttribute('lon', '0');
      v.setAttribute('zoom', '0');
      v.style.width = '500px';
      v.style.height = '400px';
      v.innerHTML = '<map-meta name="zoom" content="min=3,max=6"></map-meta>';
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const bounds = await viewer.evaluate(
      (el) =>
        new Promise<{ min: number; max: number; current: number }>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: {
              map: {
                getMinZoom(): number;
                getMaxZoom(): number;
              };
              getZoom(): number;
              toMapmlZoom(z: number): number;
            };
          };
          // As MapML zooms: MapLibre's own scale is one less for OSMTILE.
          const r = v.renderer;
          void v.whenReady().then(() =>
            requestAnimationFrame(() => {
              resolve({
                min: r.toMapmlZoom(r.map.getMinZoom()),
                max: r.toMapmlZoom(r.map.getMaxZoom()),
                current: r.getZoom()
              });
            })
          );
        })
    );

    expect(bounds.min).toBe(3);
    expect(bounds.max).toBe(6);
    // zoom="0" is below min=3; MapLibre clamps to 3.
    expect(bounds.current).toBe(3);
  });
});

test.describe('layer-level <map-meta>', () => {
  test('layer.extent reports envelope shape from <map-meta> (MapML.js parity)', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.setAttribute('lat', '0');
      v.setAttribute('lon', '0');
      v.setAttribute('zoom', '2');
      v.style.width = '500px';
      v.style.height = '400px';
      v.innerHTML = `
        <map-layer label="Has meta" checked>
          <map-meta name="extent" content="top-left-longitude=-100,top-left-latitude=50,bottom-right-longitude=-50,bottom-right-latitude=20"></map-meta>
          <map-meta name="zoom" content="min=3,max=6"></map-meta>
        </map-layer>
        <map-layer label="No meta" checked></map-layer>
      `;
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const withMeta = await page
      .locator('map-layer[label="Has meta"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              projection: string;
              zoom: { minZoom: number; maxZoom: number };
              topLeft: {
                gcrs: { horizontal: number; vertical: number };
                tcrs: unknown[];
                tilematrix: unknown[];
              };
              bottomRight: { gcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );
    expect(withMeta.projection).toBe('OSMTILE');
    expect(withMeta.zoom).toEqual({ minZoom: 3, maxZoom: 6 });
    expect(withMeta.topLeft.gcrs.horizontal).toBeCloseTo(-100, 6);
    expect(withMeta.topLeft.gcrs.vertical).toBeCloseTo(50, 6);
    expect(withMeta.bottomRight.gcrs.horizontal).toBeCloseTo(-50, 6);
    expect(withMeta.bottomRight.gcrs.vertical).toBeCloseTo(20, 6);
    // Envelope always carries 25 zoom-level entries for OSMTILE.
    expect(withMeta.topLeft.tcrs).toHaveLength(25);
    expect(withMeta.topLeft.tilematrix).toHaveLength(25);

    // A layer with no <map-meta> still reports an envelope, using the
    // projection's whole extent + native zoom range (matches MapML.js's
    // never-null <map-layer>.extent contract for a connected layer).
    const withoutMeta = await page
      .locator('map-layer[label="No meta"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              zoom: { minZoom: number; maxZoom: number };
              topLeft: { gcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );
    expect(withoutMeta.zoom).toEqual({ minZoom: 0, maxZoom: 24 });
    expect(withoutMeta.topLeft.gcrs.horizontal).toBeCloseTo(-180, 6);
  });

  test('layer-level <map-meta name="zoom"> forwards minzoom/maxzoom to the raster tile source', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Build a viewer whose only <map-layer> carries a zoom-meta range.
    // The author has set the viewer-level zoom outside that range
    // (zoom=10, beyond max=6) — the tile source should still report the
    // declared bounds, and MapLibre should not request tiles above z=6.
    await page.evaluate(() => {
      document.querySelector('mapml-viewer')?.remove();
      const v = document.createElement('mapml-viewer');
      v.setAttribute('controls', '');
      v.setAttribute('lat', '0');
      v.setAttribute('lon', '0');
      v.setAttribute('zoom', '4');
      v.style.width = '400px';
      v.style.height = '300px';
      v.innerHTML = `
        <map-layer label="Bounded" checked>
          <map-meta name="zoom" content="min=2,max=5"></map-meta>
          <map-extent units="OSMTILE" checked hidden>
            <map-input name="z" type="zoom" value="4" min="0" max="20"></map-input>
            <map-input name="x" type="location" axis="column" units="tilematrix" min="0" max="0"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix" min="0" max="0"></map-input>
            <map-link rel="tile" type="image/png" tref="/__meta-tile/{z}/{x}/{y}.png"></map-link>
          </map-extent>
        </map-layer>
      `;
      document.body.appendChild(v);
    });

    const viewer = page.locator('mapml-viewer');
    await viewer.locator('canvas.maplibregl-canvas').waitFor();

    const bounds = await viewer.evaluate(
      (el) =>
        new Promise<unknown>((resolve) => {
          const v = el as unknown as {
            whenReady(): Promise<void>;
            renderer: { map: unknown };
          };
          void v.whenReady().then(() =>
            requestAnimationFrame(() => {
              const map = v.renderer.map as unknown as {
                getStyle(): {
                  sources: Record<string, Record<string, unknown>>;
                };
              };
              const sources = map.getStyle().sources;
              // Return *every* source so we can diagnose whichever has the
              // tile URLs we just registered.
              const summary: Record<string, Record<string, unknown>> = {};
              for (const key of Object.keys(sources)) {
                summary[key] = sources[key]!;
              }
              resolve(summary);
            })
          );
        })
    );

    // Find the lone raster source that points at our test URL pattern.
    const all = bounds as Record<string, Record<string, unknown>>;
    const rasterEntry = Object.entries(all).find(
      ([, src]) =>
        Array.isArray(src['tiles']) &&
        (src['tiles'] as string[]).some((u) => u.includes('__meta-tile'))
    );
    expect(rasterEntry, `no raster source matched; got ${JSON.stringify(all)}`)
      .toBeDefined();
    const [, rasterSource] = rasterEntry!;
    expect(rasterSource['minzoom']).toBe(2);
    expect(rasterSource['maxzoom']).toBe(5);
  });
});
