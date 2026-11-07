import { expect, test, type Page, type Route } from './hermetic-test';

/**
 * Phase 4 of the non-OSMTILE projections plan: projection negotiation
 * (`<map-link rel="alternate">`, MapML.js `selectAlternateOrChangeProjection`
 * "Path A") on a WGS84 or APSTILE map.
 *
 * The layer's document is in OSMTILE and, like upstream's
 * `us_pop_density.mapml` ↔ `vector-tile-test.mapml` pair, links an
 * alternate per projection, each linking back. The layer follows the
 * one matching the map, resolves it and its `tref` against the document
 * it came from, and draws that document's tiles at the MapML zoom.
 *
 * Fixture: [demo/projection-alternate.html](../demo/projection-alternate.html).
 */

interface Crs {
  query: string;
  zoom: number;
  /** Zoom-0 tile matrix width (its height is one tile). */
  cols0: number;
}

const CRSS: Record<string, Crs> = {
  WGS84: { query: 'projection=WGS84&lat=0&lon=0&zoom=2', zoom: 2, cols0: 2 },
  APSTILE: { query: 'projection=APSTILE&lat=75&lon=-100&zoom=3', zoom: 3, cols0: 1 }
};

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

type Coord = { horizontal: number; vertical: number };
type Probe = HTMLElement & {
  extent: {
    topLeft: { tilematrix: Coord[] };
    bottomRight: { tilematrix: Coord[] };
  };
  whenReady(): Promise<void>;
  whenLayersReady(): Promise<unknown>;
  renderer: { map: { areTilesLoaded(): boolean; once(e: string, cb: () => void): void } };
};

/** A layer document with one z/x/y tile extent, and its alternates. */
function layerDoc(units: string, alternates: Record<string, string>): string {
  const links = Object.entries(alternates)
    .map(([projection, href]) => `<map-link rel="alternate" projection="${projection}" href="${href}"></map-link>`)
    .join('');
  return `<mapml- xmlns="http://www.w3.org/1999/xhtml"><map-head><map-title>${units}</map-title>${links}</map-head><map-body>
<map-extent units="${units}" checked="checked" hidden="hidden">
<map-input name="z" type="zoom" min="0" max="10"></map-input>
<map-input name="x" type="location" units="tilematrix" axis="column"></map-input>
<map-input name="y" type="location" units="tilematrix" axis="row"></map-input>
<map-link rel="tile" tref="tiles/{z}/{x}/{y}.png"></map-link>
</map-extent></map-body></mapml->`;
}

const DOCS: Record<string, string> = {
  'osmtile.mapml': layerDoc('OSMTILE', { WGS84: 'wgs84/doc.mapml', APSTILE: 'apstile/doc.mapml' }),
  'wgs84/doc.mapml': layerDoc('WGS84', { OSMTILE: '../osmtile.mapml' }),
  'apstile/doc.mapml': layerDoc('APSTILE', { OSMTILE: '../osmtile.mapml' })
};

/** Answer the fixture's endpoints, recording each request's path. */
async function serve(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.route('**/alternate/**', (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/alternate\//, '');
    seen.push(path);
    const doc = DOCS[path];
    if (doc !== undefined) return route.fulfill({ status: 200, contentType: 'text/mapml', body: doc });
    return route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG });
  });
  return seen;
}

const viewer = (page: Page) => page.getByTestId('viewer');

for (const [name, crs] of Object.entries(CRSS)) {
  test(`${name}: a layer in another projection follows its rel=alternate and draws its tiles`, async ({ page }) => {
    const seen = await serve(page);
    await page.goto(`/demo/projection-alternate.html?${crs.query}`);
    const dir = name.toLowerCase();

    // The layer settles on the alternate in the map's projection.
    await expect
      .poll(() =>
        page.getByTestId('alternate').evaluate((el) => ({
          title: el.shadowRoot?.querySelector('map-title')?.textContent,
          units: el.shadowRoot?.querySelector('map-extent')?.getAttribute('units'),
          src: el.getAttribute('src')
        }))
      )
      .toEqual({ title: name, units: name, src: expect.stringMatching(new RegExp(`/alternate/${dir}/doc\\.mapml$`)) });

    // Its tiles are the view's MapML tiles, resolved against that document.
    await expect.poll(() => seen.filter((p) => p.startsWith(`${dir}/tiles/`)).length).toBeGreaterThan(0);
    const extent = await viewer(page).evaluate(async (el) => {
      const v = el as Probe;
      await v.whenReady();
      await v.whenLayersReady();
      await new Promise<void>((resolve) => {
        const check = (): void => (v.renderer.map.areTilesLoaded() ? resolve() : v.renderer.map.once('idle', check));
        check();
      });
      return v.extent;
    });
    await page.waitForTimeout(200);
    const tl = extent.topLeft.tilematrix[crs.zoom]!;
    const br = extent.bottomRight.tilematrix[crs.zoom]!;
    const rows = 2 ** crs.zoom;
    const cols = crs.cols0 * rows;
    const expected = new Set<string>();
    for (let col = Math.max(0, Math.floor(tl.horizontal)); col < Math.min(cols, Math.ceil(br.horizontal)); col++) {
      for (let row = Math.max(0, Math.floor(tl.vertical)); row < Math.min(rows, Math.ceil(br.vertical)); row++) {
        expected.add(`${col}/${row}`);
      }
    }
    const requested = seen
      .filter((p) => p.startsWith(`${dir}/tiles/`))
      .map((p) => p.replace(/\.png$/, '').split('/').slice(2).map(Number));
    expect(new Set(requested.map(([z]) => z))).toEqual(new Set([crs.zoom]));
    expect([...new Set(requested.map(([, x, y]) => `${x}/${y}`))].sort()).toEqual([...expected].sort());

    // The alternate is fetched once and its back-link isn't followed (no
    // ping-pong between the pair), and the OSMTILE document's own tiles
    // are never asked for.
    const docs = seen.filter((p) => p.endsWith('.mapml'));
    expect(docs.filter((p) => p === `${dir}/doc.mapml`)).toHaveLength(1);
    expect(docs.at(-1)).toBe(`${dir}/doc.mapml`);
    expect(seen.some((p) => p.startsWith('tiles/'))).toBe(false);

    // Neither the layer nor its extent is disabled.
    const disabled = await page.getByTestId('alternate').evaluate((el) => ({
      layer: el.hasAttribute('disabled'),
      extent: el.shadowRoot!.querySelector('map-extent')!.hasAttribute('disabled')
    }));
    expect(disabled).toEqual({ layer: false, extent: false });
  });
}
