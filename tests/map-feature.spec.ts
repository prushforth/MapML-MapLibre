import { expect, test, type Page } from './hermetic-test';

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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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

  test('markup-only descendants (coordinates, properties, caption, geometry) are not rendered post-upgrade', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // MapmlViewer creates a shadow root without a `<slot>`, so light-DOM
    // children are structurally absent from the render tree. `getComputedStyle`
    // still returns `inline` (the "would-be" value if they were rendered),
    // so bounding-rect zero-size is the observable signal that raw markup
    // text — coordinate numbers, captions, property HTML — never leaks
    // into the viewport post-upgrade.
    //
    // Pre-upgrade FOUC (before the custom element is defined) is
    // handled by the author-provided `<style>` block in
    // `demo/map-feature.html`. The `mapml-viewer:not(:defined) > *`
    // recipe has to live in the page `<head>` — JS-injected CSS
    // runs after the browser's first paint, so it can't beat FOUC.
    const shouldNotRender = [
      'map-layer',
      'map-extent',
      'map-feature',
      'map-geometry',
      'map-coordinates',
      'map-featurecaption',
      'map-properties',
      'map-point',
      'map-linestring',
      'map-polygon',
      'map-input',
      'map-link',
      'map-meta'
    ];
    const sizes = await page.evaluate((tags) => {
      const out: Record<string, Array<{ w: number; h: number }>> = {};
      for (const tag of tags) {
        const els = Array.from(document.querySelectorAll(`mapml-viewer ${tag}`));
        out[tag] = els.map((el) => {
          const r = el.getBoundingClientRect();
          return { w: r.width, h: r.height };
        });
      }
      return out;
    }, shouldNotRender);
    for (const [tag, arr] of Object.entries(sizes)) {
      for (const s of arr) {
        expect(s.w, `${tag} width`).toBe(0);
        expect(s.h, `${tag} height`).toBe(0);
      }
    }

    // The demo also ships the recommended pre-upgrade CSS in its own
    // `<head>` — the canonical `mapml-viewer:not(:defined) > *`
    // recipe.
    const inlineFoucCss = await page.evaluate(() => {
      const styles = Array.from(document.querySelectorAll('style'));
      for (const s of styles) {
        const txt = s.textContent ?? '';
        if (
          txt.includes('mapml-viewer:not(:defined) > *') &&
          txt.includes('display: none')
        ) {
          return txt;
        }
      }
      return null;
    });
    expect(
      inlineFoucCss,
      'demo/map-feature.html should ship the pre-upgrade FOUC recipe in <head>'
    ).not.toBeNull();
  });

  test('unchecking the feature layer flips all three sub-layers to visibility: none', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);

    const envelope = await page.evaluate(() => {
      const point = document.querySelector(
        'map-layer:nth-of-type(2) > map-feature:nth-of-type(1)'
      ) as HTMLElement & {
        zoom: number;
        extent: {
          topLeft: { pcrs: { horizontal: number; vertical: number }; gcrs: { horizontal: number; vertical: number } };
          bottomRight: { pcrs: { horizontal: number; vertical: number }; gcrs: { horizontal: number; vertical: number } };
          zoom: { minZoom: number; maxZoom: number };
          projection: string;
        } | null;
      };
      return { extent: point.extent, renderZoom: point.zoom };
    });

    expect(envelope.extent).not.toBeNull();
    const e = envelope.extent!;
    expect(e.projection).toBe('OSMTILE');
    // A lone <map-point> has no area, so MapML.js gives its extent a
    // tile-sized box centred on the point at the feature's render zoom
    // (map-feature.js `_memoizeExtent`).
    const tile = (2 * 20037508.342789244) / Math.pow(2, envelope.renderZoom);
    expect(e.bottomRight.pcrs.horizontal - e.topLeft.pcrs.horizontal).toBeCloseTo(tile, 3);
    expect(e.topLeft.pcrs.vertical - e.bottomRight.pcrs.vertical).toBeCloseTo(tile, 3);
    // Centred on the declared vertex: longitude is linear in PCRS x, and
    // PCRS y is the Web Mercator northing of 45.4°.
    expect((e.topLeft.gcrs.horizontal + e.bottomRight.gcrs.horizontal) / 2).toBeCloseTo(-75.7, 4);
    const northing = Math.log(Math.tan(((90 + 45.4) * Math.PI) / 360)) * 6378137;
    expect((e.topLeft.pcrs.vertical + e.bottomRight.pcrs.vertical) / 2).toBeCloseTo(northing, 3);
    // Default zoom cascade: no explicit min/max on feature or layer meta,
    // so projection defaults apply (0..24 for OSMTILE).
    expect(e.zoom.minZoom).toBe(0);
    expect(e.zoom.maxZoom).toBe(24);
  });

  test('<map-layer>.extent unions in child feature bounds', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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
    // GCRS layer covers Toronto (-79.4, 43.7) through Montreal (-73.6, 45.5),
    // plus the tile-sized extent of its lone <map-point>, so the union is at
    // least the vertices' envelope.
    expect(layerExtent!.topLeft.gcrs.horizontal).toBeLessThanOrEqual(-79.4);
    expect(layerExtent!.topLeft.gcrs.vertical).toBeGreaterThanOrEqual(45.5);
    expect(layerExtent!.bottomRight.gcrs.horizontal).toBeGreaterThanOrEqual(-73.6);
    expect(layerExtent!.bottomRight.gcrs.vertical).toBeLessThanOrEqual(43.7);
  });

  test('mutating <map-coordinates> text re-uploads the FeatureCollection', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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
      // Two zoom gates riding alongside the geometry-type filter: the
      // MapML `min` / `max` against the whole MapML level the renderer
      // keeps in global state.
      expect(f).toContainEqual(['>=', ['global-state', 'mapmlZoom'], ['get', 'min']]);
      expect(f).toContainEqual(['<=', ['global-state', 'mapmlZoom'], ['get', 'max']]);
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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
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

  test('clicking a feature with <map-properties> opens a content popup with the caption + properties + zoom-to link', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Project the Ottawa Point (-75.7, 45.4) to canvas pixel coords.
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
    await expect(popup).toHaveCount(0);

    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    // Content popup is a separate DOM instance from the hover-caption
    // popup — assert on its class to disambiguate.
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();
    // Heading = caption.
    await expect(contentPopup.locator('h3')).toHaveText('Ottawa');
    // `<map-properties>` content is inserted verbatim into a
    // `.mapml-popup-properties` wrapper so authors can style it.
    await expect(contentPopup.locator('.mapml-popup-properties p')).toContainText(
      'Capital of Canada.'
    );
    // Table structure survives the HTML round-trip.
    await expect(
      contentPopup.locator('.mapml-popup-properties td').first()
    ).toHaveText('1,017,449');
    // Zoom-to-here link uses the localized `popupZoom` string and a
    // hash-style href that reflects the feature's centroid + zoom.
    const zoomLink = contentPopup.locator('a.mapml-zoom-link');
    await expect(zoomLink).toHaveText('Zoom to here');
    const href = await zoomLink.getAttribute('href');
    expect(href).toMatch(/^#\d+(\.\d+)?,-75\.7\d*,45\.4\d*$/);
    // Container carries role=dialog for AT (matches MapML.js's
    // `_attachSkipButtons` behaviour on the popup outer container).
    await expect(contentPopup).toHaveAttribute('role', 'dialog');
    // Popup close button is present (MapLibre's built-in).
    await expect(
      contentPopup.locator('.maplibregl-popup-close-button')
    ).toHaveCount(1);

    // Shipped popup cosmetics (moved from the demo into the viewer's
    // shadow-root stylesheet in `src/renderer/featurePopup.css.ts`):
    // heading font-size, properties table borders, zoom-link spacing.
    // Without the shipped rules the h3 renders at its UA default
    // ~1.17em and the table cells have no borders — regressions here
    // would land the demo file's inline copies back into every
    // author's `<head>`.
    const headingFontSize = await contentPopup
      .locator('h3')
      .evaluate((el) => getComputedStyle(el).fontSize);
    // 1rem == 16px in default browser settings.
    expect(headingFontSize).toBe('16px');
    const tdBorderTop = await contentPopup
      .locator('.mapml-popup-properties td')
      .first()
      .evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(tdBorderTop).not.toBe('0px');
    const zoomLinkDisplay = await contentPopup
      .locator('a.mapml-zoom-link')
      .evaluate((el) => getComputedStyle(el).display);
    // The link's declared style is `display: inline-block`, but the
    // popup content wrapper is now `display: flex` (so the properties
    // body can scroll independently of the zoom-link + nav bar).
    // Per the CSS Flexbox spec, flex items are "blockified" \u2014 an
    // `inline-block` flex child computes to `block`. Both values are
    // valid; either indicates the link renders on its own row above
    // the divider (never inline with adjacent text).
    expect(['inline-block', 'block']).toContain(zoomLinkDisplay);
  });

  test('unchecking the feature layer closes its open content popup', async ({
    page
  }) => {
    // Regression: a `<map-feature>` click popup must retract when its
    // `<map-layer>` is unchecked, not linger over a layer that is no
    // longer rendered (matches MapML.js, where the popup is bound to
    // the feature's layer).
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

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

    await page.mouse.click(box!.x + target.x, box!.y + target.y);
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();

    // Uncheck the layer that owns the clicked feature (2nd map-layer).
    await page.evaluate(() => {
      document
        .querySelectorAll('mapml-viewer > map-layer')[1]
        ?.removeAttribute('checked');
    });

    await expect(contentPopup).toHaveCount(0);
  });

  test('removing the feature layer closes its open content popup', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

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

    await page.mouse.click(box!.x + target.x, box!.y + target.y);
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();

    // Remove the layer that owns the clicked feature (2nd map-layer).
    await page.evaluate(() => {
      document.querySelectorAll('mapml-viewer > map-layer')[1]?.remove();
    });

    await expect(contentPopup).toHaveCount(0);
  });

  test('hover-caption tooltip is suppressed while the content popup is open', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Project the Ottawa Point to canvas coords.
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
    const captionPopup = viewer.locator('.maplibregl-popup.mapml-feature-caption-popup');
    const contentPopup = viewer.locator('.maplibregl-popup.mapml-feature-content-popup');

    // Hover first — caption tooltip shows.
    await page.mouse.move(box!.x + 5, box!.y + 5);
    await page.mouse.move(box!.x + target.x, box!.y + target.y);
    await expect(captionPopup).toBeVisible();

    // Click to open the content popup. The hover-caption popup must
    // retract so it doesn't overlap the click-popup's h3 / properties.
    await page.mouse.click(box!.x + target.x, box!.y + target.y);
    await expect(contentPopup).toBeVisible();
    await expect(captionPopup).toHaveCount(0);

    // Nudge the mouse over the same feature — a stale `mousemove`
    // must not re-open the hover popup while the content popup is up.
    await page.mouse.move(box!.x + target.x + 1, box!.y + target.y + 1);
    await page.mouse.move(box!.x + target.x, box!.y + target.y);
    await page.waitForTimeout(200);
    await expect(captionPopup).toHaveCount(0);
    await expect(contentPopup).toBeVisible();
  });

  test('clicking a feature without <map-properties> does not open a content popup', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

    // The GCRS polygon (Toronto → Ottawa → Montreal) is authored
    // without `<map-properties>`. Aim for a point inside the GCRS
    // polygon but south of the PCRS polygon's ~44.15°N south edge so
    // we don't accidentally hit the PCRS polygon (which does carry
    // properties). (-78.4, 44.0) lands inside the GCRS quadrilateral
    // between the Toronto→Ottawa and (-76.5,44.4)→Toronto edges.
    const target = await page.evaluate(() => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { project(lonlat: [number, number]): { x: number; y: number } } };
        }
      ).renderer.map;
      return map.project([-78.4, 44.0]);
    });
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await page.waitForTimeout(200);
    await expect(contentPopup).toHaveCount(0);
  });

  test('clicking the "Zoom to here" link pans + zooms the map and dismisses the popup', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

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

    const initialZoom = await page.evaluate(() => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getZoom(): number } };
        }
      ).renderer.map;
      return map.getZoom();
    });
    expect(initialZoom).toBeLessThan(5);

    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();

    await contentPopup.locator('a.mapml-zoom-link').click();

    // Popup dismisses.
    await expect(contentPopup).toHaveCount(0);
    // Map jumps to the feature's declared zoom (default = viewer's
    // current zoom at feature-collection build time). At initial
    // zoom 4 the "Zoom to here" href round-trips zoom=4 so post-click
    // getZoom() is unchanged. Verify the center jumped instead.
    const after = await page.evaluate(() => {
      const map = (
        document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getZoom(): number;
              getCenter(): { lng: number; lat: number };
            };
          };
        }
      ).renderer.map;
      return { zoom: map.getZoom(), center: map.getCenter() };
    });
    expect(after.center.lng).toBeCloseTo(-75.7, 3);
    expect(after.center.lat).toBeCloseTo(45.4, 3);
  });

  test('feature with no <map-featurecaption> falls back to the localized `dfFeatureCaption` heading', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Strip the Ottawa Point's caption; its `<map-properties>` stays.
    await page.evaluate(() => {
      const feature = document.querySelector(
        'map-layer:nth-of-type(2) > map-feature:nth-of-type(1) > map-featurecaption'
      );
      feature?.remove();
    });
    // Wait for the coalesced source rebuild.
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
        // Look for the point at (-75.7, 45.4) that no longer has caption.
        for (const f of feats) {
          if (f.properties?.caption === undefined) {
            return true;
          }
        }
      }
      return false;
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

    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();
    // Default English `dfFeatureCaption` = "Feature".
    await expect(contentPopup.locator('h3')).toHaveText('Feature');
  });

  test('popup renders a nav bar with |< < 1/1 > >| for a static feature (MapML.js parity)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Click the Ottawa Point (has <map-properties>).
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
    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();

    const nav = contentPopup.locator('nav.mapml-focus-buttons');
    await expect(nav).toBeVisible();

    const buttons = nav.locator('button.mapml-popup-button');
    // 4 buttons: |<  <  >  >|  (counter is a <p>, not a <button>).
    await expect(buttons).toHaveCount(4);

    // Titles + aria-labels use the localized `kbd*` strings.
    await expect(buttons.nth(0)).toHaveAttribute('title', 'Focus map');
    await expect(buttons.nth(0)).toHaveAttribute('aria-label', 'Focus map');
    await expect(buttons.nth(1)).toHaveAttribute('title', 'Previous feature');
    await expect(buttons.nth(2)).toHaveAttribute('title', 'Next feature');
    await expect(buttons.nth(3)).toHaveAttribute('title', 'Focus controls');

    // MapML.js parity: static-feature clicks always yield `1/1`.
    // Cycling across features is reserved for the future
    // `<map-link rel="identify">` server-response path (where a
    // single click may return multiple features from the server).
    const counter = nav.locator('p.mapml-feature-count');
    await expect(counter).toHaveText('1/1');
    // MapML.js parity: prev / next are *not* disabled \u2014 they're
    // always enabled; the navigate handler clamps out-of-range
    // deltas as a no-op. Keeping them focusable means keyboard
    // users can press Next/Prev with focus retained on the same
    // button across successive presses.
    await expect(buttons.nth(1)).toBeEnabled();
    await expect(buttons.nth(2)).toBeEnabled();
    // |< / >| stay enabled \u2014 they're always meaningful.
    await expect(buttons.nth(0)).toBeEnabled();
    await expect(buttons.nth(3)).toBeEnabled();

    // Layout: nav is a flex row so buttons + counter sit on a single
    // line. Without the shipped `featurePopup.css`, the counter's
    // `<p>` would force a line break above and below it, splitting
    // the bar into three rows.
    await expect(nav).toHaveCSS('display', 'flex');
    // Divider above the nav is visible (has a top border) rather
    // than collapsing to a bare `<hr>`.
    const divider = contentPopup.locator('hr.mapml-popup-divider');
    await expect(divider).toBeVisible();
    const dividerBorder = await divider.evaluate(
      (el) => getComputedStyle(el).borderTopWidth
    );
    // Any positive top border width — the exact px count is a
    // policy detail we don't want to pin here.
    expect(dividerBorder).not.toBe('0px');
  });

  test('|< button closes the popup and focuses the map canvas', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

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
    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();

    // First button in the nav bar is |< (Focus map).
    await contentPopup
      .locator('nav.mapml-focus-buttons button.mapml-popup-button')
      .first()
      .click();

    await expect(contentPopup).toHaveCount(0);
    // MapLibre's canvas element carries `tabindex="0"` for interactive
    // maps and is what receives keyboard focus after popup dismiss.
    const focusedTag = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const activeInShadow = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return activeInShadow?.className ?? '';
    });
    expect(focusedTag).toMatch(/maplibregl-canvas/);
  });

  test('>| button closes the popup and focuses the first control button', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);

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
    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();

    // Last button in the nav bar is >| (Focus controls).
    await contentPopup
      .locator('nav.mapml-focus-buttons button.mapml-popup-button')
      .last()
      .click();

    await expect(contentPopup).toHaveCount(0);
    // The zoom-in button is the first control button MapLibre installs
    // (top-right, inside `.maplibregl-ctrl-top-right .maplibregl-ctrl-zoom`).
    const focusedControlClass = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const activeInShadow = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return activeInShadow?.className ?? '';
    });
    expect(focusedControlClass).toMatch(/maplibregl-ctrl/);
  });
});

/**
 * Keyboard-focus / a11y tests.
 *
 * Exercise the FeatureFocusIndex pipeline that MapML-MapLibre stands
 * up in place of Leaflet's per-geometry SVG focus targets: an
 * invisible-but-focusable `<button>` proxy per `<map-feature>`,
 * living between the map canvas and the control container inside the
 * viewer's shadow root so Tab flows canvas → nearest feature →
 * controls.
 *
 * Fixture reuses [demo/map-feature.html](../demo/map-feature.html)
 * (three inline features under one `<map-layer>` + one PCRS polygon
 * under another) so the specs never invent geometry outside what the
 * element-level tests already exercise.
 */
test.describe('<map-feature> keyboard focus', () => {
  test('one focus proxy is emitted per <map-feature>, only the nearest carries tabindex="0"', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);

    // Wait for the focus-index microtask to publish proxies after the
    // aggregated GeoJSON source lands. `queueMicrotask` batches with
    // the source-upload, so a single frame flush is enough.
    const proxies = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const viewer = document.querySelector('mapml-viewer');
      const layer = viewer?.shadowRoot?.querySelector('.mapml-feature-focus-layer');
      const btns = Array.from(
        layer?.querySelectorAll<HTMLButtonElement>(
          '.mapml-feature-focus-proxy'
        ) ?? []
      );
      return btns.map((b) => ({
        source: b.dataset.source ?? '',
        featureId: b.dataset.feature ?? '',
        tabIndex: b.tabIndex,
        ariaLabel: b.getAttribute('aria-label') ?? ''
      }));
    });

    // 4 inline features across 2 layers: Ottawa Point, LineString,
    // Polygon (no popup), PCRS polygon. All within the initial view
    // at zoom 4 centred on Ottawa, so all four contribute proxies.
    expect(proxies.length).toBe(4);
    // Exactly one carries tabindex="0" (the nearest inbound proxy).
    const tabStops = proxies.filter((p) => p.tabIndex === 0);
    expect(tabStops.length).toBe(1);
    // The nearest to the map centre is the Ottawa Point (feature
    // caption "Ottawa"); confirms distance-sort ordering.
    expect(tabStops[0]!.ariaLabel).toBe('Ottawa');
    // The rest use tabindex="-1" — arrow keys reach them, plain Tab
    // does not.
    for (const p of proxies) {
      if (p !== tabStops[0]) expect(p.tabIndex).toBe(-1);
    }
  });

  test('the tabindex="0" focus proxy is the first tab stop after the map canvas', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    // Let the focus-index microtask publish its proxies.
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    // Focus the canvas explicitly (Playwright's tab starts from
    // `<body>`; jumping to the canvas keeps the assertion scoped
    // to the "canvas → next-tab-stop" transition MapML.js cares about).
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const canvas = viewer?.shadowRoot?.querySelector<HTMLElement>(
        '.maplibregl-canvas'
      );
      canvas?.focus();
    });

    await page.keyboard.press('Tab');

    const focusedClass = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.className ?? '';
    });
    // Focus lands on a focus proxy, not on a MapLibre control.
    expect(focusedClass).toMatch(/mapml-feature-focus-proxy/);
  });

  test('ArrowDown / ArrowRight moves focus to the next feature; ArrowUp / ArrowLeft to the previous', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    // Prime focus on the nearest proxy (Ottawa Point). We call
    // `.focus()` directly rather than tabbing so the assertions are
    // decoupled from the browser's Tab-order machinery.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = viewer?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });

    // Track the sequence of accessible names as we arrow through.
    const trace = async (): Promise<string> =>
      page.evaluate(() => {
        const viewer = document.querySelector('mapml-viewer');
        const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
        return active?.getAttribute('aria-label') ?? '';
      });

    expect(await trace()).toBe('Ottawa');
    await page.keyboard.press('ArrowDown');
    const second = await trace();
    expect(second).not.toBe('Ottawa');
    // ArrowUp returns.
    await page.keyboard.press('ArrowUp');
    expect(await trace()).toBe('Ottawa');
    // ArrowRight is a synonym for ArrowDown (matches MapML.js's
    // keyCode 39 / 40 handling in `_handleFocus`).
    await page.keyboard.press('ArrowRight');
    expect(await trace()).toBe(second);
    // ArrowLeft is a synonym for ArrowUp.
    await page.keyboard.press('ArrowLeft');
    expect(await trace()).toBe('Ottawa');
  });

  test('arrow-key navigation wraps at both ends of the focus list', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    const count = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      return viewer?.shadowRoot?.querySelectorAll('.mapml-feature-focus-proxy')
        .length ?? 0;
    });
    expect(count).toBeGreaterThan(1);

    // Focus the first tab stop then ArrowUp wraps to the last proxy.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = viewer?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });
    await page.keyboard.press('ArrowUp');
    // The active element should now be the LAST proxy in the sorted
    // list (i.e. the farthest inbound feature from the map centre).
    const lastLabel = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = Array.from(
        viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
          '.mapml-feature-focus-proxy'
        ) ?? []
      );
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return {
        activeLabel: active?.getAttribute('aria-label') ?? '',
        lastLabel: proxies[proxies.length - 1]?.getAttribute('aria-label') ?? ''
      };
    });
    expect(lastLabel.activeLabel).toBe(lastLabel.lastLabel);
  });

  test('Enter on a proxy opens the content popup for its feature', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    // Focus the Ottawa Point (which has `<map-properties>`).
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = Array.from(
        viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
          '.mapml-feature-focus-proxy'
        ) ?? []
      ).find((b) => b.getAttribute('aria-label') === 'Ottawa');
      btn?.focus();
    });

    await page.keyboard.press('Enter');
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();
    await expect(contentPopup.locator('h3')).toHaveText('Ottawa');
  });

  test('Space on a proxy also opens the content popup', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = Array.from(
        viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
          '.mapml-feature-focus-proxy'
        ) ?? []
      ).find((b) => b.getAttribute('aria-label') === 'Ottawa');
      btn?.focus();
    });

    await page.keyboard.press(' ');
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();
  });

  test('Enter on a proxy for a feature with no <map-properties> is a no-op', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    // "Toronto → Ottawa → Montreal" polygon has no <map-properties>.
    const focused = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = Array.from(
        viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
          '.mapml-feature-focus-proxy'
        ) ?? []
      ).find((b) =>
        (b.getAttribute('aria-label') ?? '').startsWith('Toronto')
      );
      btn?.focus();
      return btn !== undefined;
    });
    expect(focused).toBe(true);

    await page.keyboard.press('Enter');
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    // Popup does not appear (no `<map-properties>`).
    await expect(contentPopup).toHaveCount(0);
  });

  test('Escape on a proxy returns focus to the map canvas', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = viewer?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });
    await page.keyboard.press('Escape');

    const focusedClass = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.className ?? '';
    });
    expect(focusedClass).toMatch(/maplibregl-canvas/);
  });

  test('unchecking the parent <map-layer> removes its focus proxies from the tab order', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    // Uncheck the GCRS features layer (label = "Features (GCRS)").
    await page.evaluate(() => {
      const layer = Array.from(
        document.querySelectorAll('mapml-viewer > map-layer')
      ).find(
        (l) => l.getAttribute('label') === 'Features (GCRS)'
      ) as HTMLElement | null;
      layer?.removeAttribute('checked');
    });

    // Focus proxies for the unchecked layer should drop out.
    await page.waitForFunction(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll(
        '.mapml-feature-focus-proxy'
      );
      // Only the PCRS layer's single proxy remains.
      return (proxies?.length ?? 0) === 1;
    });
  });

  test('focusing a proxy reveals a visible focus-ring outline sized to the feature bbox', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    // Ring starts hidden.
    const initialDisplay = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const ring = viewer?.shadowRoot?.querySelector<HTMLElement>(
        '.mapml-feature-focus-ring'
      );
      return ring?.style.display ?? '';
    });
    expect(initialDisplay).toBe('none');

    // The Ottawa → Montreal line spans 2.1° of longitude: ~23 px at
    // zoom 4, under the ring's 24 px floor, so frame it at zoom 5 first.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const v = document.querySelector('mapml-viewer') as unknown as {
            renderer: { map: { once(e: string, cb: () => void): void } };
            zoomTo(lat: number, lon: number, zoom: number): void;
          };
          v.renderer.map.once('idle', () => resolve());
          v.zoomTo(45.45, -74.65, 5);
        })
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          Array.from(
            document
              .querySelector('mapml-viewer')
              ?.shadowRoot?.querySelectorAll('.mapml-feature-focus-proxy') ?? []
          ).some((b) => (b.getAttribute('aria-label') ?? '').startsWith('Ottawa \u2192'))
        )
      )
      .toBe(true);

    // Focus a Line feature (largest inbound bbox → ring is
    // meaningfully bigger than a Point's minimum-size fallback).
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = Array.from(
        viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
          '.mapml-feature-focus-proxy'
        ) ?? []
      ).find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Ottawa \u2192'));
      btn?.focus();
    });

    const ringGeom = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const ring = viewer?.shadowRoot?.querySelector<HTMLElement>(
        '.mapml-feature-focus-ring'
      );
      if (!ring) return null;
      return {
        display: ring.style.display,
        width: parseFloat(ring.style.width),
        height: parseFloat(ring.style.height)
      };
    });
    expect(ringGeom).not.toBeNull();
    expect(ringGeom!.display).toBe('block');
    // A linestring spanning ~2° longitude at zoom 5 must project to
    // more than the 24px minimum-size floor the ring enforces.
    expect(ringGeom!.width).toBeGreaterThan(24);
  });

  test('focus ring hides when focus leaves the feature layer', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = viewer?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });
    // Escape returns focus to the canvas → ring hides.
    await page.keyboard.press('Escape');
    const display = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const ring = viewer?.shadowRoot?.querySelector<HTMLElement>(
        '.mapml-feature-focus-ring'
      );
      return ring?.style.display ?? '';
    });
    expect(display).toBe('none');
  });

  test('focusing a proxy shows the <map-featurecaption> tooltip at the feature centroid (MapML.js parity)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    const viewer = page.locator('mapml-viewer');
    const captionPopup = viewer.locator(
      '.maplibregl-popup.mapml-feature-caption-popup'
    );

    // Focus the nearest proxy (Ottawa Point, per the fixture centre).
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const btn = v?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });

    await expect(captionPopup).toBeVisible();
    await expect(captionPopup).toHaveText('Ottawa');
  });

  test('arrow-key navigation updates the caption tooltip to the newly focused feature', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    const viewer = page.locator('mapml-viewer');
    const captionPopup = viewer.locator(
      '.maplibregl-popup.mapml-feature-caption-popup'
    );

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const btn = v?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });
    await expect(captionPopup).toHaveText('Ottawa');

    // ArrowDown moves focus to the next proxy \u2014 tooltip text
    // must follow.
    await page.keyboard.press('ArrowDown');
    const secondLabel = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const active = v?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.getAttribute('aria-label') ?? '';
    });
    // The caption popup should now show whatever the newly focused
    // proxy's aria-label is (skip the assertion when the arrow-nav
    // lands on a caption-less feature; that's a separate concern
    // covered by the empty-caption test).
    if (secondLabel !== '') {
      await expect(captionPopup).toHaveText(secondLabel);
    }
  });

  test('focus tooltip retracts on Escape (container loses focus)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    const viewer = page.locator('mapml-viewer');
    const captionPopup = viewer.locator(
      '.maplibregl-popup.mapml-feature-caption-popup'
    );

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const btn = v?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });
    await expect(captionPopup).toBeVisible();

    // Escape moves focus back to the canvas; container-wide focusout
    // fires the caption callback with null → tooltip retracts.
    await page.keyboard.press('Escape');
    await expect(captionPopup).toHaveCount(0);
  });

  test('focus tooltip is suppressed while the content popup is open', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    const viewer = page.locator('mapml-viewer');
    const captionPopup = viewer.locator(
      '.maplibregl-popup.mapml-feature-caption-popup'
    );
    const contentPopup = viewer.locator(
      '.maplibregl-popup.mapml-feature-content-popup'
    );

    // Focus Ottawa \u2014 tooltip appears.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const btn = v?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });
    await expect(captionPopup).toBeVisible();

    // Enter opens the content popup \u2014 the caption tooltip must
    // retract (same suppression the hover path already implements).
    await page.keyboard.press('Enter');
    await expect(contentPopup).toBeVisible();
    await expect(captionPopup).toHaveCount(0);
  });
});

/**
 * Popup keyboard interaction (Tab/Shift+Tab boundary handling, Escape
 * close, focus-return semantics). Mirrors MapML.js's `_attachSkipButtons`
 * `focusFeature` handler.
 */
test.describe('<map-feature> popup keyboard', () => {
  async function openPopupViaKeyboard(page: Page): Promise<void> {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = Array.from(
        viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
          '.mapml-feature-focus-proxy'
        ) ?? []
      ).find((b) => b.getAttribute('aria-label') === 'Ottawa');
      btn?.focus();
    });
    await page.keyboard.press('Enter');
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();
  }

  test('opening the popup by keyboard focuses the popup content wrapper', async ({
    page
  }) => {
    await openPopupViaKeyboard(page);
    const focused = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.className ?? '';
    });
    // Focus lands on the .mapml-popup-content wrapper (tabindex="-1"
    // so it's programmatically focusable; screen readers announce
    // the popup heading + role="document").
    expect(focused).toMatch(/mapml-popup-content/);
  });

  test('Escape inside the popup closes it and returns focus to the source proxy', async ({
    page
  }) => {
    await openPopupViaKeyboard(page);
    await page.keyboard.press('Escape');
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toHaveCount(0);
    const label = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.getAttribute('aria-label') ?? '';
    });
    expect(label).toBe('Ottawa');
  });

  test('Shift+Tab from the popup content wrapper closes the popup and returns focus to the source proxy', async ({
    page
  }) => {
    await openPopupViaKeyboard(page);
    await page.keyboard.press('Shift+Tab');
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toHaveCount(0);
    const label = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.getAttribute('aria-label') ?? '';
    });
    expect(label).toBe('Ottawa');
  });

  test('Tab off the popup close button closes the popup and returns focus to the source proxy', async ({
    page
  }) => {
    await openPopupViaKeyboard(page);
    // Move focus to the close button explicitly — Tab from the
    // content wrapper lands on the next focusable (the zoom link),
    // not directly on close.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      // Popups render inside the shadow root's viewer container.
      const close = viewer?.shadowRoot?.querySelector<HTMLElement>(
        '.mapml-feature-content-popup .maplibregl-popup-close-button'
      );
      close?.focus();
    });
    await page.keyboard.press('Tab');
    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toHaveCount(0);
    const label = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.getAttribute('aria-label') ?? '';
    });
    expect(label).toBe('Ottawa');
  });

  test('mouse-opened popup: Escape returns focus to the map canvas (not to a proxy)', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    const canvas = page.locator('mapml-viewer canvas.maplibregl-canvas');
    await canvas.waitFor();
    await waitForFeatureLayerCount(page, 3);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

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
    await page.mouse.click(box!.x + target.x, box!.y + target.y);

    const contentPopup = page.locator(
      'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
    );
    await expect(contentPopup).toBeVisible();

    // Popup opened focused on its content wrapper. Escape should
    // close and return to the canvas (mouse open = no source proxy).
    await page.keyboard.press('Escape');
    await expect(contentPopup).toHaveCount(0);
    const focusedClass = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
      return active?.className ?? '';
    });
    expect(focusedClass).toMatch(/maplibregl-canvas/);
  });
});

