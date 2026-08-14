import { expect, test, type Page } from '@playwright/test';

/**
 * PMTiles vector-tile pipeline smoke tests.
 *
 * Fixture: [demo/pmtiles.html](../demo/pmtiles.html) — a `<map-layer>`
 * whose `<map-link rel="tile" type="application/pmtiles">` references
 * a small vendored `.pmtiles` archive (Spearfish, SD), styled by a
 * sibling `<map-link rel="stylesheet"
 * type="application/vnd.maplibre-style+json">` carrying a MapLibre
 * style-spec `layers[]` array.
 *
 * Ported behaviour: MapML.js's
 * `test/e2e/layers/templatedPMTilesMVTLayer.test.js` (pmtiles archive
 * loads; the sibling stylesheet's rules are applied; missing
 * stylesheet warns and skips). Downstream style-driven appearance
 * tests are deferred pending Playwright snapshot infrastructure.
 */

const FIXTURE = '/demo/pmtiles.html';

interface StyleLayerInfo {
  id: string;
  type: string;
  source?: string | undefined;
  sourceLayer?: string | undefined;
}

async function pmtilesLayers(page: Page): Promise<StyleLayerInfo[]> {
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
    const layers = v.renderer.map.getStyle().layers;
    // Composite ids are `map-link-N::<author-id>`; the `::` separator
    // is what disambiguates pmtiles style layers from raster / feature
    // ones.
    return layers
      .filter((l) => l.id.includes('::'))
      .map((l) => ({
        id: l.id,
        type: l.type,
        source: l.source,
        sourceLayer: l['source-layer']
      }));
  });
}

test.describe('pmtiles vector-tile pipeline', () => {
  test('the sibling MapLibre-style JSON stylesheet contributes one MapLibre style layer per entry', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Wait for the pmtiles source + style layers to be installed.
    // The style JSON declares eight layers (earth / water / landuse /
    // roads / boundaries / places-labels / pois-labels /
    // physical-points-labels), all with an `::`-namespaced id.
    await expect.poll(() => pmtilesLayers(page).then((l) => l.length)).toBe(8);

    const layers = await pmtilesLayers(page);
    const authorIds = layers.map((l) => l.id.split('::')[1]).sort();
    expect(authorIds).toEqual([
      'boundaries',
      'earth',
      'landuse',
      'physical-points-labels',
      'places-labels',
      'pois-labels',
      'roads',
      'water'
    ]);
    // Every namespaced style layer must point at the same composite
    // source id (the `<map-link>` chooses it and rewrites `source` on
    // every stylesheet layer, so authors can't accidentally target a
    // stale id).
    const sources = new Set(layers.map((l) => l.source));
    expect(sources.size).toBe(1);

    // `source-layer` values come straight from the stylesheet (they
    // key into the pmtiles archive's schema), so a subset of them is
    // fine \u2014 but the two most authoring-visible ones must survive.
    const sourceLayers = new Set(layers.map((l) => l.sourceLayer));
    expect(sourceLayers.has('water')).toBe(true);
    expect(sourceLayers.has('roads')).toBe(true);
    // Point-feature source-layers land in the stylesheet too \u2014
    // pins the spearfish archive's point vector layers
    // (`physical_point`, `pois`, `places`) actually get drawn as
    // label symbols (rather than as anonymous circles).
    expect(sourceLayers.has('places')).toBe(true);
    expect(sourceLayers.has('pois')).toBe(true);
    expect(sourceLayers.has('physical_point')).toBe(true);

    // Layer types are preserved verbatim. `symbol` proves the label
    // point features are wired through `text-field` rather than
    // rendered as generic circle markers.
    const types = new Set(layers.map((l) => l.type));
    expect(types.has('fill')).toBe(true);
    expect(types.has('line')).toBe(true);
    expect(types.has('symbol')).toBe(true);
  });

  test('the pmtiles archive is fetched via HTTP range requests', async ({
    page
  }) => {
    const archiveRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().endsWith('/data/spearfish.pmtiles')) {
        archiveRequests.push(req.url());
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Wait for at least one range request against the archive. The
    // pmtiles protocol uses ranged GETs; a single visit typically
    // fires several (metadata + covering tiles), but we only assert
    // >=1 to keep the test resilient to the archive's exact tile
    // layout.
    await expect.poll(() => archiveRequests.length).toBeGreaterThan(0);
  });

  test('no MapML console warnings on load', async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    // Give the async apply pipeline (`whenPmtilesStyleReady` + the
    // fetch) time to complete before we check for warnings.
    await expect.poll(() => pmtilesLayers(page).then((l) => l.length)).toBe(8);
    const mapmlWarnings = warnings.filter((w) => /<map-/.test(w));
    expect(mapmlWarnings, mapmlWarnings.join('\n')).toEqual([]);
  });

  test('a pmtiles tile link without a sibling MapLibre-style JSON stylesheet warns and skips', async ({
    page
  }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Clone the missing-stylesheet template into the viewer.
    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="tpl-missing-stylesheet"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // Wait for the warning to fire.
    await expect
      .poll(() =>
        warnings.some((w) =>
          /rel="tile" type="application\/pmtiles".*no.*stylesheet/i.test(w)
        )
      )
      .toBe(true);

    // No renderer layer was installed for this link (the initial
    // fixture still has 8 pmtiles layers; the orphan link adds none).
    const layers = await pmtilesLayers(page);
    expect(layers.length).toBe(8);
  });

  test('unchecking the layer hides every pmtiles style layer', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await expect.poll(() => pmtilesLayers(page).then((l) => l.length)).toBe(8);

    // Uncheck the layer via the DOM attribute (equivalent to clicking
    // the layer-control checkbox — the DOM attribute is the source of
    // truth and drives the renderer cascade). Every pmtiles style
    // layer's `visibility` should become `none`.
    await page.evaluate(() => {
      document
        .querySelector('map-layer[data-testid="lyr-light"]')
        ?.removeAttribute('checked');
    });

    await expect
      .poll(() =>
        page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as unknown as {
            renderer: {
              map: {
                getStyle(): {
                  layers: Array<{ id: string; layout?: { visibility?: string } }>;
                };
              };
            };
          };
          return v.renderer.map
            .getStyle()
            .layers.filter((l) => l.id.includes('::'))
            .every((l) => l.layout?.visibility === 'none');
        })
      )
      .toBe(true);
  });

  test('flipping `disabled` on a stylesheet cascades \u2014 the tile link re-picks the next-in-scope enabled stylesheet', async ({
    page
  }) => {
    // Ports MapML.js's `map-link-pmtiles-styles.html` light/dark
    // fixture pattern. Two sibling stylesheets share a scope with
    // one pmtiles tile link; the tile link paints with whichever
    // stylesheet is first in document order and `:not([disabled])`.
    // Runtime `disabled` toggles must cascade through
    // `<map-link>`'s attributeChangedCallback so the tile link
    // switches without the author having to remove/re-append the
    // element.
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Remove the default lyr-light so only the switching layer is
    // in play, then graft the two-stylesheets template into the
    // viewer.
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-light"]')?.remove();
      const tpl = document.querySelector(
        'template[data-testid="tpl-two-stylesheets"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // Initial: light stylesheet (first in DOM, enabled) wins \u2014 8 style layers.
    await expect
      .poll(() => pmtilesLayers(page).then((l) => l.length))
      .toBe(8);

    // Flip the light stylesheet to disabled. The tile link must
    // re-pick the dark stylesheet (4 layers) via the cascade.
    await page.evaluate(() => {
      document
        .querySelector('map-link[data-testid="ss-light"]')
        ?.setAttribute('disabled', '');
    });
    await expect
      .poll(() => pmtilesLayers(page).then((l) => l.length))
      .toBe(4);

    // Re-enable light \u2014 tile link should switch back (first in
    // document order wins again).
    await page.evaluate(() => {
      document
        .querySelector('map-link[data-testid="ss-light"]')
        ?.removeAttribute('disabled');
    });
    await expect
      .poll(() => pmtilesLayers(page).then((l) => l.length))
      .toBe(8);

    // Disabling dark while light is enabled should be a no-op for
    // the tile link (light was already the active pick).
    await page.evaluate(() => {
      document
        .querySelector('map-link[data-testid="ss-dark"]')
        ?.setAttribute('disabled', '');
    });
    // No churn expected: still 8 layers.
    const layersAfter = await pmtilesLayers(page);
    expect(layersAfter.length).toBe(8);
  });

  test('swapping `href` on an in-scope stylesheet live-reloads sibling tile links', async ({
    page
  }) => {
    // Regression: an `href` swap on an already-active
    // `<map-link rel="stylesheet"
    // type="application/vnd.maplibre-style+json">` must re-run the
    // sibling `rel="tile"` link's `#applyVectorTile` against the newly
    // fetched `layers[]`. Identity of the stylesheet element is
    // unchanged, so the pre-fix identity check in
    // `refreshIfStylesheetChanged` short-circuited and left the tile
    // link painting with the stale layers (light \u2014 8 style layers)
    // even after the JSON body changed (dark \u2014 4 style layers).
    //
    // The generation counter bumped inside `#applyPmtilesStylesheet`
    // is what turns the identity match into a mismatch; verify the
    // sibling actually re-picks up the new `layers[]`.
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Initial fixture: light stylesheet backs the tile link \u2014 8 style
    // layers rendered.
    await expect
      .poll(() => pmtilesLayers(page).then((l) => l.length))
      .toBe(8);

    // Swap the stylesheet's `href` to the dark JSON (4 layers).
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-layer[data-testid="lyr-light"] > map-link[rel="stylesheet"]'
      ) as HTMLElement;
      link.setAttribute('href', './data/pmtiles-style-dark.json');
    });

    // Sibling tile link should re-apply against the dark JSON's 4
    // `layers[]`. Poll rather than assert-once so the async fetch +
    // re-apply cascade has time to land.
    await expect
      .poll(() => pmtilesLayers(page).then((l) => l.length))
      .toBe(4);

    // Swap back to light (8 layers) to confirm the cascade isn't a
    // one-way trap.
    await page.evaluate(() => {
      const link = document.querySelector(
        'map-layer[data-testid="lyr-light"] > map-link[rel="stylesheet"]'
      ) as HTMLElement;
      link.setAttribute('href', './data/pmtiles-style.json');
    });
    await expect
      .poll(() => pmtilesLayers(page).then((l) => l.length))
      .toBe(8);
  });
});
