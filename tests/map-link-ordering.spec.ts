import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Regression: sibling `<map-link rel="tile">` children inside a single
 * `<map-extent>` must register their MapLibre raster layers in DOM
 * order — the first `<map-link>` in DOM must end up at the *bottom*
 * of the style stack, and each subsequent sibling one step higher.
 *
 * History: `MapExtent.getInputs()` used to call
 * `customElements.upgrade(this)` as a safety net for remote-doc
 * grafting. That call synchronously fires `connectedCallback` on any
 * not-yet-upgraded descendants — including sibling `<map-link>`s that
 * the HTML parser has not reached yet. The result was a re-entrant
 * `#applyTile` chain that inverted the registration order: the second
 * DOM link registered its handle first (getting `map-link-1`), the
 * first DOM link registered second (`map-link-2`), and MapLibre stacked
 * them accordingly — labels beneath imagery, etc. The upgrade call
 * has been removed (remote-doc elements auto-upgrade via the xhtml
 * namespace at insertion time in `MapLayer.#loadRemote`); this spec
 * pins the outward behaviour so the class of bug can't silently return.
 *
 * Fixture: [demo/map-link-tile-ordering.html](../demo/map-link-tile-ordering.html).
 */

const FIXTURE = '/demo/map-link-tile-ordering.html';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function stubTileHosts(page: Page): Promise<void> {
  const handler = (route: Route): Promise<void> =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
  await page.route('**/tile-a.example.test/**', handler);
  await page.route('**/tile-b.example.test/**', handler);
}

/**
 * Snapshot of the map-link renderer layers in style-stack order
 * (bottom → top), each annotated with the stub host its source
 * template points at (`'a'` or `'b'`) so we can correlate style
 * order back to DOM order.
 */
async function orderedTileLayers(page: Page): Promise<Array<{ id: string; host: 'a' | 'b' | null }>> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getStyle(): { layers: Array<{ id: string; type: string }> };
          getSource(id: string): unknown;
        };
      };
    };
    const map = v.renderer.map;
    const out: Array<{ id: string; host: 'a' | 'b' | null }> = [];
    for (const l of map.getStyle().layers) {
      if (!l.id.startsWith('map-link-') || l.type !== 'raster') continue;
      const src = map.getSource(l.id) as { tiles?: string[] } | undefined;
      const tref = src?.tiles?.[0] ?? '';
      const host: 'a' | 'b' | null = /tile-a\.example\.test/.test(tref)
        ? 'a'
        : /tile-b\.example\.test/.test(tref)
          ? 'b'
          : null;
      out.push({ id: l.id, host });
    }
    return out;
  });
}

test.describe('<map-link rel="tile"> sibling ordering', () => {
  test('DOM order of sibling tile links matches MapLibre style-stack order', async ({
    page
  }) => {
    await stubTileHosts(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();

    // Wait until both raster layers are installed.
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer?: {
          map?: { getStyle(): { layers: Array<{ id: string; type: string }> } };
        };
      };
      const layers = v?.renderer?.map?.getStyle().layers ?? [];
      return (
        layers.filter((l) => l.id.startsWith('map-link-') && l.type === 'raster')
          .length === 2
      );
    });

    const ordered = await orderedTileLayers(page);

    expect(ordered).toHaveLength(2);
    // Both sources must have been recognised (otherwise the correlation
    // assertion below is meaningless).
    expect(ordered.every((l) => l.host !== null)).toBe(true);

    // Bottom-of-stack layer (first entry in map.getStyle().layers filtered
    // to raster map-link-*) must be `tile-a` — the FIRST <map-link> in DOM.
    // Top-of-stack layer must be `tile-b` — the SECOND <map-link>.
    expect(ordered.map((l) => l.host)).toEqual(['a', 'b']);
  });
});
