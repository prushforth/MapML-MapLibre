import { expect, test, type Page, type Request, type Route } from './hermetic-test';

/**
 * `<map-link rel="features">` — what a features link asks for.
 *
 * The rest of this file's tests moved to the cross-port suite (mapml-test
 * layers/templatedFeatures, layers/templatedFeaturesOrTilesLayer,
 * layers/step/featureStep, elements/map-link/map-link-api; see its
 * docs/triage/maplibre-templated.txt). This one waits on mapml-test
 * docs/OPEN-ISSUES.md issue 1 (location inputs with `units="gcrs"`, which
 * MapML.js fills with pcrs values), and then moves to that issue's spec.
 *
 * Fixture: [demo/link-features.html](../demo/link-features.html).
 */

const FIXTURE = '/demo/link-features.html';

// Minimal MapML fragment we return from the fake remote host.
// The three features are a Point, a LineString, and a Polygon, all
// in GCRS at obviously-distinct GCRS coordinates so a source-data
// snapshot can prove which fetch response landed.
function buildMapmlFragment(zParam: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Fake remote features (z=${zParam})</map-title>
    <map-link rel="license" href="https://example.test/license" title="Fake License"/>
  </map-head>
  <map-body>
    <map-feature id="remote-point">
      <map-featurecaption>Remote point</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-point>
          <map-coordinates>-75 45</map-coordinates>
        </map-point>
      </map-geometry>
    </map-feature>
    <map-feature id="remote-line">
      <map-featurecaption>Remote line</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-linestring>
          <map-coordinates>-76 44 -74 46</map-coordinates>
        </map-linestring>
      </map-geometry>
    </map-feature>
    <map-feature id="remote-polygon">
      <map-featurecaption>Remote polygon</map-featurecaption>
      <map-properties><h3>Remote polygon</h3></map-properties>
      <map-geometry cs="gcrs">
        <map-polygon>
          <map-coordinates>-73 44 -73 45 -72 45 -72 44 -73 44</map-coordinates>
        </map-polygon>
      </map-geometry>
    </map-feature>
  </map-body>
</mapml->`;
}

async function stubRemoteHost(page: Page): Promise<void> {
  await page.route('**/features.example.test/**', (route: Route) => {
    const url = new URL(route.request().url());
    const z = url.searchParams.get('z') ?? '?';
    route.fulfill({
      status: 200,
      contentType: 'text/mapml',
      body: buildMapmlFragment(z)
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

test.describe('<map-link rel="features">', () => {
  test('remote mode: initial fetch fires with viewport bbox + width/height/zoom substituted from <map-input>', async ({
    page
  }) => {
    await stubRemoteHost(page);
    const reqs: URL[] = [];
    page.on('request', (req: Request) => {
      const u = req.url();
      if (u.startsWith('https://features.example.test/')) {
        reqs.push(new URL(u));
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await expect.poll(() => reqs.length).toBeGreaterThan(0);
    const first = reqs[0]!;
    // WIDTH / HEIGHT reflect the viewer's CSS pixel dimensions.
    const size = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return { w: v.clientWidth, h: v.clientHeight };
    });
    expect(Number(first.searchParams.get('w'))).toBe(size.w);
    expect(Number(first.searchParams.get('h'))).toBe(size.h);
    // Zoom is the integer viewer zoom (fixture starts at zoom=4).
    expect(Number(first.searchParams.get('z'))).toBe(4);
    // BBOX carries four numbers (GCRS in this fixture).
    const bbox = first.searchParams.get('bbox')!;
    expect(bbox).toMatch(/^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$/);
    const [west, south, east, north] = bbox.split(',').map(Number);
    // The fixture centres at (-75, 45); the bbox should surround
    // that point.
    expect(west).toBeLessThan(-75);
    expect(east).toBeGreaterThan(-75);
    expect(south).toBeLessThan(45);
    expect(north).toBeGreaterThan(45);
  });
});
