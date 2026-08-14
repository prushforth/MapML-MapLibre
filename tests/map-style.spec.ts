import { expect, test, type Page } from '@playwright/test';

/**
 * `<map-style>` — author CSS → MapLibre paint expressions.
 *
 * Covers:
 *   - Track B: class-selector paint rules feed the fill / line /
 *     circle sub-layers via `map.setPaintProperty(...)` case-
 *     expressions keyed off `properties.classNames`.
 *   - Track A: mirrored `<style>` in the viewer shadow root so
 *     shadow-DOM chrome (popups, controls) picks up author CSS.
 *   - Registration lifecycle: adding a `<map-style>` post-load
 *     re-paints; removing it reverts to the baseline.
 *   - textContent mutation triggers a re-compile without
 *     re-registering the source.
 *
 * Fixture: [demo/map-style.html](../demo/map-style.html) — four
 * classed features (Polygon `.a`, Polygon `.b`, LineString `.c`,
 * Point `.d`) plus one unclassed Polygon (falls back to baseline).
 */

const FIXTURE = '/demo/map-style.html';

async function waitForComposite(page: Page): Promise<string> {
  return page.waitForFunction(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer?: { map?: { getStyle?(): { layers?: Array<{ id: string }> } } };
    };
    const layers = v?.renderer?.map?.getStyle?.()?.layers ?? [];
    for (const l of layers) {
      const m = /^(map-features-\d+):fill$/.exec(l.id);
      if (m) return m[1];
    }
    return null;
  }).then((h) => h.jsonValue() as Promise<string>);
}

async function readPaint(
  page: Page,
  compositeId: string,
  sub: 'fill' | 'line' | 'circle',
  prop: string
): Promise<unknown> {
  return page.evaluate(
    ({ compositeId, sub, prop }) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
      };
      return v.renderer.map.getPaintProperty(`${compositeId}:${sub}`, prop);
    },
    { compositeId, sub, prop }
  );
}

test.describe('<map-style>', () => {
  test('inline <map-style> feeds paint expressions to the layer\'s sub-layers', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);

    // Wait for the microtask-coalesced style push to land. The style
    // registers during initial parse; the aggregator schedules a
    // rebuild that resolves after `viewer.whenReady()` — the fill
    // sub-layer's fill-color flips from the scalar default to a
    // `["case", ...]` expression.
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return Array.isArray(fc) && fc[0] === 'case';
      },
      composite
    );

    const fillColor = (await readPaint(page, composite, 'fill', 'fill-color')) as unknown[];
    expect(fillColor[0]).toBe('case');
    // Every listed selector's value must appear in the expression.
    const flat = JSON.stringify(fillColor);
    expect(flat).toContain('#d7191c'); // .a
    expect(flat).toContain('#1a9641'); // .b
    // Terminal fallback is the baseline default (#3388ff).
    expect(fillColor[fillColor.length - 1]).toBe('#3388ff');

    const strokeColor = (await readPaint(page, composite, 'line', 'line-color')) as unknown[];
    expect(strokeColor[0]).toBe('case');
    expect(JSON.stringify(strokeColor)).toContain('#fdae61'); // .c stroke

    const circleColor = (await readPaint(page, composite, 'circle', 'circle-color')) as unknown[];
    expect(circleColor[0]).toBe('case');
    expect(JSON.stringify(circleColor)).toContain('#7b3294'); // .d
  });

  test('features bake `classNames` as an array into GeoJSON properties', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);

    const classes = await page.evaluate((id) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getSource(id: string): { serialize?(): { data?: { features?: Array<{ properties?: Record<string, unknown> }> } } } };
        };
      };
      const data = v.renderer.map.getSource(id).serialize?.().data;
      return (data?.features ?? []).map((f) => f.properties?.classNames);
    }, composite);

    // Fixture has features in DOM order: .a, .b, .c, .d, unclassed.
    expect(classes).toEqual([['a'], ['b'], ['c'], ['d'], undefined]);
  });

  test('class on the geometry-child element (e.g. <map-polygon class="a">) is honoured (MapML.js parity)', async ({
    page
  }) => {
    // Matches the shape MapML.js authors use — Leaflet renders one
    // SVG element per geometry child and copies the `class` onto it.
    // Our port reads the class off the geometry child so the same
    // choropleth-style markup (see [demo/wms-live.html](../demo/wms-live.html))
    // paints correctly against a MapLibre canvas.
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);

    // Wait for the initial style + features to land.
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return Array.isArray(fc);
      },
      composite
    );

    // Insert a fresh feature with class on <map-polygon>, not on
    // <map-feature>. Also add a matching <map-style> so the paint
    // expression must include our new colour.
    await page.evaluate(() => {
      const layer = document.querySelector('map-layer')!;

      // Merge a new class rule into the existing <map-style>.
      const style = layer.querySelector('map-style')!;
      style.textContent = (style.textContent ?? '') + ' .geom-child { fill: #00abcd; }';

      // Append a feature whose class lives on <map-polygon>.
      const feat = document.createElement('map-feature');
      feat.innerHTML = `
        <map-featurecaption>Geometry-child class</map-featurecaption>
        <map-geometry cs="gcrs">
          <map-polygon class="geom-child">
            <map-coordinates>-70 40 -60 40 -60 44 -70 44 -70 40</map-coordinates>
          </map-polygon>
        </map-geometry>
      `.trim();
      layer.appendChild(feat);
    });

    // The feature's classNames property should include `geom-child`.
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getSource(id: string): {
                serialize?(): {
                  data?: {
                    features?: Array<{ properties?: Record<string, unknown> }>;
                  };
                };
              };
            };
          };
        };
        const data = v.renderer.map.getSource(id).serialize?.().data;
        const feats = data?.features ?? [];
        return feats.some((f) => {
          const cn = f.properties?.classNames;
          return Array.isArray(cn) && cn.includes('geom-child');
        });
      },
      composite
    );

    // The paint expression must now branch on the new class.
    const fc = (await readPaint(page, composite, 'fill', 'fill-color')) as unknown[];
    expect(JSON.stringify(fc)).toContain('#00abcd');
  });

  test('mutating <map-style> textContent re-emits paint expressions', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);

    // Wait for initial style application.
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return JSON.stringify(fc).includes('#d7191c');
      },
      composite
    );

    // Author edits the <map-style> — .a now paints bright yellow.
    await page.evaluate(() => {
      const s = document.querySelector('map-style')!;
      s.textContent = '.a { fill: #ffff00; }';
    });

    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return JSON.stringify(fc).includes('#ffff00');
      },
      composite
    );

    const fc = (await readPaint(page, composite, 'fill', 'fill-color')) as unknown[];
    // Old color must be gone.
    expect(JSON.stringify(fc)).not.toContain('#d7191c');
  });

  test('removing the <map-style> reverts paint to the baseline defaults', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);

    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return Array.isArray(fc) && fc[0] === 'case';
      },
      composite
    );

    // Pull the <map-style> out of the DOM.
    await page.evaluate(() => document.querySelector('map-style')?.remove());

    // Fill color reverts to the scalar default.
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return fc === '#3388ff';
      },
      composite
    );
  });

  test('mirrored <style> appears in the viewer shadow root (Track A)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    const mirrored = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        shadowRoot: ShadowRoot;
      };
      const el = v.shadowRoot.querySelector('style[data-mapml-style="mirror"]');
      return el?.textContent ?? null;
    });

    expect(mirrored).not.toBeNull();
    expect(mirrored).toContain('#d7191c');
    expect(mirrored).toContain('#7b3294');
  });

  test('adding a <map-style> after load registers with the layer', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);

    // Strip the initial style so we start from baseline.
    await page.evaluate(() => document.querySelector('map-style')?.remove());
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        return v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color') === '#3388ff';
      },
      composite
    );

    // Insert a fresh <map-style> into the layer.
    await page.evaluate(() => {
      const layer = document.querySelector('map-layer')!;
      const style = document.createElement('map-style');
      style.textContent = '.a { fill: #123456; }';
      layer.insertBefore(style, layer.firstChild);
    });

    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return Array.isArray(fc) && JSON.stringify(fc).includes('#123456');
      },
      composite
    );
  });

  test('non-class selectors log a warning and do not apply', async ({
    page
  }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return Array.isArray(fc);
      },
      composite
    );

    await page.evaluate(() => {
      const s = document.querySelector('map-style')!;
      // Type + descendant selectors — both should be rejected.
      s.textContent = 'circle { fill: red } .x .y { fill: blue }';
    });

    // Give the microtask + rebuild a beat.
    await page.waitForTimeout(100);
    const anyRejection = warnings.some((w) =>
      /class selectors are supported/i.test(w)
    );
    expect(anyRejection).toBe(true);
  });
});
