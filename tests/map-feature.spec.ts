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
    await waitForFeatureLayerCount(page, 3);

    const snap = await featureLayers(page);
    expect(snap).toHaveLength(3);
    // GCRS layer contributes 3 features (Point + LineString + Polygon).
    // PCRS layer contributes 1 feature (Polygon).
    // Zoom-gated layer contributes 2 features (two Points).
    const counts = snap.map((s) => s.featureCount).sort();
    expect(counts).toEqual([1, 2, 3]);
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
    await waitForFeatureLayerCount(page, 3);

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
      .toEqual(['1:visible', '2:visible', '3:none']);
  });

  test('removing a <map-feature> shrinks the aggregated FeatureCollection', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);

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
      .toEqual([1, 2, 2]);
  });

  test('removing all <map-feature>s tears down the composite layer', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);

    await page.evaluate(() => {
      // Empty out the PCRS layer entirely.
      const pcrsLayer = document.querySelectorAll('map-layer')[2] as HTMLElement;
      pcrsLayer.querySelectorAll('map-feature').forEach((f) => f.remove());
    });

    await waitForFeatureLayerCount(page, 2);
  });

  test('<map-feature>.extent exposes the multi-CRS envelope for its geometry', async ({
    page
  }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);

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
    await waitForFeatureLayerCount(page, 3);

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
    await waitForFeatureLayerCount(page, 3);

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

  test('per-feature min/max gate rendering via a data-driven zoom filter', async ({ page }) => {
    await page.goto(FIXTURE);
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Find the zoom-gated layer's composite id by inspecting each
    // registered source's feature `properties.min` — the fixture is
    // the only layer that authors non-default `min` values.
    const compositeId = await page.evaluate(() => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getStyle(): { layers: Array<{ id: string; source?: string }> };
              getSource(
                id: string
              ): { serialize(): { data?: { features?: Array<{ properties: { min?: number } }> } } };
            };
          };
        }
      ).renderer.map;
      const composites = new Set<string>();
      for (const l of map.getStyle().layers) {
        const m = /^(map-features-\d+):/.exec(l.id);
        if (m) composites.add(m[1]!);
      }
      for (const id of composites) {
        const src = map.getSource(id);
        const feats = src.serialize().data?.features ?? [];
        if (feats.some((f) => f.properties.min === 5)) return id;
      }
      return '';
    });
    expect(compositeId).not.toBe('');

    // The filter on each sub-layer must reference `min` / `max` +
    // `zoom` so MapLibre re-evaluates it as the user zooms in / out.
    // Assert the shape rather than the effective visibility (which
    // depends on canvas paint) — the filter's presence and its
    // three top-level clauses (geometry-type, min gate, max gate)
    // are the observable contract.
    const filters = await page.evaluate((id: string) => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getFilter(id: string): unknown } };
        }
      ).renderer.map;
      return {
        fill: map.getFilter(`${id}:fill`),
        line: map.getFilter(`${id}:line`),
        circle: map.getFilter(`${id}:circle`)
      };
    }, compositeId);

    for (const key of ['fill', 'line', 'circle'] as const) {
      const f = filters[key] as unknown[];
      expect(Array.isArray(f)).toBe(true);
      expect(f[0]).toBe('all');
      // Two zoom gates riding alongside the geometry-type filter.
      expect(f).toContainEqual(['>=', ['zoom'], ['get', 'min']]);
      expect(f).toContainEqual(['<=', ['zoom'], ['get', 'max']]);
    }

    // Verify the two zoom-gated features carry their attribute min/max
    // through to the source `properties`, so the filter has something
    // to compare against.
    const props = await page.evaluate((id: string) => {
      const src = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getSource(id: string): {
                serialize(): {
                  data?: {
                    features: Array<{ properties: { min: number; max: number } }>;
                  };
                };
              };
            };
          };
        }
      ).renderer.map.getSource(id);
      return (src.serialize().data?.features ?? []).map((f) => ({
        min: f.properties.min,
        max: f.properties.max
      }));
    }, compositeId);

    // Order in the source mirrors DOM order.
    expect(props).toEqual([
      { min: 0, max: 3 },
      { min: 5, max: 7 }
    ]);

    // Drive the map to zoom 6: the second feature's window includes 6,
    // the first's does not. The filter is deterministic given
    // `properties.min` / `.max`, so we can evaluate it directly.
    const rendered = await page.evaluate((id: string) => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              jumpTo(opts: { zoom: number }): void;
              getZoom(): number;
              querySourceFeatures(id: string): Array<{
                properties: { min: number; max: number };
              }>;
            };
          };
        }
      ).renderer.map;
      map.jumpTo({ zoom: 6 });
      const feats = map.querySourceFeatures(id);
      // Manual evaluation of the same filter MapLibre applies: keep
      // features whose [min, max] contains 6. `querySourceFeatures`
      // may return the same GeoJSON feature multiple times when it
      // spans tile boundaries, so deduplicate on the (min, max) pair
      // — the only observable property we care about here.
      const z = map.getZoom();
      const seen = new Set<string>();
      const kept: Array<{ min: number; max: number }> = [];
      for (const f of feats) {
        if (f.properties.min <= z && z <= f.properties.max) {
          const key = `${f.properties.min}:${f.properties.max}`;
          if (!seen.has(key)) {
            seen.add(key);
            kept.push({ min: f.properties.min, max: f.properties.max });
          }
        }
      }
      return kept;
    }, compositeId);

    expect(rendered).toEqual([{ min: 5, max: 7 }]);
  });

  test('hovering a <map-feature> shows its <map-featurecaption> as a tooltip', async ({
    page
  }) => {
    await page.goto(FIXTURE);
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Compute the canvas-local pixel position of the Ottawa Point
    // (-75.7, 45.4) via MapLibre's projection. Playwright's page.mouse
    // works in viewport coords, so add the canvas's viewport offset.
    const target = await page.evaluate(() => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { project(lonlat: [number, number]): { x: number; y: number } } };
        }
      ).renderer.map;
      return map.project([-75.7, 45.4]);
    });
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    const viewer = page.locator('mapml-viewer');
    const popup = viewer.locator('.maplibregl-popup');
    // No tooltip before hover.
    await expect(popup).toHaveCount(0);

    // Move away from any feature first so `mouseenter` fires cleanly
    // when we land on the point.
    await page.mouse.move(box!.x + 5, box!.y + 5);
    await page.mouse.move(box!.x + target.x, box!.y + target.y);

    await expect(popup).toBeVisible();
    await expect(popup).toContainText('Ottawa');
    // Text-only tooltip — the caption is inserted via `setText`, so no
    // author HTML sneaks through even if the MapML source contained
    // markup inside `<map-featurecaption>`.
    await expect(popup.locator('.maplibregl-popup-close-button')).toHaveCount(0);

    // Move well outside the map to trigger mouseleave.
    await page.mouse.move(0, 0);
    await expect(popup).toHaveCount(0);
  });

  test('hovering a feature without a <map-featurecaption> shows no tooltip', async ({
    page
  }) => {
    await page.goto(FIXTURE);
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Strip captions off every feature in every feature layer, then
    // hover the Ottawa Point. `properties.caption` should be absent
    // everywhere, so the tooltip stays closed even though multiple
    // layers stack over the cursor position.
    await page.evaluate(() => {
      document
        .querySelectorAll('map-feature > map-featurecaption')
        .forEach((el) => el.remove());
    });

    // Wait for the microtask-coalesced rebuild across all sources.
    await page.waitForFunction(() => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getStyle(): { layers: Array<{ id: string }> };
              getSource(id: string): {
                serialize(): {
                  data?: { features?: Array<{ properties?: { caption?: string } }> };
                };
              };
            };
          };
        }
      ).renderer.map;
      const composites = new Set<string>();
      for (const l of map.getStyle().layers) {
        const m = /^(map-features-\d+):/.exec(l.id);
        if (m) composites.add(m[1]!);
      }
      for (const id of composites) {
        const feats = map.getSource(id)?.serialize().data?.features ?? [];
        if (feats.some((f) => f.properties?.caption !== undefined)) return false;
      }
      return true;
    });

    const target = await page.evaluate(() => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { project(lonlat: [number, number]): { x: number; y: number } } };
        }
      ).renderer.map;
      return map.project([-75.7, 45.4]);
    });
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    const popup = page.locator('mapml-viewer .maplibregl-popup');
    await page.mouse.move(box!.x + 5, box!.y + 5);
    await page.mouse.move(box!.x + target.x, box!.y + target.y);

    // Give MapLibre a full frame to synthesise the mouseenter — the
    // handler is a no-op when caption is missing, so nothing to await
    // affirmatively. Absence-of-popup is the assertion.
    await page.waitForTimeout(200);
    await expect(popup).toHaveCount(0);
  });
});
