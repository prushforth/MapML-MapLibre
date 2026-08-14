import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * `<map-link rel="tile" type="text/mapml">` pipeline tests — the
 * MapLibre-native port of MapML.js's templated-MapML-tile layer.
 *
 * Each fetched tile is a MapML document carrying BOTH a raster
 * `<map-tile>` run AND `<map-feature>`s (in PCRS). The raster runs
 * render through the `mapmlmetatile://` protocol as a raster source;
 * the features are harvested (NOT re-parented) into a link-owned
 * GeoJSON source and styled by the enclosing `<map-layer>`'s
 * `<map-style>`.
 *
 * Every fetch (tile MapML + raster image) targets a fake host so the
 * whole pipeline runs with `page.route` intercepts — no live GeoServer.
 *
 * Fixture: [demo/link-tile-mapml.html](../demo/link-tile-mapml.html).
 */

const FIXTURE = '/demo/link-tile-mapml.html';

// A full 256x256 opaque PNG for the raster `<map-tile src>`. A real
// tile size (not a degenerate 1x1) so `createImageBitmap` decodes it
// reliably in headless Chromium — MapLibre v6's raster pipeline routes
// custom-protocol bytes through its own un-retried `createImageBitmap`,
// and a 1x1 stub intermittently loses that decode race and wedges the
// tile so the map never reaches `idle`.
const PNG_TILE =
  'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAACX0lEQVR42u3UMQEAAAjDsPn3OC1gAAfkiIEeTdsBfooIYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAGIAIYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAGIAIYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAGIAQYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGAAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAcFky2jXLTHD6TgAAAABJRU5ErkJggg==';

// PCRS (Web Mercator metres) coordinates near the Spearfish view
// centre (lon -103.755913, lat 44.439932). Returned verbatim in the
// tile MapML so the spec can prove the `cs="pcrs"` -> lng/lat
// conversion happened (harvested detached features must inherit the
// document's `<map-meta name="cs">`).
const PCRS_LINE = '-11552000 5604000 -11549000 5606000';
const PCRS_POINT = '-11550500 5605000';

// A polygon whose top + closing edges are `<map-span class="bbox">`
// tile-clip runs (hidden) and whose middle run is the real boundary.
// Full ring A B C D A; visible boundary is the bare-text run `B C D`.
const PCRS_POLY_A = '-11552000 5604000';
const PCRS_POLY_B = '-11552000 5605000';
const PCRS_POLY_C = '-11550500 5605500';
const PCRS_POLY_D = '-11550000 5604000';

/**
 * Serve a MapML tile for the requested {z}/{x}/{y}. The `<map-tile>`
 * carries col/row/zoom matching the request (so the protocol's
 * `map-tile[col][row][zoom]` selector finds it and reports a run),
 * plus two PCRS features shared across every tile.
 */
function buildTileMapml(z: string, x: string, y: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Fixture tile ${z}/${x}/${y}</map-title>
    <map-meta name="projection" content="OSMTILE"></map-meta>
    <map-meta name="cs" content="pcrs"></map-meta>
  </map-head>
  <map-body>
    <map-tile col="${x}" row="${y}" zoom="${z}" src="https://img.example.test/dem/${z}/${x}/${y}.png"></map-tile>
    <map-feature id="fixture-line-${z}-${x}-${y}" class="simple_streams-r1-s1">
      <map-featurecaption>Fixture stream</map-featurecaption>
      <map-geometry>
        <map-linestring>
          <map-coordinates>${PCRS_LINE}</map-coordinates>
        </map-linestring>
      </map-geometry>
    </map-feature>
    <map-feature id="fixture-point-${z}-${x}-${y}" class="point-r1-s1">
      <map-featurecaption>Fixture point</map-featurecaption>
      <map-geometry>
        <map-point>
          <map-coordinates>${PCRS_POINT}</map-coordinates>
        </map-point>
      </map-geometry>
    </map-feature>
    <map-feature id="fixture-poly-${z}-${x}-${y}" class="restricted-r1-s1">
      <map-featurecaption>Fixture restricted area</map-featurecaption>
      <map-geometry>
        <map-polygon>
          <map-coordinates>
            <map-span class="bbox">${PCRS_POLY_A} ${PCRS_POLY_B}</map-span> ${PCRS_POLY_B} ${PCRS_POLY_C} ${PCRS_POLY_D} <map-span class="bbox">${PCRS_POLY_D} ${PCRS_POLY_A}</map-span>
          </map-coordinates>
        </map-polygon>
      </map-geometry>
    </map-feature>
  </map-body>
</mapml->`;
}

async function stubTiles(page: Page): Promise<void> {
  // Templated MapML tile documents.
  await page.route('**/tiles.example.test/**', (route: Route) => {
    const url = new URL(route.request().url());
    const z = url.searchParams.get('tilematrix') ?? '?';
    const x = url.searchParams.get('TileCol') ?? '?';
    const y = url.searchParams.get('TileRow') ?? '?';
    route.fulfill({
      status: 200,
      contentType: 'text/mapml',
      body: buildTileMapml(z, x, y)
    });
  });
  // Raster tile images referenced by each `<map-tile src>`.
  await page.route('**/img.example.test/**', (route: Route) => {
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(PNG_TILE, 'base64')
    });
  });
}

async function waitForMapReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

interface CoordSample {
  type: string;
  first: number[];
}

/** Snapshot the link-owned feature source: count + first coordinate of each feature. */
async function featureSample(page: Page, sourceId: string): Promise<CoordSample[]> {
  return page.evaluate((id: string) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getSource(id: string):
            | { _data?: { geojson?: unknown; features?: unknown } }
            | undefined;
        };
      };
    };
    const src = v?.renderer?.map?.getSource?.(id) as
      | { _data?: { geojson?: { features?: unknown[] }; features?: unknown[] } }
      | undefined;
    const data = src?._data;
    const fc = (data?.geojson ?? data) as { features?: unknown[] } | undefined;
    const feats = (fc?.features ?? []) as Array<{
      geometry?: { type?: string; coordinates?: unknown };
    }>;
    return feats.map((f) => {
      const g = f.geometry;
      let first: number[] = [];
      let cur = g?.coordinates as unknown;
      // Drill through Polygon / LineString nesting to the first [x, y].
      while (Array.isArray(cur) && Array.isArray(cur[0])) {
        cur = cur[0];
      }
      if (Array.isArray(cur) && typeof cur[0] === 'number') {
        first = cur as number[];
      }
      return { type: g?.type ?? '', first };
    });
  }, sourceId);
}

/** Ordered MapLibre style-layer ids for the link's raster runs + feature composite. */
async function linkLayerOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
    };
    return v.renderer.map
      .getStyle()
      .layers.map((l) => l.id)
      .filter((id) => id.startsWith('map-link-'));
  });
}

/** The link-owned feature source id (`<link id>::features`). */
async function featureSourceId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string; source?: string }> } } };
    };
    for (const l of v.renderer.map.getStyle().layers) {
      if (l.id.startsWith('map-link-') && /:(fill|line|circle)$/.test(l.id)) {
        return l.source ?? '';
      }
    }
    return '';
  });
}

test.describe('<map-link rel="tile" type="text/mapml">', () => {
  test('harvests PCRS features into a link-owned source, converting them to lng/lat', async ({
    page
  }) => {
    await stubTiles(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    const sourceId = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { layers: Array<{ id: string; source?: string }> } };
        };
      };
      return new Promise<string>((resolve) => {
        const poll = () => {
          for (const l of v.renderer.map.getStyle().layers) {
            if (l.id.startsWith('map-link-') && /:(fill|line|circle)$/.test(l.id)) {
              resolve(l.source ?? '');
              return;
            }
          }
          requestAnimationFrame(poll);
        };
        poll();
      });
    });
    expect(sourceId).toMatch(/^map-link-\d+::features$/);

    // Features should populate after the first tiles parse.
    await expect
      .poll(async () => (await featureSample(page, sourceId)).length, {
        timeout: 10000
      })
      .toBeGreaterThan(0);

    const sample = await featureSample(page, sourceId);
    // Every harvested feature must be in GCRS lng/lat degrees near
    // the Spearfish view (lon ~ -103.7, lat ~ 44.4), NOT the raw PCRS
    // metres (~ -11.5M, ~5.6M) the fixture emitted.
    for (const f of sample) {
      expect(f.first[0]).toBeGreaterThan(-104);
      expect(f.first[0]).toBeLessThan(-103);
      expect(f.first[1]).toBeGreaterThan(44);
      expect(f.first[1]).toBeLessThan(45);
    }
    // Both geometry kinds survived the round-trip.
    const types = new Set(sample.map((s) => s.type));
    expect(types.has('LineString')).toBe(true);
    expect(types.has('Point')).toBe(true);
  });

  test('renders raster runs beneath the harvested feature layers (painter order)', async ({
    page
  }) => {
    await stubTiles(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await expect
      .poll(async () => (await linkLayerOrder(page)).length, { timeout: 10000 })
      .toBeGreaterThan(1);

    const order = await linkLayerOrder(page);
    const firstRunIdx = order.findIndex((id) => /::run\d+$/.test(id));
    const firstFeatureIdx = order.findIndex((id) => /::features:/.test(id));
    expect(firstRunIdx).toBeGreaterThanOrEqual(0);
    expect(firstFeatureIdx).toBeGreaterThanOrEqual(0);
    // Raster run(s) must sit below the feature composite layers.
    expect(firstRunIdx).toBeLessThan(firstFeatureIdx);
  });

  test('tears down both the raster runs and the feature source when the layer is removed', async ({
    page
  }) => {
    await stubTiles(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await expect
      .poll(async () => (await linkLayerOrder(page)).length, { timeout: 10000 })
      .toBeGreaterThan(1);

    const sourceId = await featureSourceId(page);
    expect(sourceId).not.toBe('');

    await page.evaluate(() => {
      document.querySelector('map-layer')?.remove();
    });

    await expect.poll(async () => (await linkLayerOrder(page)).length).toBe(0);

    const sourceGone = await page.evaluate((id: string) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getSource(id: string): unknown } };
      };
      return v.renderer.map.getSource(id) === undefined;
    }, sourceId);
    expect(sourceGone).toBe(true);
  });

  test('hides `<map-span class="bbox">` tile-clip polygon boundaries', async ({
    page
  }) => {
    await stubTiles(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    const sourceId = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getStyle(): { layers: Array<{ id: string; source?: string }> } };
        };
      };
      return new Promise<string>((resolve) => {
        const poll = () => {
          for (const l of v.renderer.map.getStyle().layers) {
            if (l.id.startsWith('map-link-') && /:(fill|line|circle)$/.test(l.id)) {
              resolve(l.source ?? '');
              return;
            }
          }
          requestAnimationFrame(poll);
        };
        poll();
      });
    });

    // Wait for the span-bearing polygon to land in the source.
    await expect
      .poll(
        async () =>
          page.evaluate((id: string) => {
            const v = document.querySelector('mapml-viewer') as unknown as {
              renderer: { map: { getSource(id: string): { _data?: unknown } | undefined } };
            };
            const src = v.renderer.map.getSource(id) as
              | { _data?: { geojson?: { features?: unknown[] }; features?: unknown[] } }
              | undefined;
            const fc = (src?._data?.geojson ?? src?._data) as
              | { features?: unknown[] }
              | undefined;
            return (fc?.features ?? []).length;
          }, sourceId),
        { timeout: 10000 }
      )
      .toBeGreaterThan(0);

    const shape = await page.evaluate((id: string) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getSource(id: string): { _data?: unknown } | undefined } };
      };
      const src = v.renderer.map.getSource(id) as
        | {
            _data?: {
              geojson?: { features?: GeoJSON.Feature[] };
              features?: GeoJSON.Feature[];
            };
          }
        | undefined;
      const fc = (src?._data?.geojson ?? src?._data) as
        | { features?: GeoJSON.Feature[] }
        | undefined;
      const feats = fc?.features ?? [];
      let fillWithBoundaryEmitted = 0;
      let bboxSegments = 0;
      let realBoundarySegments = 0;
      for (const f of feats) {
        const g = f.geometry?.type;
        const p = (f.properties ?? {}) as {
          boundaryEmitted?: boolean;
          classNames?: string[];
        };
        if (g === 'Polygon' || g === 'MultiPolygon') {
          if (p.boundaryEmitted === true) fillWithBoundaryEmitted++;
        } else if (g === 'LineString' || g === 'MultiLineString') {
          if ((p.classNames ?? []).includes('bbox')) bboxSegments++;
          else if ((p.classNames ?? []).includes('restricted-r1-s1'))
            realBoundarySegments++;
        }
      }
      return { fillWithBoundaryEmitted, bboxSegments, realBoundarySegments };
    }, sourceId);

    // The polygon fill is flagged so the line sub-layer skips its
    // whole-ring outline; the two `bbox` spans + the real boundary run
    // are emitted as separate LineStrings.
    expect(shape.fillWithBoundaryEmitted).toBeGreaterThan(0);
    expect(shape.bboxSegments).toBeGreaterThan(0);
    expect(shape.realBoundarySegments).toBeGreaterThan(0);

    // `.bbox { display:none }` must collapse the tile-edge stroke to
    // zero opacity while the real boundary keeps a visible stroke.
    const opacity = await page.evaluate((id: string) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getStyle(): { layers: Array<{ id: string; source?: string }> };
            setLayoutProperty?: unknown;
            style: {
              _layers?: Record<string, unknown>;
            };
          };
        };
      };
      const map = v.renderer.map as unknown as {
        getStyle(): { layers: Array<{ id: string; source?: string }> };
        getPaintProperty(layerId: string, name: string): unknown;
      };
      let lineLayer = '';
      for (const l of map.getStyle().layers) {
        if (l.source === id && l.id.endsWith(':line')) lineLayer = l.id;
      }
      return JSON.stringify(map.getPaintProperty(lineLayer, 'line-opacity'));
    }, sourceId);

    // Expression carries a `bbox → 0` branch.
    expect(opacity).toContain('"bbox"');
    const expr = JSON.parse(opacity) as unknown[];
    const bboxIdx = expr.findIndex(
      (e) => Array.isArray(e) && JSON.stringify(e).includes('"bbox"')
    );
    expect(bboxIdx).toBeGreaterThan(0);
    // The value immediately after the bbox predicate is its opacity.
    expect(expr[bboxIdx + 1]).toBe(0);
  });

  test('sibling rel="query" (WMTS GetFeatureInfo, text/mapml) sends tile-local i/j + tile col/row/zoom and opens a popup', async ({
    page
  }) => {
    await stubTiles(page);

    const queryBody = `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-meta name="projection" content="OSMTILE"></map-meta>
    <map-meta name="cs" content="pcrs"></map-meta>
  </map-head>
  <map-body>
    <map-feature id="queried-1">
      <map-featurecaption>Queried stream</map-featurecaption>
      <map-properties><p>name: Queried stream</p></map-properties>
      <map-geometry>
        <map-point><map-coordinates>-11550500 5605000</map-coordinates></map-point>
      </map-geometry>
    </map-feature>
  </map-body>
</mapml->`;

    const infoRequests: URLSearchParams[] = [];
    await page.route('**/query.example.test/**', (route: Route) => {
      infoRequests.push(new URL(route.request().url()).searchParams);
      route.fulfill({ status: 200, contentType: 'text/mapml', body: queryBody });
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    const box = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const r = v.getBoundingClientRect();
      return { left: r.left, top: r.top, w: r.width, h: r.height };
    });
    await page.mouse.click(
      box.left + Math.round(box.w * 0.5),
      box.top + Math.round(box.h * 0.5)
    );

    await expect.poll(() => infoRequests.length).toBeGreaterThan(0);
    const params = infoRequests[0]!;

    // Tile-local pixel offsets: integers within a 256px tile.
    const i = Number(params.get('i'));
    const j = Number(params.get('j'));
    expect(Number.isInteger(i)).toBe(true);
    expect(Number.isInteger(j)).toBe(true);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(256);
    expect(j).toBeGreaterThanOrEqual(0);
    expect(j).toBeLessThan(256);

    // The clicked tile's WMTS col/row/zoom (tilematrix, no position).
    const col = Number(params.get('TileCol'));
    const row = Number(params.get('TileRow'));
    const zoom = Number(params.get('tilematrix'));
    expect(Number.isInteger(col)).toBe(true);
    expect(Number.isInteger(row)).toBe(true);
    expect(col).toBeGreaterThan(0);
    expect(row).toBeGreaterThan(0);
    // Zoom matches the viewer's integer zoom (fixture starts at 12).
    const mapZoom = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getZoom(): number } };
      };
      return Math.round(v.renderer.map.getZoom());
    });
    expect(zoom).toBe(mapZoom);

    // The returned feature opens a popup.
    const caption = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        shadowRoot: ShadowRoot;
      };
      for (let n = 0; n < 60; n++) {
        const h3 = v.shadowRoot.querySelector(
          '.mapml-feature-content-popup .mapml-popup-content h3'
        );
        if (h3) return h3.textContent;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(caption).toContain('Queried stream');
  });
});
