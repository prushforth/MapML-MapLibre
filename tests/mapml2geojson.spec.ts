import { expect, test } from '@playwright/test';

/**
 * `mapml2geojson` end-to-end: covers the layer-level, feature-level,
 * and `M.*` bindings against MapML markup mounted in a real
 * `<mapml-viewer>`. Mirrors the fixtures MapML.js exercises in
 * `../MapML.js/test/e2e/geojson/mapml2geojson.html`, adapted to our
 * demo harness (no bespoke fixture required — the tests inject
 * fresh `<map-layer>` markup into `demo/index.html` via
 * `insertAdjacentHTML`).
 *
 * Coordinate systems: v1 supports OSMTILE + `gcrs` / `pcrs`. Every
 * test uses `gcrs` on the input so the closed-form transform doesn't
 * distort the diff between input and output.
 */

test.describe('mapml2geojson', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  });

  test('M.mapml2geojson is bound and returns a FeatureCollection with title from the layer label', async ({ page }) => {
    const shape = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="p1" label="Point Geometry" checked>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature><map-featurecaption>Point</map-featurecaption>' +
          '<map-geometry><map-point><map-coordinates>-75.6916809 45.4186964</map-coordinates></map-point></map-geometry>' +
          '<map-properties><h2>This is a Point</h2></map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('p1') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer);
    });

    expect(shape.type).toBe('FeatureCollection');
    expect(shape.title).toBe('Point Geometry');
    expect(shape.features).toHaveLength(1);
    expect(shape.features[0]).toEqual({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-75.6916809, 45.4186964] },
      properties: { prop0: 'This is a Point' }
    });
  });

  test('layer.mapml2geojson() (instance method) returns the same shape as M.mapml2geojson(layer)', async ({ page }) => {
    const both = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="p2" label="LineTest" checked>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature><map-featurecaption>L</map-featurecaption>' +
          '<map-geometry><map-linestring><map-coordinates>-75 45 -74 46 -73 47</map-coordinates></map-linestring></map-geometry>' +
          '<map-properties><h2>Line body</h2></map-properties>' +
          '</map-feature></map-layer>'
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const layer = document.getElementById('p2') as any;
      return {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        viaM: (window as any).M.mapml2geojson(layer),
        viaMethod: layer.mapml2geojson()
      };
    });
    expect(both.viaMethod).toEqual(both.viaM);
    expect(both.viaMethod.features[0].geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [-75, 45],
        [-74, 46],
        [-73, 47]
      ]
    });
  });

  test('polygon geometry with a hole ring emits nested arrays in ring order', async ({ page }) => {
    // MapML.js emits polygons as `[outerRing, ...innerRings]`. Match
    // that shape here for round-trip fidelity with `geojson2mapml`.
    const geometry = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="poly1" label="P" checked>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature><map-featurecaption>P</map-featurecaption>' +
          '<map-geometry><map-polygon>' +
          '<map-coordinates>-75 45 -74 45 -74 46 -75 46 -75 45</map-coordinates>' +
          '<map-coordinates>-74.8 45.2 -74.2 45.2 -74.2 45.8 -74.8 45.8 -74.8 45.2</map-coordinates>' +
          '</map-polygon></map-geometry>' +
          '<map-properties><h2>Poly</h2></map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('poly1') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer).features[0].geometry;
    });
    expect(geometry.type).toBe('Polygon');
    expect(geometry.coordinates).toHaveLength(2);
    expect(geometry.coordinates[0][0]).toEqual([-75, 45]);
    expect(geometry.coordinates[1][0]).toEqual([-74.8, 45.2]);
  });

  test('every primitive geometry type round-trips its coordinates in GCRS', async ({ page }) => {
    const results = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        [
          '<map-layer id="mp" label="MP" checked>',
          '<map-meta name="cs" content="gcrs"></map-meta>',
          '<map-feature><map-featurecaption>MP</map-featurecaption>',
          '<map-geometry><map-multipoint><map-coordinates>-75 45 -74 46 -73 47</map-coordinates></map-multipoint></map-geometry>',
          '<map-properties>x</map-properties>',
          '</map-feature></map-layer>',
          '<map-layer id="mls" label="MLS" checked>',
          '<map-meta name="cs" content="gcrs"></map-meta>',
          '<map-feature><map-featurecaption>MLS</map-featurecaption>',
          '<map-geometry><map-multilinestring>',
          '<map-coordinates>-75 45 -74 46</map-coordinates>',
          '<map-coordinates>-73 47 -72 48</map-coordinates>',
          '</map-multilinestring></map-geometry>',
          '<map-properties>x</map-properties>',
          '</map-feature></map-layer>',
          '<map-layer id="mpg" label="MPG" checked>',
          '<map-meta name="cs" content="gcrs"></map-meta>',
          '<map-feature><map-featurecaption>MPG</map-featurecaption>',
          '<map-geometry><map-multipolygon>',
          '<map-polygon><map-coordinates>-75 45 -74 45 -74 46 -75 46 -75 45</map-coordinates></map-polygon>',
          '<map-polygon><map-coordinates>-73 47 -72 47 -72 48 -73 48 -73 47</map-coordinates></map-polygon>',
          '</map-multipolygon></map-geometry>',
          '<map-properties>x</map-properties>',
          '</map-feature></map-layer>'
        ].join('')
      );
      const M = document.getElementById.bind(document);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mm = (window as any).M.mapml2geojson;
      return {
        mp: mm(M('mp')!).features[0].geometry,
        mls: mm(M('mls')!).features[0].geometry,
        mpg: mm(M('mpg')!).features[0].geometry
      };
    });
    expect(results.mp).toEqual({
      type: 'MultiPoint',
      coordinates: [
        [-75, 45],
        [-74, 46],
        [-73, 47]
      ]
    });
    expect(results.mls).toEqual({
      type: 'MultiLineString',
      coordinates: [
        [
          [-75, 45],
          [-74, 46]
        ],
        [
          [-73, 47],
          [-72, 48]
        ]
      ]
    });
    expect(results.mpg.type).toBe('MultiPolygon');
    expect(results.mpg.coordinates).toHaveLength(2);
    expect(results.mpg.coordinates[0][0][0]).toEqual([-75, 45]);
    expect(results.mpg.coordinates[1][0][0]).toEqual([-73, 47]);
  });

  test('GeometryCollection expands children into `geometries` array', async ({ page }) => {
    const geometry = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="gc" label="GC" checked>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature><map-featurecaption>GC</map-featurecaption>' +
          '<map-geometry><map-geometrycollection>' +
          '<map-point><map-coordinates>-75 45</map-coordinates></map-point>' +
          '<map-linestring><map-coordinates>-74 46 -73 47</map-coordinates></map-linestring>' +
          '</map-geometrycollection></map-geometry>' +
          '<map-properties>x</map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('gc') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer).features[0].geometry;
    });
    expect(geometry.type).toBe('GeometryCollection');
    expect(geometry.geometries).toHaveLength(2);
    expect(geometry.geometries[0]).toEqual({ type: 'Point', coordinates: [-75, 45] });
    expect(geometry.geometries[1]).toEqual({
      type: 'LineString',
      coordinates: [
        [-74, 46],
        [-73, 47]
      ]
    });
  });

  test('propertyFunction option overrides the default table / innerHTML parsing', async ({ page }) => {
    const props = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="pf" label="PF" checked>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature><map-featurecaption>PF</map-featurecaption>' +
          '<map-geometry><map-point><map-coordinates>-75 45</map-coordinates></map-point></map-geometry>' +
          '<map-properties><h4>Ottawa</h4></map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('pf') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer, {
        propertyFunction: (el: HTMLElement) => ({
          name: el.querySelector('h4')?.textContent ?? null
        })
      }).features[0].properties;
    });
    expect(props).toEqual({ name: 'Ottawa' });
  });

  test('<map-properties> with an author-supplied <table> emits {key: value} matching MapML.js', async ({ page }) => {
    const props = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="tbl" label="Tbl" checked>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature><map-featurecaption>Tbl</map-featurecaption>' +
          '<map-geometry><map-point><map-coordinates>-75 45</map-coordinates></map-point></map-geometry>' +
          '<map-properties><table>' +
          '<thead><tr><th>name</th><th>value</th></tr></thead>' +
          '<tbody>' +
          '<tr><th scope="row">city</th><td itemprop="city">Ottawa</td></tr>' +
          '<tr><th scope="row">pop</th><td itemprop="pop">934243</td></tr>' +
          '</tbody></table></map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('tbl') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer).features[0].properties;
    });
    // MapML.js's _table2properties uses cell.innerHTML verbatim as
    // both key and value. Our port matches that (values remain
    // strings; the `<td itemprop>` attribute doesn't survive).
    expect(props).toEqual({ city: 'Ottawa', pop: '934243' });
  });

  test('feature.mapml2geojson() (per-feature entry point) emits a single Feature with properties + geometry', async ({ page }) => {
    const feat = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="pf1" label="PF1" checked>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature id="feat1"><map-featurecaption>F</map-featurecaption>' +
          '<map-geometry><map-point><map-coordinates>-75 45</map-coordinates></map-point></map-geometry>' +
          '<map-properties><h4>label</h4></map-properties>' +
          '</map-feature></map-layer>'
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const feature = document.getElementById('feat1') as any;
      return feature.mapml2geojson();
    });
    expect(feat.type).toBe('Feature');
    expect(feat.geometry).toEqual({ type: 'Point', coordinates: [-75, 45] });
    // Non-table properties: strip HTML tags -> `{ prop0: 'label' }`.
    expect(feat.properties).toEqual({ prop0: 'label' });
  });

  test('transform:false emits coordinates verbatim in the source cs (pcrs stays pcrs)', async ({ page }) => {
    const coords = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="pcrs1" label="P" checked>' +
          '<map-feature><map-featurecaption>P</map-featurecaption>' +
          '<map-geometry cs="pcrs"><map-point><map-coordinates>1000000 2000000</map-coordinates></map-point></map-geometry>' +
          '<map-properties>x</map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('pcrs1') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer, { transform: false }).features[0].geometry.coordinates;
    });
    expect(coords).toEqual([1000000, 2000000]);
  });

  test('transform:true (default) reprojects pcrs coordinates to GCRS lon/lat via OSMTILE Web Mercator', async ({ page }) => {
    const coords = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="pcrs2" label="P" checked>' +
          '<map-feature><map-featurecaption>P</map-featurecaption>' +
          // 0,0 in PCRS Web Mercator maps to lon=0, lat=0 in GCRS.
          '<map-geometry cs="pcrs"><map-point><map-coordinates>0 0</map-coordinates></map-point></map-geometry>' +
          '<map-properties>x</map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('pcrs2') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer).features[0].geometry.coordinates;
    });
    expect(coords[0]).toBeCloseTo(0, 6);
    expect(coords[1]).toBeCloseTo(0, 6);
  });

  test('<map-meta name="extent"> becomes the top-level bbox (author-order lon/lat)', async ({ page }) => {
    const bbox = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.insertAdjacentHTML(
        'beforeend',
        '<map-layer id="bb" label="B" checked>' +
          '<map-meta name="extent" content="top-left-longitude=-80, top-left-latitude=50, bottom-right-longitude=-70, bottom-right-latitude=40"></map-meta>' +
          '<map-meta name="cs" content="gcrs"></map-meta>' +
          '<map-feature><map-featurecaption>F</map-featurecaption>' +
          '<map-geometry><map-point><map-coordinates>-75 45</map-coordinates></map-point></map-geometry>' +
          '<map-properties>x</map-properties>' +
          '</map-feature></map-layer>'
      );
      const layer = document.getElementById('bb') as HTMLElement;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer).bbox;
    });
    // top-left is (west=-80, north=50); bottom-right is (east=-70, south=40).
    expect(bbox).toEqual([-80, 50, -70, 40]);
  });

  test('round-trip: M.geojson2mapml(FeatureCollection) then M.mapml2geojson(layer) preserves coordinates + geometry types', async ({ page }) => {
    // Uses the same GeoJSON shape that MapML.js's own round-trip
    // fixtures ship. Confirms our two-directional port is genuinely
    // symmetric (up to the table-formatted-properties quirk).
    const roundTrip = await page.evaluate(() => {
      const fc = {
        type: 'FeatureCollection',
        name: 'RoundTrip',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-75, 45] },
            properties: { name: 'A' }
          },
          {
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: [
                [-75, 45],
                [-74, 46]
              ]
            },
            properties: { name: 'B' }
          }
        ]
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const layer = (window as any).M.geojson2mapml(fc);
      layer.id = 'rt';
      document.querySelector('mapml-viewer')!.appendChild(layer);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as any).M.mapml2geojson(layer);
    });
    expect(roundTrip.type).toBe('FeatureCollection');
    expect(roundTrip.title).toBe('RoundTrip');
    expect(roundTrip.features).toHaveLength(2);
    expect(roundTrip.features[0].geometry).toEqual({ type: 'Point', coordinates: [-75, 45] });
    expect(roundTrip.features[1].geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [-75, 45],
        [-74, 46]
      ]
    });
    // Properties round-trip through the default <table> emitter:
    // geojson2mapml writes {name: 'A'} into a <th>/<td> pair, and
    // mapml2geojson reads it back the same way.
    expect(roundTrip.features[0].properties).toEqual({ name: 'A' });
    expect(roundTrip.features[1].properties).toEqual({ name: 'B' });
  });
});
