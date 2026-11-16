/**
 * `<area is="map-area">` — image-map areas rendered as map geometry.
 *
 * Ports the scenarios MapML.js exercises through `src/map-area.js`:
 * each `<area>` child of a `<map is="web-map">` becomes a shape whose
 * pixel `coords` were unprojected against the map's initial view, is
 * styled from the element's computed SVG properties, and activates its
 * `href`.
 */
import { test, expect, type Page } from './hermetic-test';

const MAP = '[data-testid="area-map"]';

interface SourceProbe {
  found: boolean;
  type?: string | undefined;
  ringLength?: number | undefined;
  bbox?: [number, number, number, number] | undefined;
  linkHref?: string | undefined;
  caption?: string | undefined;
}

/**
 * Read back the GeoJSON an area published to MapLibre. Areas render
 * as one single-feature source each, so the probe walks every
 * `map-area-*` source and matches on the feature's caption.
 */
async function probeArea(page: Page, caption: string): Promise<SourceProbe> {
  return page.evaluate(
    ([sel, wanted]) => {
      const el = document.querySelector(sel!) as HTMLElement & {
        renderer: { map?: { getStyle: () => { sources: Record<string, unknown> } } };
      };
      const style = el.renderer.map?.getStyle();
      if (!style) return { found: false };
      for (const [id, source] of Object.entries(style.sources)) {
        if (!id.startsWith('map-area-')) continue;
        const data = (source as { data?: GeoJSON.FeatureCollection }).data;
        const feature = data?.features?.[0];
        if (!feature) continue;
        const props = (feature.properties ?? {}) as Record<string, unknown>;
        if (props.caption !== wanted) continue;
        const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0]!;
        let west = Infinity;
        let south = Infinity;
        let east = -Infinity;
        let north = -Infinity;
        for (const [lng, lat] of ring as [number, number][]) {
          west = Math.min(west, lng);
          east = Math.max(east, lng);
          south = Math.min(south, lat);
          north = Math.max(north, lat);
        }
        return {
          found: true,
          type: feature.geometry.type,
          ringLength: ring.length,
          bbox: [west, south, east, north] as [number, number, number, number],
          linkHref: props.linkHref as string | undefined,
          caption: props.caption as string
        };
      }
      return { found: false };
    },
    [MAP, caption] as const
  );
}

test.describe('<area is="map-area">', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('https://tile.openstreetmap.org/**', (route) =>
      route.fulfill({ status: 204, body: '' })
    );
    await page.goto('/demo/map-area.html', { waitUntil: 'networkidle' });
    await expect.poll(async () => (await probeArea(page, 'Rectangular area')).found).toBe(true);
  });

  test('renders one polygon per area', async ({ page }) => {
    const rect = await probeArea(page, 'Rectangular area');
    const circle = await probeArea(page, 'Circular area');
    const poly = await probeArea(page, 'Polygonal area');

    expect(rect.type).toBe('Polygon');
    // rect: 4 corners + the closing coordinate.
    expect(rect.ringLength).toBe(5);
    expect(circle.ringLength).toBe(65);
    // poly: 4 authored points + closing coordinate.
    expect(poly.ringLength).toBe(5);
  });

  test('unprojects pixel coords into the map view', async ({ page }) => {
    const rect = await probeArea(page, 'Rectangular area');
    const [west, south, east, north] = rect.bbox!;
    // The map is centred on Ottawa at zoom 10; the rectangle sits in the
    // upper-left quadrant, so it must be north-west of the centre.
    expect(east).toBeLessThan(-75.7);
    expect(south).toBeGreaterThan(45.4);
    expect(west).toBeLessThan(east);
    expect(south).toBeLessThan(north);
  });

  test('bakes the href into the feature so clicks and Enter activate it', async ({ page }) => {
    const rect = await probeArea(page, 'Rectangular area');
    expect(rect.linkHref).toBe('https://example.com/rect');
  });

  test('derives paint from the computed style', async ({ page }) => {
    const paint = await page.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLElement & {
        renderer: {
          map?: {
            getStyle: () => { layers: { id: string; source: string }[] };
            getPaintProperty: (layer: string, prop: string) => unknown;
          };
        };
      };
      const map = el.renderer.map!;
      const areaFill = map
        .getStyle()
        .layers.find((l) => l.source?.startsWith('map-area-') && l.id.includes('fill'));
      if (!areaFill) return null;
      return {
        color: map.getPaintProperty(areaFill.id, 'fill-color'),
        opacity: map.getPaintProperty(areaFill.id, 'fill-opacity')
      };
    }, MAP);
    expect(paint).not.toBeNull();
    expect(String(paint!.color)).toMatch(/rgb\(51, *136, *255\)|#3388ff/i);
    expect(Number(paint!.opacity)).toBeCloseTo(0.3, 2);
  });

  test('an area is reachable as a keyboard focus proxy', async ({ page }) => {
    const names = await page.evaluate((sel) => {
      const root = (document.querySelector(sel) as HTMLElement & {
        renderRoot: ShadowRoot | null;
      }).renderRoot;
      return Array.from(root?.querySelectorAll('.mapml-feature-focus-proxy') ?? []).map(
        (el) => el.getAttribute('aria-label') ?? el.textContent ?? ''
      );
    }, MAP);
    expect(names.join('|')).toContain('Rectangular area');
  });

  test('draws the areas above the map layers', async ({ page }) => {
    const order = await page.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLElement & {
        renderer: { map?: { getStyle: () => { layers: { id: string }[] } } };
      };
      return el.renderer.map!.getStyle().layers.map((l) => l.id);
    }, MAP);
    const tileIds = order.filter((id: string) => id.startsWith('map-link-'));
    const lastTile = order.lastIndexOf(tileIds[tileIds.length - 1]!);
    const firstArea = order.findIndex((id: string) => id.startsWith('map-area-'));
    expect(lastTile).toBeGreaterThanOrEqual(0);
    expect(firstArea).toBeGreaterThan(lastTile);
  });

  test('activating an area focus proxy follows its href', async ({ page, context }) => {
    const proxy = page.locator('.mapml-feature-focus-proxy[role="link"][aria-label="Rectangular area"]');
    await proxy.focus();
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      proxy.press('Enter')
    ]);
    expect(popup.url()).toBe('https://example.com/rect');
    await popup.close();
  });

  test('removing an area tears down its source', async ({ page }) => {
    await page.evaluate(() => document.querySelector('#rect-area')!.remove());
    await expect.poll(async () => (await probeArea(page, 'Rectangular area')).found).toBe(false);
    // Siblings are untouched.
    expect((await probeArea(page, 'Circular area')).found).toBe(true);
  });
});
