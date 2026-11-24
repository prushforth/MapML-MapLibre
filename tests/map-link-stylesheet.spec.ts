import { expect, test, type Page } from './hermetic-test';

/**
 * `<map-link rel="stylesheet" href="…">` — external CSS document
 * feeding the same style-aggregator as `<map-style>`. Track D.
 *
 * Uses Playwright network interception (matches the pattern shared
 * with wms-image.spec.ts / wms-query.spec.ts) so the stylesheet
 * body is served synthetically without a real HTTP server dep.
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

test.describe('<map-link rel="stylesheet">', () => {
  test('fetches the href, compiles it, and applies paint expressions', async ({
    page
  }) => {
    // Serve a synthetic stylesheet for the fake host used below.
    await page.route(
      'https://stylesheet.example.test/**',
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/css',
          body: '.a { fill: #123abc; } .b { fill: #abc123; }'
        });
      }
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);

    // Strip the inline <map-style> so the only style contributor
    // is the stylesheet link we're about to add.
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

    // Insert the <map-link rel="stylesheet">.
    await page.evaluate(() => {
      const layer = document.querySelector('map-layer')!;
      const link = document.createElement('map-link');
      link.setAttribute('rel', 'stylesheet');
      link.setAttribute('href', 'https://stylesheet.example.test/theme.css');
      layer.insertBefore(link, layer.firstChild);
    });

    // Fetch → compile → push pipeline resolves.
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return Array.isArray(fc) && JSON.stringify(fc).includes('#123abc');
      },
      composite,
      { timeout: 5000 }
    );

    const fc = await page.evaluate(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        return v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
      },
      composite
    );
    const flat = JSON.stringify(fc);
    expect(flat).toContain('#123abc');
    expect(flat).toContain('#abc123');
  });

  test('a stylesheet the dev server would serve as a module is fetched as CSS', async ({
    page
  }) => {
    // Not mocked: Vite answers a plain fetch of a .css URL with a
    // JavaScript module that injects the CSS, and only sends the CSS to
    // a request that accepts text/css, as a stylesheet <link> does.
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);
    await page.evaluate(() => {
      document.querySelector('map-style')?.remove();
      const layer = document.querySelector('map-layer')!;
      const link = document.createElement('map-link');
      link.setAttribute('rel', 'stylesheet');
      link.setAttribute('href', '/demo/data/map-link-stylesheet.css');
      layer.insertBefore(link, layer.firstChild);
    });
    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return JSON.stringify(fc).includes('#123abc');
      },
      composite,
      { timeout: 5000 }
    );
  });

  test('removing the stylesheet reverts paint to the baseline', async ({
    page
  }) => {
    await page.route(
      'https://stylesheet.example.test/**',
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/css',
          body: '.a { fill: #ff00ff; }'
        });
      }
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);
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

    await page.evaluate(() => {
      const layer = document.querySelector('map-layer')!;
      const link = document.createElement('map-link');
      link.setAttribute('rel', 'stylesheet');
      link.setAttribute('href', 'https://stylesheet.example.test/theme.css');
      layer.insertBefore(link, layer.firstChild);
    });

    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
        return Array.isArray(fc) && JSON.stringify(fc).includes('#ff00ff');
      },
      composite,
      { timeout: 5000 }
    );

    await page.evaluate(() =>
      document.querySelector('map-link[rel="stylesheet"]')?.remove()
    );

    await page.waitForFunction(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        return v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color') === '#3388ff';
      },
      composite,
      { timeout: 5000 }
    );
  });

  test('failed fetch logs a warning and leaves paint at baseline', async ({
    page
  }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.route(
      'https://stylesheet.example.test/**',
      async (route) => {
        await route.fulfill({ status: 404, body: 'not found' });
      }
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    const composite = await waitForComposite(page);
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

    await page.evaluate(() => {
      const layer = document.querySelector('map-layer')!;
      const link = document.createElement('map-link');
      link.setAttribute('rel', 'stylesheet');
      link.setAttribute('href', 'https://stylesheet.example.test/broken.css');
      layer.insertBefore(link, layer.firstChild);
    });

    // Give the fetch a beat to complete.
    await page.waitForTimeout(500);

    const fc = await page.evaluate(
      (id) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getPaintProperty(id: string, p: string): unknown } };
        };
        return v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
      },
      composite
    );
    expect(fc).toBe('#3388ff');
    expect(warnings.some((w) => /404|HTTP\s*404/i.test(w))).toBe(true);
  });
});
