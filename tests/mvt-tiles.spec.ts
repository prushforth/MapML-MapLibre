import { expect, test, type Page } from './hermetic-test';

/**
 * XYZ MVT (Mapbox Vector Tile) pipeline smoke tests.
 *
 * Fixture: [demo/mvt-tiles.html](../demo/mvt-tiles.html) — a
 * `<map-layer>` whose `<map-link rel="tile"
 * type="application/vnd.mapbox-vector-tile">` references a static
 * set of `.mvt` tiles extracted from Spearfish's
 * `spearfish.pmtiles` archive,
 * styled by a sibling `<map-link rel="stylesheet"
 * type="application/vnd.maplibre-style+json">` carrying a MapLibre
 * style-spec `layers[]` array.
 *
 * This complements the pmtiles suite in [pmtiles.spec.ts](pmtiles.spec.ts):
 * both share the stylesheet + `layers[]` pipeline, but this path
 * skips the `pmtiles://` protocol handler and instead lets MapLibre
 * fetch tiles over plain HTTP with the `{z}`/`{x}`/`{y}` template it
 * substitutes internally.
 */

const FIXTURE = '/demo/mvt-tiles.html';

interface StyleLayerInfo {
  id: string;
  type: string;
  source?: string | undefined;
  sourceLayer?: string | undefined;
}

async function mvtLayers(page: Page): Promise<StyleLayerInfo[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): {
            layers: Array<{
              id: string;
              type: string;
              source?: string;
              'source-layer'?: string;
            }>;
          };
        };
      };
    };
    return v.renderer.map
      .getStyle()
      .layers.filter((l) => l.id.includes('::'))
      .map((l) => ({
        id: l.id,
        type: l.type,
        source: l.source,
        sourceLayer: l['source-layer']
      }));
  });
}

async function mvtSourceSpec(page: Page): Promise<{
  type?: string;
  tiles?: string[];
  url?: string;
}> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): {
            sources: Record<
              string,
              { type?: string; tiles?: string[]; url?: string }
            >;
          };
        };
      };
    };
    const sources = v.renderer.map.getStyle().sources;
    for (const [id, spec] of Object.entries(sources)) {
      if (id.startsWith('map-link-')) return spec;
    }
    return {};
  });
}

test.describe('XYZ MVT vector-tile pipeline', () => {
  test('the source spec uses MapLibre-native {z}/{x}/{y} in its tiles URL and no pmtiles:// prefix', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Wait for the vector source to land in the style. The default
    // fixture uses `<map-input name="z|x|y">` \u2014 short names that
    // pass through the URL-template engine as a 1:1 substitute.
    await expect.poll(() => mvtLayers(page).then((l) => l.length)).toBe(8);

    const source = await mvtSourceSpec(page);
    expect(source.type).toBe('vector');
    expect(Array.isArray(source.tiles)).toBe(true);
    expect(source.tiles!.length).toBe(1);
    expect(source.tiles![0]).toMatch(
      /\/demo\/data\/mvt\/\{z\}\/\{x\}\/\{y\}\.mvt$/
    );
    // The MVT path must NOT create a pmtiles:// URL \u2014 that's the
    // pmtiles-archive branch. `url` on a vector source is where the
    // pmtiles branch stashes its URL, so it must be absent here.
    expect(source.url).toBeUndefined();
  });

  test('MVT tiles are fetched over plain HTTP with concrete z/x/y coordinates', async ({
    page
  }) => {
    const tileRequests: Array<{ z: number; x: number; y: number }> = [];
    page.on('request', (req) => {
      const m = /\/demo\/data\/mvt\/(\d+)\/(\d+)\/(\d+)\.mvt$/.exec(req.url());
      if (m) {
        tileRequests.push({
          z: Number(m[1]),
          x: Number(m[2]),
          y: Number(m[3])
        });
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Wait for at least one tile request. The fixture is centred on
    // Spearfish (lat 44.5, lon -103.8) at zoom 10 so tiles around
    // ~z10/210/380 (the exact numbers depend on the viewport size)
    // should be fetched.
    await expect.poll(() => tileRequests.length).toBeGreaterThan(0);

    for (const t of tileRequests) {
      // Sanity: each coordinate is a plausible tile index at its zoom.
      const max = (1 << t.z) - 1;
      expect.soft(t.z).toBeGreaterThanOrEqual(0);
      expect.soft(t.z).toBeLessThanOrEqual(20);
      expect.soft(t.x).toBeGreaterThanOrEqual(0);
      expect.soft(t.x).toBeLessThanOrEqual(max);
      expect.soft(t.y).toBeGreaterThanOrEqual(0);
      expect.soft(t.y).toBeLessThanOrEqual(max);
    }
  });

  test('author-named <map-input> variables get rewritten to {z}/{x}/{y}', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => mvtLayers(page).then((l) => l.length)).toBe(8);

    // Clone the authored-vars template into the viewer. It uses
    // `<map-input name="level|col|row">` referenced by
    // `{level}/{col}/{row}` in the tref \u2014 the URL-template engine
    // must rewrite these to MapLibre-native tokens before the source
    // is added.
    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="tpl-authored-vars"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // Two vector-tile handles now, each with 8 style layers.
    await expect.poll(() => mvtLayers(page).then((l) => l.length)).toBe(16);

    // Both source specs use MapLibre-native tokens; the second
    // (authored-vars) source's tiles URL must match the
    // `{z}/{x}/{y}` shape rather than `{level}/{col}/{row}`.
    const tilesUrls = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getStyle(): {
              sources: Record<
                string,
                { tiles?: string[] }
              >;
            };
          };
        };
      };
      const out: string[] = [];
      for (const [id, spec] of Object.entries(v.renderer.map.getStyle().sources)) {
        if (id.startsWith('map-link-') && spec.tiles && spec.tiles[0]) {
          out.push(spec.tiles[0]);
        }
      }
      return out;
    });
    expect(tilesUrls.length).toBe(2);
    for (const url of tilesUrls) {
      expect(url).toMatch(/\/\{z\}\/\{x\}\/\{y\}\.mvt$/);
      expect(url).not.toMatch(/\{level\}|\{col\}|\{row\}/);
    }
  });

  test('a variable-free MVT tref warns and skips', async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => mvtLayers(page).then((l) => l.length)).toBe(8);

    // Clone the bad template. A tref without `{z}`/`{x}`/`{y}` (or
    // author-named substitutes) would fetch the same tile URL for
    // every viewport, so `<map-link>` warns rather than installing
    // the source.
    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="tpl-bad-varless"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    await expect
      .poll(() =>
        warnings.some((w) =>
          /XYZ MVT tref must include.*\{z\}.*\{x\}.*\{y\}/i.test(w)
        )
      )
      .toBe(true);

    // No renderer layer installed for the bad link (the initial
    // fixture still has 8 layers; the orphan link adds none).
    const layers = await mvtLayers(page);
    expect(layers.length).toBe(8);
  });

  test('a MVT tref whose tokens have no <map-input> siblings warns and skips (MapML markup contract)', async ({
    page
  }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => mvtLayers(page).then((l) => l.length)).toBe(8);

    // Clone the no-inputs template. Tokens are present in the tref
    // (`{z}/{x}/{y}`) but no `<map-input>` siblings back them \u2014
    // the MapML markup contract requires every token to be declared
    // as a `<map-input>`. The URL-template engine catches this and
    // warns rather than substituting.
    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="tpl-bad-nomapinputs"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // Match the URL-template engine's diagnostic, which cites the
    // first offending token by name.
    await expect
      .poll(() =>
        warnings.some((w) =>
          /tref references \{z\} but no <map-input name="z"> was found/i.test(w)
        )
      )
      .toBe(true);

    // No renderer layer for the bad link.
    const layers = await mvtLayers(page);
    expect(layers.length).toBe(8);
  });

  test('<map-input> min/max propagate to MapLibre `bounds`/`minzoom`/`maxzoom`, with the zoom input\'s `value=` interpreting tilematrix axes', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => mvtLayers(page).then((l) => l.length)).toBe(8);

    // Clone the input-bounded template. It declares
    //   <map-input type="zoom" min="8" max="12" value="10">
    //   <map-input axis="column" units="tilematrix" min="215" max="218">
    //   <map-input axis="row"    units="tilematrix" min="369" max="372">
    // The `value="10"` on the zoom input BINDS the column/row min/max
    // to tile-index space at zoom 10 \u2014 without it those raw numbers
    // would be meaningless (a tile column has no intrinsic geographic
    // width; only column-at-zoom does). `<map-link>.extent` folds
    // those together into a GCRS envelope, which we forward as
    // MapLibre's source `bounds`.
    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="tpl-input-bounds"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // Wait for the new layer's style layers to install.
    await expect.poll(() => mvtLayers(page).then((l) => l.length)).toBe(16);

    // Pull the second vector source (belonging to the freshly-cloned
    // layer). The first one is the base fixture; the second is the
    // input-bounded template.
    const source = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getStyle(): {
              sources: Record<
                string,
                {
                  type?: string;
                  bounds?: [number, number, number, number];
                  minzoom?: number;
                  maxzoom?: number;
                }
              >;
            };
          };
        };
      };
      const entries = Object.entries(v.renderer.map.getStyle().sources).filter(
        ([id]) => id.startsWith('map-link-')
      );
      // Sort by numeric id suffix so the "second-registered" source
      // comes last regardless of Object.entries insertion order.
      entries.sort((a, b) => {
        const na = Number(a[0].replace(/^map-link-/, ''));
        const nb = Number(b[0].replace(/^map-link-/, ''));
        return na - nb;
      });
      return entries[entries.length - 1]![1];
    });

    // minzoom/maxzoom come from the zoom input's `min`/`max`. Sanity:
    // both are integers within the input's declared range.
    expect(source.minzoom).toBe(8);
    expect(source.maxzoom).toBe(12);

    // `bounds` is `[west, south, east, north]` in WGS84 degrees.
    // Length + orientation invariants first.
    expect(Array.isArray(source.bounds)).toBe(true);
    expect(source.bounds!).toHaveLength(4);
    const [west, south, east, north] = source.bounds!;
    expect(west).toBeLessThan(east);
    expect(south).toBeLessThan(north);

    // Web-Mercator tile columns 215..218 at z=10 span longitudes
    // roughly -104.41 .. -103.36 (Spearfish, SD). Rows 369..372 span
    // latitudes roughly 44.10 .. 44.85. Assert within 0.5\u00b0 to avoid
    // fragility around the exact tilematrixToPcrs rounding while
    // still proving the `value="10"` interpretation IS what drove
    // the bbox \u2014 interpreting the same columns/rows at zoom 12
    // would yield a bbox 16\u00d7 smaller (well under 0.5\u00b0), so a
    // failed z-binding would fail this test.
    expect(west).toBeCloseTo(-104.41, 1);
    expect(east).toBeCloseTo(-103.36, 1);
    expect(south).toBeCloseTo(44.1, 1);
    expect(north).toBeCloseTo(44.85, 1);
  });

  test('zoom-to-layer with input-bound extent pans to Spearfish (not lat=0)', async ({
    page
  }) => {
    // Regression test for the "zoom-to-layer sends lat to 0" bug that
    // hid behind `<map-layer>.extent` reading only the parent-layer's
    // `<map-meta name="zoom">` and ignoring the `<map-input>` axes.
    // With the fix, the same `<map-input>`-derived extent that drives
    // MapLibre's source `bounds` also drives `MapLayer.extent`, so
    // zoom-to-layer resolves to the Spearfish bbox instead of the
    // world extent fallback (center 0/0 at zoom 0).
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: { map?: { getCenter(): { lng: number; lat: number } } };
      };
      return v?.renderer?.map !== undefined;
    });

    // Drive the map away from the initial (44.5, -103.8) view so a
    // broken zoom-to that kept the current center would still fail.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            jumpTo(opts: { center: [number, number]; zoom: number }): void;
          };
        };
      };
      v.renderer.map.jumpTo({ center: [10, 20], zoom: 2 });
    });

    // Invoke the same code path as the layer-context-menu's "Zoom To
    // Layer" item: `<map-layer>.zoomTo()`.
    await page.evaluate(() => {
      const layer = document.querySelector(
        'map-layer[data-testid="lyr-mvt-inputbounds"]'
      ) as unknown as { zoomTo(): void };
      layer.zoomTo();
    });

    const center = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getCenter(): { lng: number; lat: number };
            getZoom(): number;
          };
        };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat, zoom: v.renderer.map.getZoom() };
    });

    // The bbox spans roughly lat 44.10..44.85, lon -104.41..-103.36,
    // so fitBounds should land near the bbox center at Spearfish.
    // Loose \u00b1 tolerance so the test doesn't shatter on MapLibre's
    // exact zoom-picking.
    expect(center.lng).toBeGreaterThan(-105);
    expect(center.lng).toBeLessThan(-103);
    expect(center.lat).toBeGreaterThan(43.5);
    expect(center.lat).toBeLessThan(45.5);
    expect(center.zoom).toBeGreaterThan(7);
  });

  test('a stylesheet disabled by its media while the tiles wait for it is passed over silently', async ({
    page
  }) => {
    // The first stylesheet in scope wins, but its media doesn't match
    // (the page is en-US): it is disabled just after connecting, while
    // the tile link is already waiting for it. The tile link re-picks
    // the second; the abandoned wait is not a failure to report.
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.waitForLoadState('load');
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer')!;
      const layer = viewer.querySelector('map-layer')!.cloneNode(true) as HTMLElement;
      for (const l of viewer.querySelectorAll('map-layer')) l.remove();
      const light = layer.querySelector('map-link[rel="stylesheet"]')!;
      const french = light.cloneNode() as HTMLElement;
      french.setAttribute('href', './data/pmtiles-style-dark.json');
      french.setAttribute('media', '(prefers-lang: fr)');
      light.before(french);
      viewer.append(layer);
    });
    // pmtiles-style.json has 8 layers, pmtiles-style-dark.json 4.
    await expect.poll(async () => (await mvtLayers(page)).length).toBe(8);
    expect(warnings.filter((w) => /stylesheet failed to load/.test(w))).toEqual([]);
  });
});
