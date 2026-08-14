import { test, expect, type Page } from '@playwright/test';

/**
 * Extent-derivation coverage for the multi-CRS envelope shape exposed
 * by `<map-extent>.extent`, `<map-layer>.extent`, and
 * `<mapml-viewer>.extent`. Matches MapML.js's field layout
 * (`topLeft.pcrs.horizontal`, `topLeft.gcrs.vertical`,
 * `topLeft.tilematrix[z]`, `topLeft.tcrs[z]`, `zoom.minZoom`,
 * `zoom.maxZoom`, `projection`) so author code reading these fields is
 * portable between the two implementations.
 *
 * Complements the `<map-meta>`-driven coverage in
 * [smoke.spec.ts](smoke.spec.ts) and the `<map-meta>`-fallback zoom-to
 * in [layer-context-menu.spec.ts](layer-context-menu.spec.ts). Here we
 * focus on `<map-input>`-derived bounds, per-extent fidelity, layer
 * unioning, and the viewer's live-view extent.
 *
 * Fixtures are built in-page to keep the test surface self-contained.
 */

const START_FIXTURE = '/demo/';
/** Half the Web Mercator circumference (meters) \u2014 the projection's PCRS extent. */
const HALF_C = 20037508.342789244;
/** Web Mercator northern/southern latitude limit. */
const WM_LAT = 85.05112878;

async function build(page: Page, viewerHtml: string): Promise<void> {
  await page.goto(START_FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate((html) => {
    document.querySelector('mapml-viewer')?.remove();
    const host = document.createElement('div');
    host.innerHTML = html;
    while (host.firstChild) document.body.appendChild(host.firstChild);
  }, viewerHtml);
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

test.describe('<map-extent>.extent \u2014 envelope shape (MapML.js parity)', () => {
  test('exposes topLeft/bottomRight with pcrs, gcrs, tcrs[], tilematrix[], zoom, projection', async ({
    page
  }) => {
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:500px;height:400px">
        <map-layer label="L" checked>
          <map-extent data-testid="ext" units="OSMTILE" checked>
            <map-input name="lon" type="location" axis="longitude" min="-75" max="-70"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="45" max="50"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const ext = await page
      .locator('[data-testid="ext"]')
      .evaluate((el) => (el as unknown as { extent: unknown }).extent);

    // Field-level shape check, portable with MapML.js.
    expect(ext).toMatchObject({
      projection: 'OSMTILE',
      zoom: { minZoom: expect.any(Number), maxZoom: expect.any(Number) },
      topLeft: {
        pcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) },
        gcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) },
        tcrs: expect.any(Array),
        tilematrix: expect.any(Array)
      },
      bottomRight: {
        pcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) },
        gcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) },
        tcrs: expect.any(Array),
        tilematrix: expect.any(Array)
      }
    });
    const e = ext as {
      topLeft: {
        gcrs: { horizontal: number; vertical: number };
        tcrs: Array<{ horizontal: number; vertical: number }>;
        tilematrix: Array<{ horizontal: number; vertical: number }>;
      };
      bottomRight: { gcrs: { horizontal: number; vertical: number } };
    };
    // GCRS corners match the declared bbox (west, north / east, south).
    expect(e.topLeft.gcrs.horizontal).toBeCloseTo(-75, 6);
    expect(e.topLeft.gcrs.vertical).toBeCloseTo(50, 6);
    expect(e.bottomRight.gcrs.horizontal).toBeCloseTo(-70, 6);
    expect(e.bottomRight.gcrs.vertical).toBeCloseTo(45, 6);
    // OSMTILE has 25 zoom levels.
    expect(e.topLeft.tcrs).toHaveLength(25);
    expect(e.topLeft.tilematrix).toHaveLength(25);
  });

  test('reprojects a TILEMATRIX <map-input> pair to the envelope at the zoom input\u2019s value', async ({
    page
  }) => {
    // At zoom 2 (2^2 = 4 tiles per axis), tiles (1..2) \u00d7 (1..2) span
    // the central quadrant.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="0"
                    style="width:500px;height:400px">
        <map-layer label="L" checked>
          <map-extent data-testid="ext" units="OSMTILE" checked>
            <map-input name="z" type="zoom" min="0" max="19" value="2"></map-input>
            <map-input name="x" type="location" axis="column" units="tilematrix" min="1" max="2"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix" min="1" max="2"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const ext = await page
      .locator('[data-testid="ext"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              topLeft: { pcrs: { horizontal: number; vertical: number } };
              bottomRight: { pcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );

    // Central quadrant: PCRS x from -HALF_C/2 to 0, y from 0 to HALF_C/2.
    // topLeft: west + north; bottomRight: east + south.
    expect(ext.topLeft.pcrs.horizontal).toBeCloseTo(-HALF_C / 2, 3);
    expect(ext.topLeft.pcrs.vertical).toBeCloseTo(HALF_C / 2, 3);
    expect(ext.bottomRight.pcrs.horizontal).toBeCloseTo(0, 3);
    expect(ext.bottomRight.pcrs.vertical).toBeCloseTo(0, 3);
  });

  test('prefers <map-meta name="zoom"> over <map-input type="zoom"> min/max', async ({ page }) => {
    // <map-input type="zoom" min="0" max="19"> is the tile source's
    // native range; <map-meta name="zoom" content="min=5,max=8"> is
    // the display range \u2014 that's what .extent.zoom must report.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="0"
                    style="width:500px;height:400px">
        <map-layer label="L" checked>
          <map-extent data-testid="ext" units="OSMTILE" checked>
            <map-meta name="zoom" content="min=5,max=8"></map-meta>
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="lon" type="location" axis="longitude" min="-1" max="1"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="-1" max="1"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const zoom = await page
      .locator('[data-testid="ext"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: { zoom: { minZoom: number; maxZoom: number } };
          }).extent.zoom
      );
    expect(zoom).toEqual({ minZoom: 5, maxZoom: 8 });
  });

  test('cascades to the parent <map-layer>\u2019s <map-meta name="zoom"> when the extent has none', async ({
    page
  }) => {
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="0"
                    style="width:500px;height:400px">
        <map-layer label="L" checked>
          <map-meta name="zoom" content="min=3,max=3"></map-meta>
          <map-extent data-testid="ext" units="OSMTILE" checked>
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="lon" type="location" axis="longitude" min="-1" max="1"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="-1" max="1"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const zoom = await page
      .locator('[data-testid="ext"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: { zoom: { minZoom: number; maxZoom: number } };
          }).extent.zoom
      );
    expect(zoom).toEqual({ minZoom: 3, maxZoom: 3 });
  });

  test('falls back to the whole projection extent + native zoom range when nothing is declared', async ({
    page
  }) => {
    // Matches MapML.js: `<map-extent>.extent` is never null once
    // connected. Missing bounds/zoom -> projection defaults.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="0"
                    style="width:500px;height:400px">
        <map-layer label="L" checked>
          <map-extent data-testid="ext" units="OSMTILE" checked>
            <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const ext = await page
      .locator('[data-testid="ext"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              projection: string;
              zoom: { minZoom: number; maxZoom: number };
              topLeft: {
                gcrs: { horizontal: number; vertical: number };
                pcrs: { horizontal: number; vertical: number };
              };
              bottomRight: { pcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );

    expect(ext.projection).toBe('OSMTILE');
    // Whole world in PCRS.
    expect(ext.topLeft.pcrs.horizontal).toBeCloseTo(-HALF_C, 3);
    expect(ext.topLeft.pcrs.vertical).toBeCloseTo(HALF_C, 3);
    expect(ext.bottomRight.pcrs.horizontal).toBeCloseTo(HALF_C, 3);
    expect(ext.bottomRight.pcrs.vertical).toBeCloseTo(-HALF_C, 3);
    // Whole world in GCRS.
    expect(ext.topLeft.gcrs.horizontal).toBeCloseTo(-180, 6);
    expect(ext.topLeft.gcrs.vertical).toBeCloseTo(WM_LAT, 6);
    // Native OSMTILE zoom range.
    expect(ext.zoom).toEqual({ minZoom: 0, maxZoom: 24 });
  });
});

test.describe('<map-layer>.extent \u2014 envelope shape (MapML.js parity)', () => {
  test('unions the PCRS bounds and zoom ranges of its child <map-extent>s', async ({ page }) => {
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:500px;height:400px">
        <map-layer data-testid="lyr" label="L" checked>
          <map-extent units="OSMTILE" checked>
            <map-meta name="zoom" content="min=3,max=6"></map-meta>
            <map-input name="lon" type="location" axis="longitude" min="-10" max="0"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="40" max="50"></map-input>
          </map-extent>
          <map-extent units="OSMTILE" checked>
            <map-meta name="zoom" content="min=5,max=8"></map-meta>
            <map-input name="lon" type="location" axis="longitude" min="5" max="15"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="45" max="55"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const ext = await page
      .locator('[data-testid="lyr"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              projection: string;
              zoom: { minZoom: number; maxZoom: number };
              topLeft: { gcrs: { horizontal: number; vertical: number } };
              bottomRight: { gcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );

    // GCRS union: SW (-10, 40), NE (15, 55).
    expect(ext.topLeft.gcrs.horizontal).toBeCloseTo(-10, 6);
    expect(ext.topLeft.gcrs.vertical).toBeCloseTo(55, 6);
    expect(ext.bottomRight.gcrs.horizontal).toBeCloseTo(15, 6);
    expect(ext.bottomRight.gcrs.vertical).toBeCloseTo(40, 6);
    // Zoom union: [3, 8].
    expect(ext.zoom).toEqual({ minZoom: 3, maxZoom: 8 });
    expect(ext.projection).toBe('OSMTILE');
  });

  test('falls back to own <map-meta name="extent"> when no extent contributes bounds', async ({
    page
  }) => {
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:500px;height:400px">
        <map-layer data-testid="lyr" label="L" checked>
          <map-meta name="extent" content="top-left-longitude=-11,top-left-latitude=61,bottom-right-longitude=3,bottom-right-latitude=49"></map-meta>
          <map-meta name="zoom" content="min=4,max=4"></map-meta>
          <map-extent units="OSMTILE" checked>
            <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const ext = await page
      .locator('[data-testid="lyr"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              zoom: { minZoom: number; maxZoom: number };
              topLeft: { gcrs: { horizontal: number; vertical: number } };
              bottomRight: { gcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );

    // Layer's own <map-meta name="extent"> drives the bbox.
    expect(ext.topLeft.gcrs.horizontal).toBeCloseTo(-11, 6);
    expect(ext.topLeft.gcrs.vertical).toBeCloseTo(61, 6);
    expect(ext.bottomRight.gcrs.horizontal).toBeCloseTo(3, 6);
    expect(ext.bottomRight.gcrs.vertical).toBeCloseTo(49, 6);
    // Zoom cascades: extent has no zoom meta / input min/max, so it
    // picks up the parent layer's meta \u2014 4..4.
    expect(ext.zoom).toEqual({ minZoom: 4, maxZoom: 4 });
  });

  test('updates when a <map-extent> is added and reverts to the whole projection extent when it is removed', async ({
    page
  }) => {
    // Ports the dynamic half of MapML.js's map-extent.test.js tests
    // "An empty layer's extent equals projection extent + it updates
    // once content is added" and "map-extent.extent set by map-meta
    // and/or map-inputs". An empty layer reports the whole projection
    // extent; adding a bounded <map-extent> narrows the layer's
    // envelope to that extent; removing it reverts to the projection
    // extent.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:500px;height:400px">
        <map-layer data-testid="lyr" label="Empty" checked></map-layer>
      </mapml-viewer>
      `
    );

    const lyr = page.locator('[data-testid="lyr"]');
    const readEnvelope = (): Promise<{
      topLeft: { pcrs: { horizontal: number; vertical: number } };
      bottomRight: { pcrs: { horizontal: number; vertical: number } };
      zoom: { minZoom: number; maxZoom: number };
    }> =>
      lyr.evaluate((el) => (el as unknown as { extent: unknown }).extent as never);

    // Empty layer → whole projection extent + native OSMTILE zoom range.
    const empty = await readEnvelope();
    expect(empty.topLeft.pcrs.horizontal).toBeCloseTo(-HALF_C, 3);
    expect(empty.topLeft.pcrs.vertical).toBeCloseTo(HALF_C, 3);
    expect(empty.bottomRight.pcrs.horizontal).toBeCloseTo(HALF_C, 3);
    expect(empty.bottomRight.pcrs.vertical).toBeCloseTo(-HALF_C, 3);
    expect(empty.zoom).toEqual({ minZoom: 0, maxZoom: 24 });

    // Add a bounded <map-extent> (via <map-input> min/max + zoom meta).
    await lyr.evaluate((el) => {
      el.insertAdjacentHTML(
        'beforeend',
        `<map-extent units="OSMTILE" checked>
           <map-meta name="zoom" content="min=3,max=6"></map-meta>
           <map-input name="lon" type="location" axis="longitude" min="-10" max="0"></map-input>
           <map-input name="lat" type="location" axis="latitude" min="40" max="50"></map-input>
         </map-extent>`
      );
    });

    // Layer envelope now equals the added extent (narrower than world),
    // and the zoom range is the extent's declared 3..6.
    await expect
      .poll(async () => (await readEnvelope()).zoom)
      .toEqual({ minZoom: 3, maxZoom: 6 });
    const withExtent = await readEnvelope();
    expect(withExtent.topLeft.pcrs.horizontal).toBeGreaterThan(-HALF_C);
    expect(withExtent.bottomRight.pcrs.horizontal).toBeLessThan(HALF_C);

    // Remove the extent → layer reverts to the whole projection extent.
    await lyr.evaluate((el) => el.querySelector('map-extent')?.remove());

    await expect
      .poll(async () => (await readEnvelope()).zoom)
      .toEqual({ minZoom: 0, maxZoom: 24 });
    const reverted = await readEnvelope();
    expect(reverted.topLeft.pcrs.horizontal).toBeCloseTo(-HALF_C, 3);
    expect(reverted.bottomRight.pcrs.horizontal).toBeCloseTo(HALF_C, 3);
  });
});

test.describe('<mapml-viewer>.extent \u2014 envelope shape (MapML.js parity)', () => {
  test('emits an envelope reflecting the current map view', async ({ page }) => {
    await build(
      page,
      `
      <mapml-viewer data-testid="v" controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="A" checked>
          <map-meta name="zoom" content="min=3,max=6"></map-meta>
        </map-layer>
        <map-layer label="B" checked>
          <map-meta name="zoom" content="min=5,max=10"></map-meta>
        </map-layer>
      </mapml-viewer>
      `
    );

    await page.locator('[data-testid="v"]').evaluate(async (el) => {
      await (el as unknown as { whenReady(): Promise<void> }).whenReady();
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });

    const ext = await page
      .locator('[data-testid="v"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              projection: string;
              zoom: { minZoom: number; maxZoom: number };
              topLeft: {
                gcrs: { horizontal: number; vertical: number };
                pcrs: { horizontal: number; vertical: number };
                tcrs: Array<{ horizontal: number; vertical: number }>;
                tilematrix: Array<{ horizontal: number; vertical: number }>;
              };
              bottomRight: {
                gcrs: { horizontal: number; vertical: number };
                pcrs: { horizontal: number; vertical: number };
              };
            };
          }).extent
      );

    expect(ext.projection).toBe('OSMTILE');
    // Zoom aggregated across layers (no viewer-level meta \u2192
    // aggregation path).
    expect(ext.zoom).toEqual({ minZoom: 3, maxZoom: 10 });
    // Envelope has 25 zoom-level entries per array (OSMTILE).
    expect(ext.topLeft.tcrs).toHaveLength(25);
    expect(ext.topLeft.tilematrix).toHaveLength(25);
    // Bbox spans (0, 0) at zoom 2 with the given viewport; only
    // sanity-check symmetry.
    expect(ext.topLeft.gcrs.horizontal).toBeLessThan(0);
    expect(ext.bottomRight.gcrs.horizontal).toBeGreaterThan(0);
    expect(ext.topLeft.gcrs.vertical).toBeGreaterThan(0);
    expect(ext.bottomRight.gcrs.vertical).toBeLessThan(0);
  });

  test('viewer-level <map-meta name="zoom"> pins the envelope\u2019s zoom range', async ({
    page
  }) => {
    // With a viewer-level <map-meta name="zoom">, the renderer's
    // min/max is authoritative (matches MapML.js's behaviour when the
    // map itself has zoom bounds set).
    await build(
      page,
      `
      <mapml-viewer data-testid="v" controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-meta name="zoom" content="min=2,max=7"></map-meta>
        <map-layer label="A" checked>
          <map-meta name="zoom" content="min=3,max=6"></map-meta>
        </map-layer>
      </mapml-viewer>
      `
    );

    const zoom = await page
      .locator('[data-testid="v"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: { zoom: { minZoom: number; maxZoom: number } };
          }).extent.zoom
      );
    expect(zoom).toEqual({ minZoom: 2, maxZoom: 7 });
  });
});

test.describe('<map-extent>.zoomTo() fidelity', () => {
  test('uses the extent\u2019s own <map-input>-derived bounds, distinct from a differing layer <map-meta name="extent">', async ({
    page
  }) => {
    // The layer declares a broad UK bbox via <map-meta>; the child
    // extent declares an Ireland-ish bbox via <map-input>s and a
    // per-extent zoom meta of 5. Zooming to the extent should land on
    // the extent's bbox / zoom, NOT the layer's.
    await build(
      page,
      `
      <mapml-viewer data-testid="v" controls lat="0" lon="0" zoom="0"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-meta name="extent" content="top-left-longitude=-11,top-left-latitude=61,bottom-right-longitude=3,bottom-right-latitude=49"></map-meta>
          <map-meta name="zoom" content="min=3,max=3"></map-meta>
          <map-extent data-testid="ext" units="OSMTILE" checked>
            <map-meta name="zoom" content="min=5,max=5"></map-meta>
            <map-input name="lon" type="location" axis="longitude" min="-11" max="-5"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="51" max="55"></map-input>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    await page
      .locator('[data-testid="ext"]')
      .evaluate((el) => (el as unknown as { zoomTo(): void }).zoomTo());

    const after = await page
      .locator('[data-testid="v"]')
      .evaluate((el) => {
        const map = (el as unknown as {
          renderer: {
            map: { getZoom(): number; getCenter(): { lng: number; lat: number } };
          };
        }).renderer.map;
        return { zoom: map.getZoom(), center: map.getCenter() };
      });

    expect(after.zoom).toBeCloseTo(5, 5);
    expect(after.center.lng).toBeGreaterThan(-11);
    expect(after.center.lng).toBeLessThan(-5);
    expect(after.center.lat).toBeGreaterThan(51);
    expect(after.center.lat).toBeLessThan(55);
  });
});

test.describe('<map-link>.extent \u2014 envelope shape (MapML.js parity)', () => {
  test('returns null for tref-less links (rel="license", rel="self", \u2026)', async ({
    page
  }) => {
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-link data-testid="lic" rel="license"
                    href="https://example.org/" title="Example"></map-link>
          <map-extent units="OSMTILE" checked></map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );
    const ext = await page
      .locator('[data-testid="lic"]')
      .evaluate((el) => (el as unknown as { extent: unknown }).extent);
    expect(ext).toBeNull();
  });

  test('returns null when the link isn\u2019t inside a <map-extent>', async ({ page }) => {
    // A tref-bearing <map-link> outside a <map-extent> has no CRS
    // context. MapML.js's `getBounds` returns undefined in that case;
    // our port returns null.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-link data-testid="orphan" rel="tile"
                    tref="https://example.org/{z}/{x}/{y}.png"></map-link>
        </map-layer>
      </mapml-viewer>
      `
    );
    const ext = await page
      .locator('[data-testid="orphan"]')
      .evaluate((el) => (el as unknown as { extent: unknown }).extent);
    expect(ext).toBeNull();
  });

  test('derives bounds from the *referenced* subset of the parent extent\u2019s inputs', async ({
    page
  }) => {
    // The extent exposes five inputs; the tile link's tref references
    // only z/x/y (which lack min/max) while the features link's tref
    // references lon/lat (which have their own min/max, distinct from
    // the extent's <map-meta name="extent">). The link's .extent
    // should reflect the *referenced* input set:
    //   - tile link: no bounds derivable from z/x/y (no min/max) \u2192
    //     falls back to the extent's <map-meta name="extent">.
    //   - features link: bounds from lon/lat's own min/max, ignoring
    //     the meta.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-extent units="OSMTILE" checked>
            <map-meta name="extent" content="top-left-longitude=-40,top-left-latitude=40,bottom-right-longitude=-30,bottom-right-latitude=30"></map-meta>
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
            <map-input name="lon" type="location" axis="longitude" min="-11" max="-5"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="51" max="55"></map-input>
            <map-link data-testid="tile-link" rel="tile"
                      type="image/png"
                      tref="https://example.org/{z}/{x}/{y}.png"></map-link>
            <map-link data-testid="features-link" rel="features"
                      tref="https://example.org/features?lon={lon}&lat={lat}"></map-link>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    // Tile link: no min/max on referenced inputs \u2192 fall back to
    // the extent's <map-meta name="extent">.
    const tile = await page
      .locator('[data-testid="tile-link"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              topLeft: { gcrs: { horizontal: number; vertical: number } };
              bottomRight: { gcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );
    expect(tile.topLeft.gcrs.horizontal).toBeCloseTo(-40, 6);
    expect(tile.topLeft.gcrs.vertical).toBeCloseTo(40, 6);
    expect(tile.bottomRight.gcrs.horizontal).toBeCloseTo(-30, 6);
    expect(tile.bottomRight.gcrs.vertical).toBeCloseTo(30, 6);

    // Features link: referenced GCRS inputs give a distinct, more
    // specific bbox (won\u2019t match the extent-meta bbox).
    const feat = await page
      .locator('[data-testid="features-link"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              topLeft: { gcrs: { horizontal: number; vertical: number } };
              bottomRight: { gcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );
    expect(feat.topLeft.gcrs.horizontal).toBeCloseTo(-11, 6);
    expect(feat.topLeft.gcrs.vertical).toBeCloseTo(55, 6);
    expect(feat.bottomRight.gcrs.horizontal).toBeCloseTo(-5, 6);
    expect(feat.bottomRight.gcrs.vertical).toBeCloseTo(51, 6);
  });

  test('cascades bounds through parent extent meta \u2192 parent layer meta \u2192 whole projection', async ({
    page
  }) => {
    // No min/max on inputs anywhere, no extent-meta \u2014 the link
    // should adopt the parent layer's <map-meta name="extent">.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-meta name="extent" content="top-left-longitude=-11,top-left-latitude=61,bottom-right-longitude=3,bottom-right-latitude=49"></map-meta>
          <map-extent units="OSMTILE" checked>
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
            <map-link data-testid="tile" rel="tile"
                      type="image/png"
                      tref="https://example.org/{z}/{x}/{y}.png"></map-link>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );
    const bbox = await page
      .locator('[data-testid="tile"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: {
              topLeft: { gcrs: { horizontal: number; vertical: number } };
              bottomRight: { gcrs: { horizontal: number; vertical: number } };
            };
          }).extent
      );
    expect(bbox.topLeft.gcrs.horizontal).toBeCloseTo(-11, 6);
    expect(bbox.topLeft.gcrs.vertical).toBeCloseTo(61, 6);
    expect(bbox.bottomRight.gcrs.horizontal).toBeCloseTo(3, 6);
    expect(bbox.bottomRight.gcrs.vertical).toBeCloseTo(49, 6);
  });

  test('zoom fallback: extent meta \u2192 layer meta \u2192 referenced <map-input type="zoom">', async ({
    page
  }) => {
    // Three cases in one viewer, three sibling tile links.
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-meta name="zoom" content="min=1,max=9"></map-meta>
          <map-extent data-testid="a" units="OSMTILE" checked>
            <map-meta name="zoom" content="min=5,max=8"></map-meta>
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
            <map-link data-testid="a-link" rel="tile" type="image/png"
                      tref="https://a/{z}/{x}/{y}.png"></map-link>
          </map-extent>
          <map-extent data-testid="b" units="OSMTILE" checked>
            <!-- no extent-level zoom meta \u2192 falls back to layer meta -->
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
            <map-link data-testid="b-link" rel="tile" type="image/png"
                      tref="https://b/{z}/{x}/{y}.png"></map-link>
          </map-extent>
        </map-layer>
        <map-layer label="Bare" checked>
          <!-- no meta at any level \u2192 referenced zoom input min/max wins -->
          <map-extent units="OSMTILE" checked>
            <map-input name="z" type="zoom" min="3" max="7"></map-input>
            <map-input name="x" type="location" axis="column" units="tilematrix"></map-input>
            <map-input name="y" type="location" axis="row" units="tilematrix"></map-input>
            <map-link data-testid="c-link" rel="tile" type="image/png"
                      tref="https://c/{z}/{x}/{y}.png"></map-link>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    const zA = await page
      .locator('[data-testid="a-link"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: { zoom: { minZoom: number; maxZoom: number } };
          }).extent.zoom
      );
    expect(zA).toEqual({ minZoom: 5, maxZoom: 8 });

    const zB = await page
      .locator('[data-testid="b-link"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: { zoom: { minZoom: number; maxZoom: number } };
          }).extent.zoom
      );
    expect(zB).toEqual({ minZoom: 1, maxZoom: 9 });

    const zC = await page
      .locator('[data-testid="c-link"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            extent: { zoom: { minZoom: number; maxZoom: number } };
          }).extent.zoom
      );
    expect(zC).toEqual({ minZoom: 3, maxZoom: 7 });
  });

  test('emits the full envelope shape (topLeft/bottomRight \u00d7 pcrs/gcrs/tcrs[]/tilematrix[], zoom, projection)', async ({
    page
  }) => {
    await build(
      page,
      `
      <mapml-viewer controls lat="0" lon="0" zoom="0"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-extent units="OSMTILE" checked>
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="lon" type="location" axis="longitude" min="-75" max="-70"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="45" max="50"></map-input>
            <map-link data-testid="tile" rel="tile" type="image/png"
                      tref="https://a/{z}/{lon}/{lat}.png"></map-link>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );
    const ext = await page
      .locator('[data-testid="tile"]')
      .evaluate((el) => (el as unknown as { extent: unknown }).extent);
    expect(ext).toMatchObject({
      projection: 'OSMTILE',
      zoom: { minZoom: expect.any(Number), maxZoom: expect.any(Number) },
      topLeft: {
        pcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) },
        gcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) },
        tcrs: expect.any(Array),
        tilematrix: expect.any(Array)
      },
      bottomRight: {
        pcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) },
        gcrs: { horizontal: expect.any(Number), vertical: expect.any(Number) }
      }
    });
    const e = ext as {
      topLeft: {
        gcrs: { horizontal: number; vertical: number };
        tcrs: unknown[];
        tilematrix: unknown[];
      };
    };
    expect(e.topLeft.gcrs.horizontal).toBeCloseTo(-75, 6);
    expect(e.topLeft.gcrs.vertical).toBeCloseTo(50, 6);
    expect(e.topLeft.tcrs).toHaveLength(25);
    expect(e.topLeft.tilematrix).toHaveLength(25);
  });
});

test.describe('<map-link>.zoomTo()', () => {
  test('fits the map to the link\u2019s bounds within its declared zoom range', async ({ page }) => {
    // Link references lon/lat inputs pinned to an Ireland-ish bbox
    // (\u2248 6\u00b0\u00d74\u00b0). Its extent-meta zoom range is 5..7. Calling
    // `zoomTo()` should fit that bbox and clamp the zoom to <=7,
    // bumped up to >=5 if fitBounds naturally lands below.
    await build(
      page,
      `
      <mapml-viewer data-testid="v" controls lat="0" lon="0" zoom="0"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-extent units="OSMTILE" checked>
            <map-meta name="zoom" content="min=5,max=7"></map-meta>
            <map-input name="z" type="zoom" min="0" max="19"></map-input>
            <map-input name="lon" type="location" axis="longitude" min="-11" max="-5"></map-input>
            <map-input name="lat" type="location" axis="latitude" min="51" max="55"></map-input>
            <map-link data-testid="tile" rel="tile" type="image/png"
                      tref="https://example.org/{z}/{lon}/{lat}.png"></map-link>
          </map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );

    await page
      .locator('[data-testid="tile"]')
      .evaluate((el) => (el as unknown as { zoomTo(): void }).zoomTo());

    const after = await page
      .locator('[data-testid="v"]')
      .evaluate((el) => {
        const map = (el as unknown as {
          renderer: {
            map: { getZoom(): number; getCenter(): { lng: number; lat: number } };
          };
        }).renderer.map;
        return { zoom: map.getZoom(), center: map.getCenter() };
      });

    // Zoom lands inside the declared range.
    expect(after.zoom).toBeGreaterThanOrEqual(5);
    expect(after.zoom).toBeLessThanOrEqual(7);
    // Centre is inside the Ireland-ish bbox.
    expect(after.center.lng).toBeGreaterThan(-11);
    expect(after.center.lng).toBeLessThan(-5);
    expect(after.center.lat).toBeGreaterThan(51);
    expect(after.center.lat).toBeLessThan(55);
  });

  test('is a no-op for tref-less links (rel="license", \u2026)', async ({ page }) => {
    await build(
      page,
      `
      <mapml-viewer data-testid="v" controls lat="10" lon="20" zoom="2"
                    style="width:400px;height:300px">
        <map-layer label="L" checked>
          <map-link data-testid="lic" rel="license"
                    href="https://example.org/" title="Example"></map-link>
          <map-extent units="OSMTILE" checked></map-extent>
        </map-layer>
      </mapml-viewer>
      `
    );
    const before = await page
      .locator('[data-testid="v"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            renderer: {
              map: { getZoom(): number; getCenter(): { lng: number; lat: number } };
            };
          }).renderer.map.getCenter()
      );

    await page
      .locator('[data-testid="lic"]')
      .evaluate((el) => (el as unknown as { zoomTo(): void }).zoomTo());

    const after = await page
      .locator('[data-testid="v"]')
      .evaluate(
        (el) =>
          (el as unknown as {
            renderer: {
              map: { getZoom(): number; getCenter(): { lng: number; lat: number } };
            };
          }).renderer.map.getCenter()
      );
    // No pan: the link had no tref, so zoomTo returned early.
    expect(after.lng).toBeCloseTo(before.lng, 6);
    expect(after.lat).toBeCloseTo(before.lat, 6);
  });
});

/**
 * OSMTILE port of MapML.js's `test/e2e/core/axisInferring.test.js`.
 *
 * Upstream fixture is CBMTILE-only (four `<map-layer>`s under
 * `<map is="web-map" projection="CBMTILE">`, one per CS). MapLibre GL
 * JS renders Web Mercator only, and proj4 alone cannot change that,
 * so the CBMTILE literal is out of scope for v1. The *behavioural
 * intent* of the upstream file \u2014 (a) `<map-meta name="extent">`
 * content is decoded correctly in each of the four MapML coordinate
 * systems (TILEMATRIX / TCRS / PCRS / GCRS), and (b) direct-child
 * `<map-feature>` bounds union with the meta bounds to form
 * `<map-layer>.extent` \u2014 is fully portable and is covered below at
 * OSMTILE.
 *
 * The two feature-bearing layers use a rectangular GCRS polygon
 * whose bbox lies south-and-east of the meta's declared top-left,
 * so meta wins the top-left of the union and the feature wins the
 * bottom-right. Expected PCRS values are computed in-test from the
 * OSMTILE forward projection so the assertions survive any future
 * precision tweak to {@link osmtileGcrsToPcrs}.
 */
test.describe(
  '<map-layer>.extent \u2014 <map-meta name="extent"> CS inference + feature bbox union',
  () => {
    /** OSMTILE Web Mercator forward. Mirrors `osmtileGcrsToPcrs` in [src/core/crs.ts](../src/core/crs.ts). */
    const pcrsFromGcrs = (lon: number, lat: number): [number, number] => {
      const HALF_C = 20037508.342789244;
      const R = 6378137;
      const x = (lon * HALF_C) / 180;
      const y = Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * R;
      return [x, y];
    };

    test('TILEMATRIX \u2014 <map-meta cs=tilematrix top-left-column|row zoom=N> populates topLeft/bottomRight.tilematrix[N]', async ({
      page
    }) => {
      // 8\u00d78 grid at z=3; tile (1,2) to (6,7) is a 5-tile-wide, 5-tile-tall
      // region strictly interior to the projection.
      await build(
        page,
        `
        <mapml-viewer controls lat="0" lon="0" zoom="2"
                      style="width:500px;height:400px">
          <map-layer data-testid="lyr" label="TILEMATRIX" checked>
            <map-meta name="extent" content="zoom=3,top-left-column=1,top-left-row=2,bottom-right-column=6,bottom-right-row=7"></map-meta>
          </map-layer>
        </mapml-viewer>
        `
      );

      const ext = await page
        .locator('[data-testid="lyr"]')
        .evaluate(
          (el) =>
            (el as unknown as {
              extent: {
                topLeft: { tilematrix: { horizontal: number; vertical: number }[] };
                bottomRight: {
                  tilematrix: { horizontal: number; vertical: number }[];
                };
              };
            }).extent
        );

      expect(ext.topLeft.tilematrix[3]).toEqual({ horizontal: 1, vertical: 2 });
      expect(ext.bottomRight.tilematrix[3]).toEqual({ horizontal: 6, vertical: 7 });
    });

    test('TCRS \u2014 <map-meta cs=tcrs top-left-x|y zoom=N> populates topLeft/bottomRight.tcrs[N]', async ({
      page
    }) => {
      // At z=3 the world is 8\u00d78 tiles = 2048\u00d72048 pixels. Rectangle
      // (256,512)\u2013(1536,1792) is one-tile-wide inset from each side.
      await build(
        page,
        `
        <mapml-viewer controls lat="0" lon="0" zoom="2"
                      style="width:500px;height:400px">
          <map-layer data-testid="lyr" label="TCRS" checked>
            <map-meta name="extent" content="zoom=3,top-left-x=256,top-left-y=512,bottom-right-x=1536,bottom-right-y=1792"></map-meta>
          </map-layer>
        </mapml-viewer>
        `
      );

      const ext = await page
        .locator('[data-testid="lyr"]')
        .evaluate(
          (el) =>
            (el as unknown as {
              extent: {
                topLeft: { tcrs: { horizontal: number; vertical: number }[] };
                bottomRight: {
                  tcrs: { horizontal: number; vertical: number }[];
                };
              };
            }).extent
        );

      expect(ext.topLeft.tcrs[3]!.horizontal).toBeCloseTo(256, 6);
      expect(ext.topLeft.tcrs[3]!.vertical).toBeCloseTo(512, 6);
      expect(ext.bottomRight.tcrs[3]!.horizontal).toBeCloseTo(1536, 6);
      expect(ext.bottomRight.tcrs[3]!.vertical).toBeCloseTo(1792, 6);
    });

    test('PCRS \u2014 <map-meta cs=pcrs> top-left honoured, <map-feature> contributes bottom-right', async ({
      page
    }) => {
      // Meta: TL=(-13000000, 5000000), BR=(-12500000, 4500000) \u2014 a small
      // NW-corner rectangle. Feature: GCRS rectangle lon \u2208 [-115, -109],
      // lat \u2208 [31, 37] \u2014 sits south-and-east of the meta so the union's
      // TL = meta TL, BR = feature's SE PCRS corner.
      await build(
        page,
        `
        <mapml-viewer controls lat="0" lon="0" zoom="2"
                      style="width:500px;height:400px">
          <map-layer data-testid="lyr" label="PCRS" checked>
            <map-meta name="extent" content="top-left-easting=-13000000,top-left-northing=5000000,bottom-right-easting=-12500000,bottom-right-northing=4500000"></map-meta>
            <map-feature>
              <map-geometry cs="gcrs">
                <map-polygon>
                  <map-coordinates>-115 37 -109 37 -109 31 -115 31 -115 37</map-coordinates>
                </map-polygon>
              </map-geometry>
            </map-feature>
          </map-layer>
        </mapml-viewer>
        `
      );

      const ext = await page
        .locator('[data-testid="lyr"]')
        .evaluate(
          (el) =>
            (el as unknown as {
              extent: {
                topLeft: { pcrs: { horizontal: number; vertical: number } };
                bottomRight: { pcrs: { horizontal: number; vertical: number } };
              };
            }).extent
        );

      // Meta wins top-left: exact easting/northing round-trip.
      expect(ext.topLeft.pcrs.horizontal).toBeCloseTo(-13000000, 6);
      expect(ext.topLeft.pcrs.vertical).toBeCloseTo(5000000, 6);
      // Feature wins bottom-right: SE corner of the GCRS rectangle
      // (max lon, min lat) projected to PCRS.
      const [brX, brY] = pcrsFromGcrs(-109, 31);
      expect(ext.bottomRight.pcrs.horizontal).toBeCloseTo(brX, 3);
      expect(ext.bottomRight.pcrs.vertical).toBeCloseTo(brY, 3);
    });

    test('GCRS \u2014 <map-meta cs=gcrs> top-left honoured, <map-feature> contributes bottom-right', async ({
      page
    }) => {
      // Meta: TL=(-120, 53), BR=(-113, 49). Feature: same rectangle as
      // the PCRS test, lon \u2208 [-115, -109], lat \u2208 [31, 37].
      await build(
        page,
        `
        <mapml-viewer controls lat="0" lon="0" zoom="2"
                      style="width:500px;height:400px">
          <map-layer data-testid="lyr" label="GCRS" checked>
            <map-meta name="extent" content="top-left-longitude=-120,top-left-latitude=53,bottom-right-longitude=-113,bottom-right-latitude=49"></map-meta>
            <map-feature>
              <map-geometry cs="gcrs">
                <map-polygon>
                  <map-coordinates>-115 37 -109 37 -109 31 -115 31 -115 37</map-coordinates>
                </map-polygon>
              </map-geometry>
            </map-feature>
          </map-layer>
        </mapml-viewer>
        `
      );

      const ext = await page
        .locator('[data-testid="lyr"]')
        .evaluate(
          (el) =>
            (el as unknown as {
              extent: {
                topLeft: { gcrs: { horizontal: number; vertical: number } };
                bottomRight: { gcrs: { horizontal: number; vertical: number } };
              };
            }).extent
        );

      // Meta wins top-left (west-most lon, north-most lat).
      expect(ext.topLeft.gcrs.horizontal).toBeCloseTo(-120, 6);
      expect(ext.topLeft.gcrs.vertical).toBeCloseTo(53, 6);
      // Feature wins bottom-right (east-most lon, south-most lat).
      expect(ext.bottomRight.gcrs.horizontal).toBeCloseTo(-109, 6);
      expect(ext.bottomRight.gcrs.vertical).toBeCloseTo(31, 6);
    });
  }
);
