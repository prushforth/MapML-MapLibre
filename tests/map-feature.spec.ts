import { expect, test, type Page } from '@playwright/test';

/**
 * Element-level tests for `<map-feature>`.
 *
 * v1 slice: exercise the custom-element upgrade path, MapLibre GeoJSON
 * source / sub-layer registration, `.extent` envelope shape, and layer
 * bounds unioning. Full interactivity (popup, focus-proxy overlay,
 * click) is deferred to a later slice — see [../TODO.md](../TODO.md).
 *
 * Fixture: [demo/map-feature.html](../demo/map-feature.html) — one
 * OSM tile layer, one `<map-layer>` with three inline GCRS features
 * (Point, LineString, Polygon), and a second `<map-layer>` with one
 * PCRS polygon.
 */

const FIXTURE = '/demo/map-feature.html';

interface FeatureLayerSnapshot {
  fill: boolean;
  line: boolean;
  circle: boolean;
  visibility: {
    fill: string;
    line: string;
    circle: string;
  };
  featureCount: number;
}

async function featureLayers(page: Page): Promise<FeatureLayerSnapshot[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): { layers: Array<{ id: string; source?: string; type: string }> };
          getLayoutProperty(id: string, prop: string): unknown;
          getSource(id: string): unknown;
        };
      };
    };
    const map = v.renderer.map;
    const layers = map.getStyle().layers;
    const composites = new Set<string>();
    for (const l of layers) {
      const m = /^(map-features-\d+):(fill|line|circle)$/.exec(l.id);
      if (m) composites.add(m[1]!);
    }
    const out: FeatureLayerSnapshot[] = [];
    for (const id of composites) {
      const fill = layers.find((l) => l.id === `${id}:fill`);
      const line = layers.find((l) => l.id === `${id}:line`);
      const circle = layers.find((l) => l.id === `${id}:circle`);
      // `serialize()` mirrors the source's initial `data`. It's the
      // documented public API on `GeoJSONSource`; the internal
      // `_data` field only stabilises after a worker round-trip.
      const src = map.getSource(id) as
        | { serialize?(): { data?: { features?: unknown[] } } }
        | undefined;
      const data = src?.serialize?.().data;
      out.push({
        fill: fill !== undefined,
        line: line !== undefined,
        circle: circle !== undefined,
        visibility: {
          fill:
            (map.getLayoutProperty(`${id}:fill`, 'visibility') as string | undefined) ??
            'visible',
          line:
            (map.getLayoutProperty(`${id}:line`, 'visibility') as string | undefined) ??
            'visible',
          circle:
            (map.getLayoutProperty(`${id}:circle`, 'visibility') as string | undefined) ??
            'visible'
        },
        featureCount: Array.isArray(data?.features) ? data!.features!.length : 0
      });
    }
    return out;
  });
}

async function waitForFeatureLayerCount(page: Page, count: number): Promise<void> {
  await page.waitForFunction((expected) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer?: { map?: { getStyle?(): { layers?: Array<{ id: string }> } | undefined } };
    };
    const layers = v?.renderer?.map?.getStyle?.()?.layers ?? [];
    const composites = new Set<string>();
    for (const l of layers) {
      const m = /^(map-features-\d+):/.exec(l.id);
      if (m) composites.add(m[1]!);
    }
    return composites.size === expected;
  }, count);
}

test.describe('<map-feature>', () => {
  test('inline features register a per-layer GeoJSON source + fill/line/circle sub-layers', async ({
    page
  }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 2);

    const snap = await featureLayers(page);
    expect(snap).toHaveLength(2);
    // GCRS layer contributes 3 features (Point + LineString + Polygon).
    // PCRS layer contributes 1 feature (Polygon).
    const counts = snap.map((s) => s.featureCount).sort();
    expect(counts).toEqual([1, 3]);
    for (const s of snap) {
      expect(s.fill).toBe(true);
      expect(s.line).toBe(true);
      expect(s.circle).toBe(true);
      expect(s.visibility).toEqual({ fill: 'visible', line: 'visible', circle: 'visible' });
    }
  });

  test('unchecking the feature layer flips all three sub-layers to visibility: none', async ({
    page
  }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 2);

    await page.evaluate(() => {
      const layers = document.querySelectorAll('map-layer');
      // Skip the first layer (OSM tiles); uncheck the GCRS feature layer.
      const gcrs = layers[1] as HTMLElement & { checked: boolean };
      gcrs.checked = false;
    });

    await expect
      .poll(async () => {
        const snap = await featureLayers(page);
        return snap.map((s) => `${s.featureCount}:${s.visibility.line}`).sort();
      })
      .toEqual(['1:visible', '3:none']);
  });

  test('removing a <map-feature> shrinks the aggregated FeatureCollection', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 2);

    await page.evaluate(() => {
      const feats = document.querySelectorAll('map-layer:nth-of-type(2) > map-feature');
      // Remove the first (Point) feature.
      feats[0]?.remove();
    });

    await expect
      .poll(async () => {
        const snap = await featureLayers(page);
        return snap.map((s) => s.featureCount).sort();
      })
      .toEqual([1, 2]);
  });

  test('removing all <map-feature>s tears down the composite layer', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 2);

    await page.evaluate(() => {
      // Empty out the PCRS layer entirely.
      const pcrsLayer = document.querySelectorAll('map-layer')[2] as HTMLElement;
      pcrsLayer.querySelectorAll('map-feature').forEach((f) => f.remove());
    });

    await waitForFeatureLayerCount(page, 1);
  });

  test('<map-feature>.extent exposes the multi-CRS envelope for its geometry', async ({
    page
  }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 2);

    const envelope = await page.evaluate(() => {
      const point = document.querySelector(
        'map-layer:nth-of-type(2) > map-feature:nth-of-type(1)'
      ) as HTMLElement & {
        extent: {
          topLeft: { pcrs: { horizontal: number; vertical: number }; gcrs: { horizontal: number; vertical: number } };
          bottomRight: { pcrs: { horizontal: number; vertical: number }; gcrs: { horizontal: number; vertical: number } };
          zoom: { minZoom: number; maxZoom: number };
          projection: string;
        } | null;
      };
      return point.extent;
    });

    expect(envelope).not.toBeNull();
    expect(envelope!.projection).toBe('OSMTILE');
    // Point feature: topLeft === bottomRight in GCRS (both are the single vertex).
    expect(envelope!.topLeft.gcrs.horizontal).toBeCloseTo(-75.7, 4);
    expect(envelope!.topLeft.gcrs.vertical).toBeCloseTo(45.4, 4);
    expect(envelope!.bottomRight.gcrs.horizontal).toBeCloseTo(-75.7, 4);
    expect(envelope!.bottomRight.gcrs.vertical).toBeCloseTo(45.4, 4);
    // Default zoom cascade: no explicit min/max on feature or layer meta,
    // so projection defaults apply (0..24 for OSMTILE).
    expect(envelope!.zoom.minZoom).toBe(0);
    expect(envelope!.zoom.maxZoom).toBe(24);
  });

  test('<map-layer>.extent unions in child feature bounds', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 2);

    const layerExtent = await page.evaluate(() => {
      const layer = document.querySelectorAll('map-layer')[1] as HTMLElement & {
        extent: {
          topLeft: { gcrs: { horizontal: number; vertical: number } };
          bottomRight: { gcrs: { horizontal: number; vertical: number } };
        } | null;
      };
      return layer.extent;
    });

    expect(layerExtent).not.toBeNull();
    // GCRS layer covers Toronto (-79.4, 43.7) through Montreal (-73.6, 45.5).
    expect(layerExtent!.topLeft.gcrs.horizontal).toBeCloseTo(-79.4, 4);
    expect(layerExtent!.topLeft.gcrs.vertical).toBeCloseTo(45.5, 4);
    expect(layerExtent!.bottomRight.gcrs.horizontal).toBeCloseTo(-73.6, 4);
    expect(layerExtent!.bottomRight.gcrs.vertical).toBeCloseTo(43.7, 4);
  });

  test('mutating <map-coordinates> text re-uploads the FeatureCollection', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 2);

    const before = await page.evaluate(() => {
      const src = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getSource(id: string): { serialize(): { data?: { features?: unknown[] } } };
            };
          };
        }
      ).renderer.map.getSource('map-features-1');
      return src.serialize().data?.features?.length ?? 0;
    });
    expect(before).toBe(3);

    // Append a new pair to the LineString's coordinates. The
    // per-feature MutationObserver on <map-feature> notices the
    // characterData change and requests a rebuild; the layer
    // coalesces onto a microtask.
    await page.evaluate(() => {
      const line = document.querySelector(
        'map-layer:nth-of-type(2) > map-feature:nth-of-type(2) map-coordinates'
      ) as Element;
      line.textContent = '-75.7 45.4 -73.6 45.5 -71.2 46.8';
    });

    // The source data should still have 3 features (the mutation
    // changed vertices, not count), but a MutationObserver-driven
    // rebuild should still have happened. Verify by reading the
    // LineString's coordinate length.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const src = (
            document.querySelector('mapml-viewer') as unknown as {
              renderer: {
                map: {
                  getSource(id: string): {
                    serialize(): {
                      data?: {
                        features: Array<{ geometry: { type: string; coordinates: unknown } }>;
                      };
                    };
                  };
                };
              };
            }
          ).renderer.map.getSource('map-features-1');
          const feats = src.serialize().data?.features ?? [];
          const line = feats.find((f) => f.geometry.type === 'LineString');
          return (line?.geometry.coordinates as unknown[] | undefined)?.length ?? 0;
        })
      )
      .toBe(3);
  });
});
