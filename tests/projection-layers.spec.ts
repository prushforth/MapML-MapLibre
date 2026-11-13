import { expect, test, type Page, type Route } from './hermetic-test';

/**
 * Phases 4 and 5 of the non-OSMTILE projections plan: every templated
 * layer type in WGS84 (whose quad grid starts a level above its 2×1
 * zoom-0 matrix), APSTILE (whose tiles are MapLibre's quad tiles) and
 * CBMTILE (whose quad tiles are composed out of MapML's, renderer/regrid.ts).
 *
 * The fixture has one layer per type, its endpoints answered here, so
 * each test checks what the layer asked for against MapML's own tile
 * matrix and view bounds (the values MapML.js would use), and, where a
 * layer draws vectors, that they land where their coordinates say.
 *
 * Fixture: [demo/projection-layers.html](../demo/projection-layers.html).
 */

interface Crs {
  query: string;
  zoom: number;
  /** Zoom-0 tile matrix width (its height is one tile). */
  cols0: number;
  origin: [number, number];
  resolutions: number[];
  /** `[cols, rows]` of zoom `z`'s matrix, where it isn't `cols0·2^z` by `2^z`. */
  matrix?: (z: number) => [number, number];
  /**
   * Where MapLibre's quad tiles are composed out of MapML's (CBMTILE):
   * the side of MapLibre's zoom-0 quad tile, in PCRS units. A quad tile
   * the view only partly covers still draws (so requests) every MapML
   * tile under it.
   */
  quadExtentAtZoom0?: number;
}

const CBMTILE_RESOLUTIONS = [38364.660062653464, 22489.62831258996, 13229.193125052918, 7937.5158750317505];

const CRSS: Record<string, Crs> = {
  WGS84: {
    query: 'projection=WGS84&lat=0&lon=0&zoom=2',
    zoom: 2,
    cols0: 2,
    origin: [-180, 90],
    resolutions: [0.703125, 0.3515625, 0.17578125, 0.087890625]
  },
  APSTILE: {
    query: 'projection=APSTILE&lat=75&lon=-100&zoom=3',
    zoom: 3,
    cols0: 1,
    origin: [-2.8567784109255e7, 3.2567784109255e7],
    resolutions: [238810.813354, 119405.406677, 59702.7033384999, 29851.3516692501]
  },
  CBMTILE: {
    // Level 3 shares MapLibre quad zoom 5 with level 2: drawn from level
    // 3's own tiles only because the handlers are told the level on screen.
    query: 'projection=CBMTILE&lat=60&lon=-95&zoom=3',
    zoom: 3,
    cols0: 5,
    origin: [-34655800, 39310000],
    resolutions: CBMTILE_RESOLUTIONS,
    // core/zoomScale.ts quadGrid: tile 0/0/0 is CBMTILE tile 0/0/0 eight times over.
    quadExtentAtZoom0: 256 * CBMTILE_RESOLUTIONS[0]! * 8,
    matrix: (z) => {
      const size = 256 * CBMTILE_RESOLUTIONS[z]!;
      return [Math.ceil((10000000 + 34655800) / size - 1e-9), Math.ceil((39310000 + 39000000) / size - 1e-9)];
    }
  }
};

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

type Coord = { horizontal: number; vertical: number };
type Probe = HTMLElement & {
  zoom: number;
  extent: {
    topLeft: { pcrs: Coord; gcrs: Coord; tilematrix: Coord[] };
    bottomRight: { pcrs: Coord; gcrs: Coord; tilematrix: Coord[] };
  };
  whenReady(): Promise<void>;
  whenLayersReady(): Promise<unknown>;
  renderer: {
    map: {
      loaded(): boolean;
      once(e: string, cb: () => void): void;
      areTilesLoaded(): boolean;
      getStyle(): { sources: Record<string, { type: string; coordinates?: number[][] }> };
      project(p: [number, number]): { x: number; y: number };
      queryRenderedFeatures(p: [number, number]): Array<{ properties: Record<string, unknown> }>;
    };
  };
};

/** A polygon, as `<map-coordinates>` text, inset from a PCRS box. */
function insetRing(w: number, s: number, e: number, n: number): string {
  const dx = (e - w) / 4;
  const dy = (n - s) / 4;
  const [a, b, c, d] = [w + dx, s + dy, e - dx, n - dy];
  return `${a} ${b} ${c} ${b} ${c} ${d} ${a} ${d} ${a} ${b}`;
}

function featureDoc(caption: string, ring: string): string {
  return `<mapml- xmlns="http://www.w3.org/1999/xhtml"><map-head><map-meta name="cs" content="pcrs"></map-meta></map-head><map-body>
<map-feature><map-featurecaption>${caption}</map-featurecaption><map-geometry cs="pcrs"><map-polygon><map-coordinates>${ring}</map-coordinates></map-polygon></map-geometry></map-feature>
</map-body></mapml->`;
}

/** Route the fixture's endpoints, recording each request's URL by kind. */
async function serve(page: Page, crs: Crs): Promise<Map<string, URL[]>> {
  const seen = new Map<string, URL[]>();
  await page.route('**/phase4/**', (route: Route) => {
    const url = new URL(route.request().url());
    const kind = url.pathname.split('/')[2]!;
    seen.set(kind, [...(seen.get(kind) ?? []), url]);
    if (kind === 'mapml') {
      // A polygon inside the requested tile, in the CRS's PCRS.
      const [z, col, row] = url.pathname.split('/').slice(3).map((v) => parseInt(v, 10)) as [number, number, number];
      const size = 256 * crs.resolutions[z]!;
      const w = crs.origin[0] + col * size;
      const n = crs.origin[1] - row * size;
      return route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: featureDoc(`tile ${z}/${col}/${row}`, insetRing(w, n - size, w + size, n))
      });
    }
    if (kind === 'features') {
      const [w, s, e, n] = url.searchParams.get('bbox')!.split(',').map(Number) as [number, number, number, number];
      return route.fulfill({ status: 200, contentType: 'text/mapml', body: featureDoc('view', insetRing(w, s, e, n)) });
    }
    if (kind === 'query') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>queried</p>' });
    }
    return route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
  });
  return seen;
}

const viewer = (page: Page) => page.getByTestId('viewer');

async function open(page: Page, crs: Crs): Promise<Map<string, URL[]>> {
  const seen = await serve(page, crs);
  await page.goto(`/demo/projection-layers.html?${crs.query}`);
  await viewer(page).evaluate(async (el) => {
    const v = el as Probe;
    await v.whenReady();
    await v.whenLayersReady();
    await new Promise<void>((resolve) => {
      const check = (): void => (v.renderer.map.areTilesLoaded() ? resolve() : v.renderer.map.once('idle', check));
      check();
    });
  });
  return seen;
}

const extentOf = (page: Page) => viewer(page).evaluate((el) => (el as Probe).extent);

/**
 * The requests of one layer kind once they've all been made: a tile
 * link adds its source after the map is ready, so wait for the first,
 * then for the map to finish loading the view.
 */
async function requests(page: Page, seen: Map<string, URL[]>, kind: string): Promise<URL[]> {
  await expect.poll(() => seen.get(kind)?.length ?? 0).toBeGreaterThan(0);
  await viewer(page).evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        const map = (el as Probe).renderer.map;
        const check = (): void => (map.areTilesLoaded() ? resolve() : map.once('idle', check));
        check();
      })
  );
  await page.waitForTimeout(200);
  return seen.get(kind)!;
}

/** The `col/row` keys of the tiles of MapML's matrix at `crs.zoom` the view covers. */
async function viewTiles(page: Page, crs: Crs): Promise<Set<string>> {
  const extent = await extentOf(page);
  const tl = extent.topLeft.tilematrix[crs.zoom]!;
  const br = extent.bottomRight.tilematrix[crs.zoom]!;
  const [cols, rows] = crs.matrix?.(crs.zoom) ?? [crs.cols0 * 2 ** crs.zoom, 2 ** crs.zoom];
  const keys = new Set<string>();
  for (let col = Math.max(0, Math.floor(tl.horizontal)); col < Math.min(cols, Math.ceil(br.horizontal)); col++) {
    for (let row = Math.max(0, Math.floor(tl.vertical)); row < Math.min(rows, Math.ceil(br.vertical)); row++) {
      keys.add(`${col}/${row}`);
    }
  }
  return keys;
}

/**
 * The `col/row` keys of the MapML tiles at `crs.zoom` a layer may ask
 * for: the view's own where MapML's tiles are MapLibre's; where quad
 * tiles are composed out of MapML's, every MapML tile under the quad
 * tiles MapLibre draws the view with (each a little over one MapML tile
 * wide, at the quad zoom MapLibre's 256 px raster tiles are requested
 * at: its zoom + 1, rounded).
 */
async function coverTiles(page: Page, crs: Crs): Promise<Set<string>> {
  if (crs.quadExtentAtZoom0 === undefined) return viewTiles(page, crs);
  const { extent, zoom } = await viewer(page).evaluate((el) => ({
    extent: (el as Probe).extent,
    zoom: (el as unknown as { renderer: { map: { getZoom(): number } } }).renderer.map.getZoom()
  }));
  const side = crs.quadExtentAtZoom0 / 2 ** Math.round(zoom + 1);
  const [ox, oy] = crs.origin;
  const tl = extent.topLeft.pcrs;
  const br = extent.bottomRight.pcrs;
  // The quad tiles under the view, as a PCRS box.
  const west = ox + Math.floor((tl.horizontal - ox) / side) * side;
  const east = ox + Math.ceil((br.horizontal - ox) / side) * side;
  const north = oy - Math.floor((oy - tl.vertical) / side) * side;
  const south = oy - Math.ceil((oy - br.vertical) / side) * side;
  const span = 256 * crs.resolutions[crs.zoom]!;
  const [cols, rows] = crs.matrix?.(crs.zoom) ?? [crs.cols0 * 2 ** crs.zoom, 2 ** crs.zoom];
  const keys = new Set<string>();
  for (let col = Math.max(0, Math.floor((west - ox) / span)); col < Math.min(cols, Math.ceil((east - ox) / span)); col++) {
    for (let row = Math.max(0, Math.floor((oy - north) / span)); row < Math.min(rows, Math.ceil((oy - south) / span)); row++) {
      keys.add(`${col}/${row}`);
    }
  }
  return keys;
}

for (const [name, crs] of Object.entries(CRSS)) {
  test.describe(`${name} layers`, () => {
    test('z/x/y tiles are MapML tiles of the view, at the MapML zoom', async ({ page }) => {
      const seen = await open(page, crs);
      const requested = (await requests(page, seen, 'tiles')).map((u) => u.pathname.split('/').slice(3).map((v) => parseInt(v, 10)));
      expect(requested.length).toBeGreaterThan(0);
      expect(new Set(requested.map(([z]) => z))).toEqual(new Set([crs.zoom]));
      const keys = new Set(requested.map(([, x, y]) => `${x}/${y}`));
      for (const key of await viewTiles(page, crs)) expect(keys.has(key), key).toBe(true);
      const cover = await coverTiles(page, crs);
      for (const key of keys) expect(cover.has(key), key).toBe(true);
    });

    test('per-tile bbox requests are the boxes of the view tiles', async ({ page }) => {
      const seen = await open(page, crs);
      const size = 256 * crs.resolutions[crs.zoom]!;
      const tiles = (await requests(page, seen, 'wms')).map((u) => {
        const [w, s, e, n] = u.searchParams.get('bbox')!.split(',').map(Number) as [number, number, number, number];
        expect(e - w).toBeCloseTo(size, 3);
        expect(n - s).toBeCloseTo(size, 3);
        const col = (w - crs.origin[0]) / size;
        const row = (crs.origin[1] - n) / size;
        expect(col).toBeCloseTo(Math.round(col), 6);
        expect(row).toBeCloseTo(Math.round(row), 6);
        return `${Math.round(col)}/${Math.round(row)}`;
      });
      expect(tiles.length).toBeGreaterThan(0);
      const expected = await coverTiles(page, crs);
      for (const key of tiles) expect(expected.has(key), key).toBe(true);
    });

    test('rel=image asks for the view bounds and is placed on them', async ({ page }) => {
      const seen = await open(page, crs);
      const extent = await extentOf(page);
      const url = (await requests(page, seen, 'image')).at(-1)!;
      const [w, s, e, n] = url.searchParams.get('bbox')!.split(',').map(Number);
      expect(w).toBeCloseTo(extent.topLeft.pcrs.horizontal, 6);
      expect(n).toBeCloseTo(extent.topLeft.pcrs.vertical, 6);
      expect(e).toBeCloseTo(extent.bottomRight.pcrs.horizontal, 6);
      expect(s).toBeCloseTo(extent.bottomRight.pcrs.vertical, 6);
      expect(url.searchParams.get('w')).toBe('640');
      expect(url.searchParams.get('h')).toBe('480');
      // The image's corners are the viewport's corners on screen.
      const onScreen = await viewer(page).evaluate((el) => {
        const map = (el as Probe).renderer.map;
        const src = Object.values(map.getStyle().sources).find((s) => s.type === 'image')!;
        return src.coordinates!.map((c) => {
          const p = map.project(c as [number, number]);
          return [p.x, p.y];
        });
      });
      const expected = [[0, 0], [640, 0], [640, 480], [0, 480]];
      // Within half a pixel: as MapML.js does, the request is for the
      // view's pixel bounds, its top-left rounded to a whole pixel.
      onScreen.forEach(([x, y], i) => {
        expect(Math.abs(x! - expected[i]![0]!)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(y! - expected[i]![1]!)).toBeLessThanOrEqual(0.5);
      });
    });

    test('rel=features asks for the view bounds and draws its features there', async ({ page }) => {
      const seen = await open(page, crs);
      const extent = await extentOf(page);
      const [w, s, e, n] = (await requests(page, seen, 'features')).at(-1)!.searchParams.get('bbox')!.split(',').map(Number);
      expect(w).toBeCloseTo(extent.topLeft.pcrs.horizontal, 6);
      expect(e).toBeCloseTo(extent.bottomRight.pcrs.horizontal, 6);
      expect(n).toBeCloseTo(extent.topLeft.pcrs.vertical, 6);
      expect(s).toBeCloseTo(extent.bottomRight.pcrs.vertical, 6);
      // The response is a box inset in the view: it covers the centre,
      // and none of the corners.
      const captionsAt = (x: number, y: number) =>
        viewer(page).evaluate(
          (el, p) => (el as Probe).renderer.map.queryRenderedFeatures(p).map((f) => f.properties.caption),
          [x, y] as [number, number]
        );
      await expect.poll(() => captionsAt(320, 240)).toContain('view');
      expect(await captionsAt(20, 20)).not.toContain('view');
      expect(await captionsAt(620, 460)).not.toContain('view');
    });

    test('rel=tile type=text/mapml documents are MapML tiles; their features land in them', async ({ page }) => {
      const seen = await open(page, crs);
      const docs = (await requests(page, seen, 'mapml')).map((u) => u.pathname.split('/').slice(3).map((v) => parseInt(v, 10)));
      expect(docs.length).toBeGreaterThan(0);
      expect(new Set(docs.map(([z]) => z))).toEqual(new Set([crs.zoom]));
      const expected = await coverTiles(page, crs);
      for (const [, col, row] of docs) expect(expected.has(`${col}/${row}`), `${col}/${row}`).toBe(true);
      // The feature of the tile under the view centre is drawn there.
      const extent = await extentOf(page);
      const centre = {
        col: Math.floor((extent.topLeft.tilematrix[crs.zoom]!.horizontal + extent.bottomRight.tilematrix[crs.zoom]!.horizontal) / 2),
        row: Math.floor((extent.topLeft.tilematrix[crs.zoom]!.vertical + extent.bottomRight.tilematrix[crs.zoom]!.vertical) / 2)
      };
      const caption = `tile ${crs.zoom}/${centre.col}/${centre.row}`;
      // The centre of that tile, on screen.
      const size = 256 * crs.resolutions[crs.zoom]!;
      const scale = 640 / (extent.bottomRight.pcrs.horizontal - extent.topLeft.pcrs.horizontal);
      const x = (crs.origin[0] + (centre.col + 0.5) * size - extent.topLeft.pcrs.horizontal) * scale;
      const y = (extent.topLeft.pcrs.vertical - (crs.origin[1] - (centre.row + 0.5) * size)) * scale;
      await expect
        .poll(() =>
          viewer(page).evaluate(
            (el, p) => (el as Probe).renderer.map.queryRenderedFeatures(p).map((f) => f.properties.caption),
            [x, y] as [number, number]
          )
        )
        .toContain(caption);
    });

    test('rel=query sends the click pixel and the view bounds', async ({ page }) => {
      const seen = await open(page, crs);
      const extent = await extentOf(page);
      // The map is the viewer's content box, inside its border.
      const box = await viewer(page).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + el.clientLeft, y: r.top + el.clientTop };
      });
      await page.mouse.click(box.x + 160, box.y + 120);
      await expect.poll(() => (seen.get('query') ?? []).length).toBeGreaterThan(0);
      const url = seen.get('query')!.at(-1)!;
      expect(Number(url.searchParams.get('i'))).toBe(160);
      expect(Number(url.searchParams.get('j'))).toBe(120);
      const [w, , e, n] = url.searchParams.get('bbox')!.split(',').map(Number);
      expect(w).toBeCloseTo(extent.topLeft.pcrs.horizontal, 6);
      expect(e).toBeCloseTo(extent.bottomRight.pcrs.horizontal, 6);
      expect(n).toBeCloseTo(extent.topLeft.pcrs.vertical, 6);
    });

    test('a feature zoomTo() fits its PCRS box at the deepest whole level', async ({ page }) => {
      await open(page, crs);
      // The rel=features response: a box half the view's width and height.
      const result = await viewer(page).evaluate(async (el) => {
        const v = el as Probe;
        const link = v.querySelector('map-layer[data-testid="features"] map-link') as HTMLElement;
        const feature = link.shadowRoot!.querySelector('map-feature') as HTMLElement & {
          zoomTo(): void;
          extent: { topLeft: { pcrs: Coord }; bottomRight: { pcrs: Coord } };
        };
        const box = feature.extent;
        feature.zoomTo();
        await new Promise((r) => setTimeout(r, 50));
        return { box, view: v.extent, zoom: v.zoom };
      });
      // Half the view at zoom z fits whole at z + 1, but not at z + 2.
      expect(result.zoom).toBe(crs.zoom + 1);
      expect(result.view.topLeft.pcrs.horizontal).toBeLessThanOrEqual(result.box.topLeft.pcrs.horizontal + 1e-6);
      expect(result.view.bottomRight.pcrs.horizontal).toBeGreaterThanOrEqual(result.box.bottomRight.pcrs.horizontal - 1e-6);
      expect(result.view.topLeft.pcrs.vertical).toBeGreaterThanOrEqual(result.box.topLeft.pcrs.vertical - 1e-6);
      expect(result.view.bottomRight.pcrs.vertical).toBeLessThanOrEqual(result.box.bottomRight.pcrs.vertical + 1e-6);
    });
  });
}

test('CBMTILE: zooming between two levels drawn at one quad zoom redraws from the new level', async ({ page }) => {
  // Levels 2 and 3 are both MapLibre quad zoom 5: MapLibre would keep
  // serving level 2's composites from its cache.
  const at2 = { ...CRSS.CBMTILE!, query: 'projection=CBMTILE&lat=60&lon=-95&zoom=2', zoom: 2 };
  const seen = await open(page, at2);
  const zooms = (urls: URL[]) => new Set(urls.map((u) => parseInt(u.pathname.split('/')[3]!, 10)));
  expect(zooms(await requests(page, seen, 'tiles'))).toEqual(new Set([2]));
  expect(zooms(await requests(page, seen, 'mapml'))).toEqual(new Set([2]));
  for (const kind of ['tiles', 'wms', 'mapml']) seen.delete(kind);

  await viewer(page).evaluate((el) => (el as unknown as { zoomTo(lat: number, lon: number, z: number): void }).zoomTo(60, -95, 3));
  await expect.poll(() => viewer(page).evaluate((el) => (el as Probe).zoom)).toBe(3);
  const at3 = CRSS.CBMTILE!;
  const tiles = (await requests(page, seen, 'tiles')).map((u) => u.pathname.split('/').slice(3).map((v) => parseInt(v, 10)));
  expect(new Set(tiles.map(([z]) => z))).toEqual(new Set([3]));
  const expected = await viewTiles(page, at3);
  for (const key of expected) expect(tiles.some(([, x, y]) => `${x}/${y}` === key), key).toBe(true);
  // The per-tile WMS boxes are level 3's.
  const size = 256 * at3.resolutions[3]!;
  await expect.poll(() => (seen.get('wms') ?? []).length).toBeGreaterThan(0);
  for (const u of seen.get('wms')!) {
    const [w, , e] = u.searchParams.get('bbox')!.split(',').map(Number) as [number, number, number];
    expect(e - w).toBeCloseTo(size, 3);
  }
  expect(zooms(await requests(page, seen, 'mapml'))).toEqual(new Set([3]));
});
