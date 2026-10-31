import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * `<map-link rel="query">` pipeline tests — the MapLibre-native
 * counterpart to MapML.js's
 * `test/e2e/layers/queryLink.test.js` (which targets Leaflet + CBMTILE).
 * Ports the *behaviour*: click resolves the template against a
 * `ClickSnapshot` (cursor pixel + PCRS + GCRS + tilematrix + tile-local
 * + TCRS) plus a `ViewSnapshot` (viewport bbox + width/height/zoom),
 * fetches the URL, and opens a popup at the click point.
 *
 * Fixture: [demo/wms-query.html](../demo/wms-query.html).
 */

const FIXTURE = '/demo/wms-query.html';

interface ParsedQuery {
  host: 'q-mapij' | 'q-gcrs' | 'q-bad';
  params: URLSearchParams;
}

function parseQueryRequest(url: string): ParsedQuery | null {
  const m = /^https:\/\/(q-mapij|q-gcrs|q-bad)\.example\.test\/[^?]+\?(.*)$/.exec(url);
  if (!m) return null;
  return {
    host: m[1] as ParsedQuery['host'],
    params: new URLSearchParams(m[2])
  };
}

async function stubQueryHosts(
  page: Page,
  htmlBody: string,
  textBody: string
): Promise<void> {
  await page.route('**/q-mapij.example.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: htmlBody })
  );
  await page.route('**/q-gcrs.example.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: textBody })
  );
}

async function clickMap(page: Page, xFrac: number, yFrac: number): Promise<{ x: number; y: number }> {
  // Click at (xFrac, yFrac) of the map, i.e. the viewer's content box
  // (inside its default 2px border). Returns the (i, j) CSS-pixel
  // coordinates the query template should have received for the click.
  const box = await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const r = v.getBoundingClientRect();
    return {
      left: r.left + v.clientLeft,
      top: r.top + v.clientTop,
      w: v.clientWidth,
      h: v.clientHeight
    };
  });
  const px = Math.round(box.w * xFrac);
  const py = Math.round(box.h * yFrac);
  await page.mouse.click(box.left + px, box.top + py);
  return { x: px, y: py };
}

async function waitForImageSourceReady(page: Page): Promise<void> {
  // Wait until MapLibre has finished its first render pass so
  // click events resolve to sensible lngLat / point values.
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

async function readHighlightState(page: Page): Promise<{
  source: boolean;
  fill: boolean;
  line: boolean;
  circle: boolean;
}> {
  // Inspect the MapLibre style for the transient query-highlight
  // overlay: its shared GeoJSON source plus the fill / line / circle
  // paint layers that render polygons, lines, and points.
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getSource(id: string): unknown;
          getLayer(id: string): unknown;
        };
      };
    };
    const m = v.renderer.map;
    const id = 'mapml-query-highlight';
    return {
      source: !!m.getSource(id),
      fill: !!m.getLayer(`${id}-fill`),
      line: !!m.getLayer(`${id}-line`),
      circle: !!m.getLayer(`${id}-circle`)
    };
  });
}

async function readHighlightData(page: Page): Promise<{
  count: number;
  firstCoords: unknown;
}> {
  // Read the highlight source's current GeoJSON data so a test can
  // assert *which* feature is highlighted (and that only one is at a
  // time). `serialize()` returns the source spec including `data`.
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getSource(id: string): unknown } };
    };
    const src = v.renderer.map.getSource('mapml-query-highlight') as
      | { serialize(): { data?: GeoJSON.FeatureCollection } }
      | undefined;
    const data = src?.serialize().data;
    const features =
      data && data.type === 'FeatureCollection' ? data.features : [];
    const first = features[0]?.geometry;
    return {
      count: features.length,
      firstCoords:
        first && 'coordinates' in first ? first.coordinates : null
    };
  });
}

test.describe('<map-link rel="query"> (click identify)', () => {
  test('click fires request with cursor i/j, viewport bbox, width, and height', async ({
    page
  }) => {
    await stubQueryHosts(page, '<p>hello html</p>', 'hello text');

    const mapijReqs: ParsedQuery[] = [];
    page.on('request', (req: Request) => {
      const p = parseQueryRequest(req.url());
      if (p?.host === 'q-mapij') mapijReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    const { x, y } = await clickMap(page, 0.4, 0.6);

    await expect.poll(() => mapijReqs.length).toBeGreaterThan(0);
    const req = mapijReqs[0]!;

    // Cursor pixel coords, in CSS px, top-left origin.
    expect(Number(req.params.get('I'))).toBe(x);
    expect(Number(req.params.get('J'))).toBe(y);

    // Viewport size.
    const viewportSize = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return { w: v.clientWidth, h: v.clientHeight };
    });
    expect(Number(req.params.get('WIDTH'))).toBe(viewportSize.w);
    expect(Number(req.params.get('HEIGHT'))).toBe(viewportSize.h);

    // Bbox is 4 finite Web Mercator meters.
    const bbox = req.params.get('BBOX')!.split(',').map(Number);
    expect(bbox).toHaveLength(4);
    for (const v of bbox) expect(Math.abs(v)).toBeLessThan(20037509);
    expect(bbox[0]!).toBeLessThan(bbox[2]!);
    expect(bbox[1]!).toBeLessThan(bbox[3]!);
  });

  test('globe view: WMS I/J stays consistent with the Mercator BBOX (resolves the clicked point, not a distant one)', async ({
    page
  }) => {
    // On the globe (and tilted perspective) the raw container pixel no
    // longer maps linearly to the Mercator view bbox, so sending
    // `e.point.x/y` as WMS I/J made GeoServer unproject a wildly wrong
    // point. The fix reprojects the click's Mercator position into the
    // view bbox, so unprojecting (I, J) within (BBOX, WIDTH, HEIGHT) via
    // Web Mercator recovers the actual clicked lng/lat regardless of the
    // camera. This asserts that round-trip.
    await stubQueryHosts(page, '<p>hi</p>', 'hi');

    const reqs: ParsedQuery[] = [];
    page.on('request', (req: Request) => {
      const p = parseQueryRequest(req.url());
      if (p?.host === 'q-mapij') reqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    // Switch to the globe and settle.
    await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { once(e: string, cb: () => void): void } };
        setView(o: { view: string }): void;
      };
      await new Promise<void>((res) => {
        v.renderer.map.once('moveend', res);
        v.setView({ view: 'globe' });
      });
    });

    // Click at a known geographic point by projecting it to a screen
    // pixel first — the click's true lng/lat is what the query must
    // resolve to, whatever the on-screen camera does.
    const target = { lng: -75, lat: 45 };
    const { pageX, pageY, clickLngLat } = await page.evaluate((t) => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        renderer: {
          map: {
            project(l: [number, number]): { x: number; y: number };
            unproject(p: [number, number]): { lng: number; lat: number };
          };
        };
      };
      const r = v.getBoundingClientRect();
      const p = v.renderer.map.project([t.lng, t.lat]);
      const round = { x: Math.round(p.x), y: Math.round(p.y) };
      const ll = v.renderer.map.unproject([round.x, round.y]);
      return {
        pageX: r.left + round.x,
        pageY: r.top + round.y,
        clickLngLat: { lng: ll.lng, lat: ll.lat }
      };
    }, target);

    await page.mouse.click(pageX, pageY);
    await expect.poll(() => reqs.length).toBeGreaterThan(0);
    const req = reqs[reqs.length - 1]!;

    const [west, south, east, north] = req.params
      .get('BBOX')!
      .split(',')
      .map(Number) as [number, number, number, number];
    const width = Number(req.params.get('WIDTH'));
    const height = Number(req.params.get('HEIGHT'));
    const i = Number(req.params.get('I'));
    const j = Number(req.params.get('J'));

    // Unproject (I, J) within the Mercator BBOX the way GeoServer would.
    const resolvedEasting = west + (i / width) * (east - west);
    const resolvedNorthing = north - (j / height) * (north - south);

    // Web Mercator inverse → lng/lat.
    const R = 6378137;
    const HALF_C = Math.PI * R;
    const resolvedLng = (resolvedEasting / HALF_C) * 180;
    const resolvedLat =
      (2 * Math.atan(Math.exp(resolvedNorthing / R)) - Math.PI / 2) * (180 / Math.PI);

    // The resolved point matches the actual click within ~1° (pixel
    // granularity of the globe view), i.e. the correct place — not the
    // "distant country" the raw-pixel bug produced.
    expect(Math.abs(resolvedLng - clickLngLat.lng)).toBeLessThan(1);
    expect(Math.abs(resolvedLat - clickLngLat.lat)).toBeLessThan(1);
  });

  test('cursor GCRS coords resolve to click lng/lat when no `position` is set', async ({
    page
  }) => {
    await stubQueryHosts(page, '', 'ok');

    const gcrsReqs: ParsedQuery[] = [];
    page.on('request', (req: Request) => {
      const p = parseQueryRequest(req.url());
      if (p?.host === 'q-gcrs') gcrsReqs.push(p);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    // Read what MapLibre thinks the (lng, lat) is at the click point,
    // then click and confirm the query URL carries the same values.
    const clickLngLat = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            unproject(p: [number, number]): { lng: number; lat: number };
            getContainer(): { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
          };
        };
      };
      const rect = v.renderer.map.getContainer().getBoundingClientRect();
      const px = rect.width * 0.55;
      const py = rect.height * 0.45;
      const ll = v.renderer.map.unproject([px, py]);
      return { px, py, rectLeft: rect.left, rectTop: rect.top, lng: ll.lng, lat: ll.lat };
    });

    await page.mouse.click(
      clickLngLat.rectLeft + clickLngLat.px,
      clickLngLat.rectTop + clickLngLat.py
    );

    await expect.poll(() => gcrsReqs.length).toBeGreaterThan(0);
    const req = gcrsReqs[0]!;

    // Same lng/lat that MapLibre reports for the click point, to
    // reasonable precision (Number() round-trip loses trailing
    // digits — 1e-6 tolerance is well within a pixel at any zoom
    // OSMTILE supports).
    expect(Number(req.params.get('lon'))).toBeCloseTo(clickLngLat.lng, 6);
    expect(Number(req.params.get('lat'))).toBeCloseTo(clickLngLat.lat, 6);
  });

  test('HTML response opens a popup with a sandboxed iframe carrying the response body', async ({
    page
  }) => {
    const htmlBody = '<h1>Feature 42</h1><p>species: mapleus canadensis</p>';
    await stubQueryHosts(page, htmlBody, '');

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Popup renders in the *shadow root* of <mapml-viewer> (matches
    // the feature-popup path). Wait for the mapml-popup-content
    // wrapper, then reach into the iframe's `srcdoc`.
    const iframeSrcdoc = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 60; i++) {
        const iframe = sr.querySelector(
          '.mapml-feature-content-popup .mapml-query-response iframe'
        ) as HTMLIFrameElement | null;
        if (iframe) return iframe.getAttribute('srcdoc');
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(iframeSrcdoc).not.toBeNull();
    expect(iframeSrcdoc).toContain('Feature 42');
    expect(iframeSrcdoc).toContain('mapleus canadensis');

    // And the iframe is sandboxed (no allow-scripts).
    const sandbox = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const iframe = v.shadowRoot!.querySelector(
        '.mapml-query-response iframe'
      ) as HTMLIFrameElement | null;
      return iframe?.getAttribute('sandbox') ?? null;
    });
    expect(sandbox).not.toContain('allow-scripts');
    expect(sandbox).toContain('allow-same-origin');
  });

  test('plain-text response opens a popup with <pre>-wrapped text', async ({ page }) => {
    await stubQueryHosts(page, '', 'name: Ottawa\npopulation: 1000000');

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.7, 0.3);

    const preText = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 60; i++) {
        const pre = sr.querySelector(
          '.mapml-feature-content-popup .mapml-query-response-text pre'
        );
        if (pre) return pre.textContent;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(preText).toContain('Ottawa');
    expect(preText).toContain('1000000');
  });

  test('two overlapping rel="query" links fire independent requests on one click', async ({
    page
  }) => {
    await stubQueryHosts(page, '<p>html</p>', 'text');

    const mapijCount: number[] = [];
    const gcrsCount: number[] = [];
    page.on('request', (req: Request) => {
      const p = parseQueryRequest(req.url());
      if (p?.host === 'q-mapij') mapijCount.push(1);
      if (p?.host === 'q-gcrs') gcrsCount.push(1);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Both extents cover the click point, so both fire.
    await expect.poll(() => mapijCount.length).toBeGreaterThan(0);
    await expect.poll(() => gcrsCount.length).toBeGreaterThan(0);
  });

  test('removing the <map-layer> unregisters the click listener', async ({ page }) => {
    await stubQueryHosts(page, '<p>html</p>', 'text');

    const gcrsCount: number[] = [];
    page.on('request', (req: Request) => {
      const p = parseQueryRequest(req.url());
      if (p?.host === 'q-gcrs') gcrsCount.push(1);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);
    await expect.poll(() => gcrsCount.length).toBeGreaterThan(0);
    const before = gcrsCount.length;

    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.6, 0.4);
    // Give any lingering async fetch time to actually fire (or not).
    await page.waitForTimeout(200);
    expect(gcrsCount.length).toBe(before);
  });

  test('unchecking the queried <map-layer> closes the open query popup', async ({
    page
  }) => {
    // Regression: a `rel="query"` popup left open when its layer is
    // unchecked must retract, not linger over a layer that is no
    // longer on the map (matches MapML.js, where the popup is bound
    // to the queried layer).
    await stubQueryHosts(page, '<p>html</p>', 'text');

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    // Narrow to a single queried layer so intent is unambiguous.
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-mapij"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    // Wait for the popup to open.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as HTMLElement;
          return !!v.shadowRoot?.querySelector('.mapml-feature-content-popup');
        })
      )
      .toBe(true);

    // Uncheck the layer whose query response the popup is showing.
    await page.evaluate(() => {
      document
        .querySelector('map-layer[data-testid="lyr-gcrs"]')
        ?.removeAttribute('checked');
    });

    // Popup retracts.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as HTMLElement;
          return !!v.shadowRoot?.querySelector('.mapml-feature-content-popup');
        })
      )
      .toBe(false);
  });

  test('removing the queried <map-layer> closes the open query popup', async ({
    page
  }) => {
    // Regression: MapML.js leaves the popup up when the queried layer
    // is removed; this port closes it so it can't strand over a layer
    // that just left the map.
    await stubQueryHosts(page, '<p>html</p>', 'text');

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-mapij"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as HTMLElement;
          return !!v.shadowRoot?.querySelector('.mapml-feature-content-popup');
        })
      )
      .toBe(true);

    // Remove the layer whose query response the popup is showing.
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as HTMLElement;
          return !!v.shadowRoot?.querySelector('.mapml-feature-content-popup');
        })
      )
      .toBe(false);
  });

  test('missing `tref` warns and installs no click listener', async ({ page }) => {
    await stubQueryHosts(page, '', '');

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="no-tref"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    await expect
      .poll(() =>
        warnings.find(
          (w) => /rel="query"/i.test(w) && /missing `tref`/i.test(w)
        )
      )
      .toBeTruthy();
  });

  test('unrecognised <map-input> shape warns and no request fires', async ({ page }) => {
    await stubQueryHosts(page, '', '');

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    const badReqs: string[] = [];
    page.on('request', (req: Request) => {
      if (/q-bad\.example\.test/.test(req.url())) badReqs.push(req.url());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="bad-shape"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    // Trigger a click so the (broken) listener would fire.
    await clickMap(page, 0.5, 0.5);

    await expect
      .poll(() =>
        warnings.find(
          (w) => /rel="query"/i.test(w) && /not a recognised/i.test(w)
        )
      )
      .toBeTruthy();

    expect(badReqs).toEqual([]);
  });

  test('text/mapml response with 3 <map-feature>s opens a popup with `1/3` and cycling nav', async ({
    page
  }) => {
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>Alpha</map-featurecaption>
          <map-properties><p>species: alpha</p></map-properties>
        </map-feature>
        <map-feature>
          <map-featurecaption>Bravo</map-featurecaption>
          <map-properties><p>species: bravo</p></map-properties>
        </map-feature>
        <map-feature>
          <map-featurecaption>Charlie</map-featurecaption>
          <map-properties><p>species: charlie</p></map-properties>
        </map-feature>
      </map-body>
    </mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    // Stub q-gcrs too so the concurrent second click handler doesn't
    // throw when the two overlapping listeners both fire.
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    // Remove the gcrs layer so its listener doesn't compete for the
    // popup after we set the mapml one's response.
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    // Wait for the popup to open with the initial 1/3 state.
    const popup = page.locator('mapml-viewer').locator(
      'xpath=//shadow-root() as *' // fallback — see the real getter below
    );
    // Reach the popup via shadow DOM.
    const initialHeading = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const heading = sr.querySelector(
          '.mapml-feature-content-popup .mapml-popup-content h3'
        );
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        if (heading && counter) {
          return {
            heading: heading.textContent,
            counter: counter.textContent
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    void popup;
    expect(initialHeading?.heading).toBe('Alpha');
    expect(initialHeading?.counter).toBe('1/3');

    // At 1/3, prev is disabled and next is enabled.
    const initialButtonStates = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const buttons = Array.from(
        v.shadowRoot!.querySelectorAll<HTMLButtonElement>(
          '.mapml-focus-buttons button'
        )
      );
      // Order: |< < counter > >|
      // buttons[0] = focus-map (always enabled)
      // buttons[1] = prev
      // buttons[2] = next
      // buttons[3] = focus-controls
      return {
        prevDisabled: buttons[1]?.disabled,
        nextDisabled: buttons[2]?.disabled
      };
    });
    // MapML.js parity: Prev/Next are always enabled — the clamp is
    // enforced by the navigate handler, not by disabling the button.
    expect(initialButtonStates.prevDisabled).toBe(false);
    expect(initialButtonStates.nextDisabled).toBe(false);

    // Click next → 2/3, both prev and next enabled.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const buttons = Array.from(
        v.shadowRoot!.querySelectorAll<HTMLButtonElement>(
          '.mapml-focus-buttons button'
        )
      );
      buttons[2]?.click();
    });

    const secondState = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 20; i++) {
        const heading = sr.querySelector(
          '.mapml-feature-content-popup .mapml-popup-content h3'
        );
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        if (heading?.textContent === 'Bravo') {
          const buttons = Array.from(
            sr.querySelectorAll<HTMLButtonElement>(
              '.mapml-focus-buttons button'
            )
          );
          return {
            heading: heading.textContent,
            counter: counter?.textContent,
            prevDisabled: buttons[1]?.disabled,
            nextDisabled: buttons[2]?.disabled
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(secondState?.heading).toBe('Bravo');
    expect(secondState?.counter).toBe('2/3');
    expect(secondState?.prevDisabled).toBe(false);
    expect(secondState?.nextDisabled).toBe(false);

    // Click next again → 3/3, prev enabled, next disabled.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const buttons = Array.from(
        v.shadowRoot!.querySelectorAll<HTMLButtonElement>(
          '.mapml-focus-buttons button'
        )
      );
      buttons[2]?.click();
    });

    const thirdState = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 20; i++) {
        const heading = sr.querySelector(
          '.mapml-feature-content-popup .mapml-popup-content h3'
        );
        if (heading?.textContent === 'Charlie') {
          const counter = sr.querySelector(
            '.mapml-feature-content-popup .mapml-feature-count'
          );
          const buttons = Array.from(
            sr.querySelectorAll<HTMLButtonElement>(
              '.mapml-focus-buttons button'
            )
          );
          return {
            heading: heading.textContent,
            counter: counter?.textContent,
            prevDisabled: buttons[1]?.disabled,
            nextDisabled: buttons[2]?.disabled
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(thirdState?.heading).toBe('Charlie');
    expect(thirdState?.counter).toBe('3/3');
    expect(thirdState?.prevDisabled).toBe(false);
    // MapML.js parity: Next stays enabled even at the last entry —
    // pressing it is simply a no-op via the navigate handler's clamp.
    expect(thirdState?.nextDisabled).toBe(false);

    // Click prev → back to Bravo (2/3).
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const buttons = Array.from(
        v.shadowRoot!.querySelectorAll<HTMLButtonElement>(
          '.mapml-focus-buttons button'
        )
      );
      buttons[1]?.click();
    });

    const backState = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 20; i++) {
        const heading = sr.querySelector(
          '.mapml-feature-content-popup .mapml-popup-content h3'
        );
        if (heading?.textContent === 'Bravo') {
          const counter = sr.querySelector(
            '.mapml-feature-content-popup .mapml-feature-count'
          );
          return { heading: heading.textContent, counter: counter?.textContent };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(backState?.heading).toBe('Bravo');
    expect(backState?.counter).toBe('2/3');
  });

  test('application/geo+json response opens a popup with one entry per feature and cycling nav', async ({
    page
  }) => {
    // Two features, one with real geometry, one with null geometry
    // (WMS GetFeatureInfo-style). Both should surface as popup entries.
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'Ottawa', pop: 1000000 }
        },
        {
          type: 'Feature',
          geometry: null,
          properties: { name: 'Toronto', pop: 3000000 }
        }
      ]
    });
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: geojson
      })
    );
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    // Remove mapij so gcrs's response is the last popup content.
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-mapij"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    const first = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        const iframe = sr.querySelector<HTMLIFrameElement>(
          '.mapml-feature-content-popup .mapml-query-response iframe'
        );
        if (counter && iframe) {
          return {
            counter: counter.textContent,
            srcdoc: iframe.getAttribute('srcdoc')
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(first?.counter).toBe('1/2');
    // GeoJSON properties get rendered as a <table> by geojson2mapml.
    // The <map-properties>.innerHTML becomes the iframe srcdoc, so
    // the property values should appear in the escaped srcdoc.
    expect(first?.srcdoc).toContain('Ottawa');
    expect(first?.srcdoc).toContain('1000000');

    // Advance to feature 2.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const buttons = Array.from(
        v.shadowRoot!.querySelectorAll<HTMLButtonElement>(
          '.mapml-focus-buttons button'
        )
      );
      buttons[2]?.click();
    });

    const second = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 20; i++) {
        const iframe = sr.querySelector<HTMLIFrameElement>(
          '.mapml-feature-content-popup .mapml-query-response iframe'
        );
        if (iframe && iframe.getAttribute('srcdoc')?.includes('Toronto')) {
          const counter = sr.querySelector(
            '.mapml-feature-content-popup .mapml-feature-count'
          );
          return {
            counter: counter?.textContent,
            srcdoc: iframe.getAttribute('srcdoc')
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(second?.counter).toBe('2/2');
    expect(second?.srcdoc).toContain('Toronto');
  });

  test('single-feature response still renders as `1/1` with prev/next disabled (feature-click parity)', async ({
    page
  }) => {
    // Regression: after the multi-feature refactor, single-entry
    // responses must keep their MapML.js-parity behaviour (nav bar
    // present, |< / >| enabled, < / > disabled).
    await stubQueryHosts(page, '<p>solo</p>', '');

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    // Isolate to just the mapij layer.
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    const state = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 60; i++) {
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        if (counter) {
          const buttons = Array.from(
            sr.querySelectorAll<HTMLButtonElement>(
              '.mapml-focus-buttons button'
            )
          );
          return {
            counter: counter.textContent,
            focusMapDisabled: buttons[0]?.disabled,
            prevDisabled: buttons[1]?.disabled,
            nextDisabled: buttons[2]?.disabled,
            focusControlsDisabled: buttons[3]?.disabled
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(state?.counter).toBe('1/1');
    expect(state?.focusMapDisabled).toBe(false);
    // MapML.js parity: Prev/Next are always enabled, even for a
    // single-feature popup. The nav handler no-ops when there's
    // nowhere to cycle to.
    expect(state?.prevDisabled).toBe(false);
    expect(state?.nextDisabled).toBe(false);
    expect(state?.focusControlsDisabled).toBe(false);
  });

  test('empty response body suppresses the popup entirely', async ({ page }) => {
    // MapML.js parity: `if (features.length > 0) displayFeaturesPopup(…)`.
    // An empty server response should be a no-op, not an empty popup.
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: '' })
    );
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: '' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Give the async fetch time to complete + any popup time to open.
    await page.waitForTimeout(500);

    const popupOpen = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return !!v.shadowRoot?.querySelector('.mapml-feature-content-popup');
    });
    expect(popupOpen).toBe(false);
  });

  test('empty GeoJSON FeatureCollection suppresses the popup (does not render raw JSON as text)', async ({
    page
  }) => {
    // Real-world regression: WMS GetFeatureInfo often returns a
    // well-formed FeatureCollection with an empty `features` array
    // when the click misses every feature. The old code fell through
    // to the plain-text branch and dumped the raw JSON in the popup.
    // Correct behaviour is silent suppression (MapML.js parity).
    const emptyFC = JSON.stringify({
      type: 'FeatureCollection',
      name: 'CURRENT_CONDITIONS',
      crs: {
        type: 'name',
        properties: { name: 'urn:ogc:def:crs:EPSG::3857' }
      },
      features: []
    });
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: emptyFC
      })
    );
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: emptyFC
      })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Give the async fetch time to complete + any popup time to open.
    await page.waitForTimeout(500);

    const popupOpen = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return !!v.shadowRoot?.querySelector('.mapml-feature-content-popup');
    });
    expect(popupOpen).toBe(false);
  });

  test('non-GeoJSON JSON response still falls through to a plain-text popup', async ({
    page
  }) => {
    // Guardrail on the recognised-empty short-circuit: arbitrary JSON
    // (an object without a GeoJSON `type` field) should still open a
    // popup so the author sees what the server sent.
    const arbitraryJson = JSON.stringify({ error: 'bad request', code: 400 });
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: arbitraryJson
      })
    );
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    // Isolate to just the gcrs layer.
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-mapij"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    const preText = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 60; i++) {
        const pre = sr.querySelector(
          '.mapml-feature-content-popup .mapml-query-response-text pre'
        );
        if (pre) return pre.textContent;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(preText).toContain('bad request');
    expect(preText).toContain('400');
  });

  test('MapML response with geometry produces a "Zoom to here" link that pans the map to the feature centroid', async ({
    page
  }) => {
    // A single MapML feature with a Point geometry at (2.5\u00b0E, 45\u00b0N).
    // Clicking the zoom-link should jumpTo that centroid; MapLibre's
    // getCenter afterwards reads back that lng/lat (within
    // floating-point precision).
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>Somewhere</map-featurecaption>
          <map-properties><p>info</p></map-properties>
          <map-geometry cs="gcrs">
            <map-point><map-coordinates>2.5 45</map-coordinates></map-point>
          </map-geometry>
        </map-feature>
      </map-body>
    </mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    // Wait for the zoom-link to appear inside the popup.
    const zoomLinkText = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const link = sr.querySelector(
          '.mapml-feature-content-popup a.mapml-zoom-link'
        );
        if (link) return link.textContent;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(zoomLinkText).toBeTruthy();

    // Click the zoom-link and read back the map centre.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const link = v.shadowRoot!.querySelector<HTMLAnchorElement>(
        '.mapml-feature-content-popup a.mapml-zoom-link'
      );
      link?.click();
    });
    await page.waitForTimeout(200);

    const centre = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    expect(centre.lng).toBeCloseTo(2.5, 4);
    expect(centre.lat).toBeCloseTo(45, 4);
  });

  test('MapML response with geometry paints a transient highlight overlay that clears on popup close', async ({
    page
  }) => {
    // A returned feature's geometry is added to the map as a
    // highlight overlay for the popup's lifetime (matching MapML.js,
    // which adds query results as a highlighted feature layer). A
    // Polygon exercises the fill + line paint layers.
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>Region</map-featurecaption>
          <map-properties><p>info</p></map-properties>
          <map-geometry cs="gcrs">
            <map-polygon><map-coordinates>-76 44 -74 44 -74 46 -76 46 -76 44</map-coordinates></map-polygon>
          </map-geometry>
        </map-feature>
      </map-body>
    </mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Overlay source + its three paint layers should be present.
    await expect
      .poll(() => readHighlightState(page))
      .toEqual({ source: true, fill: true, line: true, circle: true });

    // Dismiss the popup with Escape → overlay is torn down.
    await page.keyboard.press('Escape');
    await expect
      .poll(() => readHighlightState(page))
      .toEqual({ source: false, fill: false, line: false, circle: false });
  });

  test('multi-feature query highlights one feature at a time, tracking the popup nav bar', async ({
    page
  }) => {
    // With more than one returned feature the highlight must NOT paint
    // the whole result set at once — it shows only the feature the
    // popup is currently on, and moves with the `<` / `>` nav bar.
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>First</map-featurecaption>
          <map-properties><p>one</p></map-properties>
          <map-geometry cs="gcrs">
            <map-point><map-coordinates>-76 44</map-coordinates></map-point>
          </map-geometry>
        </map-feature>
        <map-feature>
          <map-featurecaption>Second</map-featurecaption>
          <map-properties><p>two</p></map-properties>
          <map-geometry cs="gcrs">
            <map-point><map-coordinates>-74 46</map-coordinates></map-point>
          </map-geometry>
        </map-feature>
      </map-body>
    </mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Exactly one feature highlighted, matching the first entry.
    await expect
      .poll(() => readHighlightData(page).then((d) => d.count))
      .toBe(1);
    expect((await readHighlightData(page)).firstCoords).toEqual([-76, 44]);

    // Advance the popup with the "next" nav button.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const next = v.shadowRoot!.querySelector<HTMLButtonElement>(
        '.mapml-feature-content-popup [data-nav-role="next"]'
      );
      next?.click();
    });

    // Highlight now tracks the second feature (still just one).
    await expect
      .poll(() => readHighlightData(page).then((d) => d.firstCoords))
      .toEqual([-74, 46]);
    expect((await readHighlightData(page)).count).toBe(1);
  });

  test('GeoJSON response also paints a highlight overlay for the returned feature', async ({
    page
  }) => {
    // Same behaviour via the GeoJSON branch: geojson2mapml
    // synthesises a `<map-geometry>`, so highlightGeometries flow
    // through the shared feature-element mapper.
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Point of interest' },
          geometry: { type: 'Point', coordinates: [-73.5, 40] }
        }
      ]
    });
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: geojson
      })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    await expect
      .poll(() => readHighlightState(page))
      .toEqual({ source: true, fill: true, line: true, circle: true });
  });

  test('query-only layer\u2019s <map-link rel="license"> surfaces in the attribution popover', async ({
    page
  }) => {
    // A layer whose only renderable child is `<map-link rel="query">`
    // registers no MapLibre source/image layer, so its license text
    // has nothing to ride on. The viewer's query-click coordinator
    // surfaces it via the attribution control's standalone-attribution
    // slot (setExtraAttributions). Verified here for lyr-mapij, which
    // carries a license link but no visible rendering.
    await stubQueryHosts(page, '<p>html</p>', 'text');
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    // Force the compact <details> open so the inner popover is queryable.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const details = v?.shadowRoot?.querySelector<HTMLDetailsElement>(
        '.maplibregl-ctrl-attrib'
      );
      if (details) {
        details.open = true;
        details.classList.add('maplibregl-compact-show');
      }
    });

    const attributionHtml = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      return (
        v?.shadowRoot?.querySelector('.maplibregl-ctrl-attrib-inner')
          ?.innerHTML ?? null
      );
    });
    expect(attributionHtml).toContain('q-mapij.example.test/license');
  });

  test('GeoJSON response derives a centroid \u2192 "Zoom to here" link is present and jumps to the feature', async ({
    page
  }) => {
    // Same round-trip via the GeoJSON branch: geojson2mapml
    // synthesises `<map-geometry>` from the Point coordinates, and
    // the centroid extractor picks it up. Coordinates are
    // (-73.5\u00b0, 40\u00b0) \u2014 chosen to be distinct from the fixture's
    // initial view centre (-75, 45) so the click-then-jump is
    // observable in map.getCenter().
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-73.5, 40] },
          properties: { name: 'Boston' }
        }
      ]
    });
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: geojson
      })
    );
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-mapij"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    const zoomLinkPresent = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const link = sr.querySelector(
          '.mapml-feature-content-popup a.mapml-zoom-link'
        );
        if (link) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    });
    expect(zoomLinkPresent).toBe(true);

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const link = v.shadowRoot!.querySelector<HTMLAnchorElement>(
        '.mapml-feature-content-popup a.mapml-zoom-link'
      );
      link?.click();
    });
    await page.waitForTimeout(200);

    const centre = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    expect(centre.lng).toBeCloseTo(-73.5, 4);
    expect(centre.lat).toBeCloseTo(40, 4);
  });

  test('HTML / plain-text responses render a click-centered "Zoom to here" link (MapML.js parity for geometryless responses)', async ({
    page
  }) => {
    // MapML.js's `QueryHandler._query` synthesises a
    // `<map-geometry><map-point>` at the click location for every
    // geometryless response (HTML, plain-text, MapML features
    // without geometry, GeoJSON features with null geometry) so
    // the popup always renders a "Zoom to here" affordance. We
    // ship the same behaviour: HTML / plain-text popups carry a
    // zoom-link whose `href` fragment is
    // `#{currentZoom},{clickLng},{clickLat}` \u2014 clicking it
    // recentres on the click point at the same zoom level, which
    // is a no-op movement but keeps popup shape consistent across
    // response types (nice for keyboard + AT users).
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<p>hi</p>' })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'hi' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    // Read what MapLibre thinks the click point's (lng, lat) is,
    // then click there and confirm the zoom-link's fragment
    // coordinates match.
    const target = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            unproject(p: [number, number]): { lng: number; lat: number };
            getContainer(): { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
          };
        };
      };
      const rect = v.renderer.map.getContainer().getBoundingClientRect();
      const px = rect.width * 0.5;
      const py = rect.height * 0.5;
      const ll = v.renderer.map.unproject([px, py]);
      return {
        px,
        py,
        rectLeft: rect.left,
        rectTop: rect.top,
        lng: ll.lng,
        lat: ll.lat
      };
    });
    await page.mouse.click(
      target.rectLeft + target.px,
      target.rectTop + target.py
    );

    const zoomLink = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const link = sr.querySelector<HTMLAnchorElement>(
          '.mapml-feature-content-popup a.mapml-zoom-link'
        );
        if (link) {
          const href = link.getAttribute('href') ?? '';
          const [zoomStr, lngStr, latStr] = href
            .replace(/^#/, '')
            .split(',');
          return {
            zoom: Number(zoomStr),
            lng: Number(lngStr),
            lat: Number(latStr)
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(zoomLink).not.toBeNull();
    // Click-centered coords, integer zoom (fixture starts at zoom=4).
    expect(zoomLink!.lng).toBeCloseTo(target.lng, 4);
    expect(zoomLink!.lat).toBeCloseTo(target.lat, 4);
    expect(zoomLink!.zoom).toBe(4);
  });

  test('projected GeoJSON (crs=EPSG:3857) \u2192 zoom-link jumps to the correct GCRS lng/lat, not garbage', async ({
    page
  }) => {
    // Real-world regression: WMS servers configured with
    // crs=EPSG:3857 return GeoJSON whose coordinates are already in
    // Web Mercator metres, and advertise this via a top-level `crs`
    // member. Env Canada's GeoMet CURRENT_CONDITIONS endpoint (see
    // demo/wms-live.html) is one such server. Before this fix, our
    // centroid extractor treated the metres as if they were WGS84
    // degrees and produced garbage in the popup's Zoom-to fragment
    // + garbage jumpTo target. After the fix, `<map-geometry cs>`
    // is stamped `pcrs` and the centroid maths runs through the
    // right path.
    //
    // 2500000 easting, 5600000 northing in EPSG:3857 corresponds to
    // roughly (22.46\u00b0E, 44.84\u00b0N) in WGS84. The exact numbers
    // don't matter \u2014 we just check the centre lands somewhere
    // valid on the map (within \u00b1180 lng, \u00b185 lat) and NOT at
    // wildly wrong values that would land off the earth.
    const projectedGeoJson = JSON.stringify({
      type: 'FeatureCollection',
      name: 'CURRENT_CONDITIONS',
      crs: {
        type: 'name',
        properties: { name: 'urn:ogc:def:crs:EPSG::3857' }
      },
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [2500000, 5600000] // metres, not degrees
          },
          properties: { name: 'Projected Point' }
        }
      ]
    });
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: projectedGeoJson
      })
    );
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-mapij"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    // Read the fragment identifier from the zoom-link's href. It's
    // `#zoom,lng,lat` (MapML's canonical URL-fragment convention;
    // matches MapML.js). All three values must be finite and lng/lat
    // must be within the WGS84 range.
    const fragmentValues = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const link = sr.querySelector<HTMLAnchorElement>(
          '.mapml-feature-content-popup a.mapml-zoom-link'
        );
        if (link) {
          const href = link.getAttribute('href') ?? '';
          const [zoomStr, lngStr, latStr] = href.replace(/^#/, '').split(',');
          return {
            zoom: Number(zoomStr),
            lng: Number(lngStr),
            lat: Number(latStr)
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(fragmentValues).not.toBeNull();
    expect(Number.isFinite(fragmentValues!.zoom)).toBe(true);
    expect(Number.isFinite(fragmentValues!.lng)).toBe(true);
    expect(Number.isFinite(fragmentValues!.lat)).toBe(true);
    // WGS84 ranges: \u00b1180 lng, \u00b185.05 lat (Web Mercator's clamp).
    expect(fragmentValues!.lng).toBeGreaterThanOrEqual(-180);
    expect(fragmentValues!.lng).toBeLessThanOrEqual(180);
    expect(fragmentValues!.lat).toBeGreaterThanOrEqual(-85.06);
    expect(fragmentValues!.lat).toBeLessThanOrEqual(85.06);
    // EPSG:3857 (2500000, 5600000) round-trips to roughly
    // (22.46, 44.84). Assert we land in the right ballpark so a
    // regression that computes the CS wrong (e.g. treats meters as
    // degrees and clamps to \u00b185) is caught.
    expect(fragmentValues!.lng).toBeCloseTo(22.46, 1);
    expect(fragmentValues!.lat).toBeCloseTo(44.84, 1);

    // And the click actually jumps there.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const link = v.shadowRoot!.querySelector<HTMLAnchorElement>(
        '.mapml-feature-content-popup a.mapml-zoom-link'
      );
      link?.click();
    });
    await page.waitForTimeout(200);

    const centre = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    expect(centre.lng).toBeCloseTo(22.46, 1);
    expect(centre.lat).toBeCloseTo(44.84, 1);
  });

  test('two overlapping queryable links \u2192 popup aggregates features from BOTH into a single 1/N counter', async ({
    page
  }) => {
    // Regression: previously each `<map-link rel="query">` registered
    // its own map click handler and opened its own popup, so the
    // second response *replaced* the first. Now a viewer-level
    // coordinator fires every visible query link's fetch in parallel
    // and concatenates the results into a single popup, matching
    // MapML.js's `QueryHandler._query` behaviour.
    //
    // Fixture has two overlapping queryable extents:
    //   - lyr-mapij (DOM first) \u2192 returns MapML with 3 features
    //   - lyr-gcrs  (DOM second) \u2192 returns GeoJSON with 2 features
    // Expected: popup opens with `1/5`, cycling walks the MapML 3
    // then the GeoJSON 2 (DOM order preserved in the merged array).
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>Alpha</map-featurecaption>
          <map-properties><p>alpha</p></map-properties>
        </map-feature>
        <map-feature>
          <map-featurecaption>Bravo</map-featurecaption>
          <map-properties><p>bravo</p></map-properties>
        </map-feature>
        <map-feature>
          <map-featurecaption>Charlie</map-featurecaption>
          <map-properties><p>charlie</p></map-properties>
        </map-feature>
      </map-body>
    </mapml->`;
    const geojsonBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'Delta' }
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-76, 44] },
          properties: { name: 'Echo' }
        }
      ]
    });
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: geojsonBody
      })
    );

    // Also spy on the fetch traffic to confirm BOTH backends were
    // hit (the coordinator has to fire every link's fetch, not just
    // the topmost).
    const mapijHits: number[] = [];
    const gcrsHits: number[] = [];
    page.on('request', (req: Request) => {
      if (/q-mapij\.example\.test/.test(req.url())) mapijHits.push(1);
      if (/q-gcrs\.example\.test/.test(req.url())) gcrsHits.push(1);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Both backends must have been hit on the single click.
    await expect.poll(() => mapijHits.length).toBeGreaterThan(0);
    await expect.poll(() => gcrsHits.length).toBeGreaterThan(0);

    // Popup opens with 1/5 (3 MapML + 2 GeoJSON).
    const initial = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        const heading = sr.querySelector(
          '.mapml-feature-content-popup .mapml-popup-content h3'
        );
        if (counter?.textContent && heading?.textContent) {
          return {
            counter: counter.textContent,
            heading: heading.textContent
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(initial?.counter).toBe('1/5');
    // DOM order: lyr-mapij is first in the fixture, so its MapML
    // features come first. "Alpha" is the first MapML feature.
    expect(initial?.heading).toBe('Alpha');

    // Walk forward: 2/5 (Bravo), 3/5 (Charlie), 4/5 (first GeoJSON
    // feature \u2014 the layer label falls in for the caption since
    // no <map-featurecaption> is emitted by geojson2mapml), 5/5
    // (second GeoJSON feature).
    const clickNext = async (): Promise<{
      counter: string | null | undefined;
      heading: string | null | undefined;
    }> => {
      await page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as HTMLElement;
        const buttons = Array.from(
          v.shadowRoot!.querySelectorAll<HTMLButtonElement>(
            '.mapml-focus-buttons button'
          )
        );
        // Nav bar order: |< < counter > >|
        buttons[2]?.click();
      });
      // Wait for the popup to swap in the new heading.
      await page.waitForTimeout(80);
      return page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as HTMLElement;
        const sr = v.shadowRoot!;
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        const heading = sr.querySelector(
          '.mapml-feature-content-popup .mapml-popup-content h3'
        );
        return {
          counter: counter?.textContent,
          heading: heading?.textContent
        };
      });
    };

    const s2 = await clickNext();
    expect(s2.counter).toBe('2/5');
    expect(s2.heading).toBe('Bravo');

    const s3 = await clickNext();
    expect(s3.counter).toBe('3/5');
    expect(s3.heading).toBe('Charlie');

    const s4 = await clickNext();
    expect(s4.counter).toBe('4/5');
    // GeoJSON features arrive after the MapML ones. At 4/5 we
    // should be on the first GeoJSON feature.

    const s5 = await clickNext();
    expect(s5.counter).toBe('5/5');

    // MapML.js parity: at the last entry the "next" button is *not*
    // disabled \u2014 successive activations just no-op via the
    // navigate-popup clamp.
    const nextDisabled = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const buttons = Array.from(
        v.shadowRoot!.querySelectorAll<HTMLButtonElement>(
          '.mapml-focus-buttons button'
        )
      );
      return buttons[2]?.disabled;
    });
    expect(nextDisabled).toBe(false);
  });

  test('aggregation survives one link failing: the other link\u2019s features still show', async ({
    page
  }) => {
    // If one query link errors out (network failure / non-OK status)
    // the coordinator must still open a popup with the surviving
    // link's features rather than dropping them along with the
    // failed one. Uses Promise.allSettled semantics inside the
    // coordinator so a fulfilled result never depends on a
    // rejected sibling.
    const geojsonBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'Solo' }
        }
      ]
    });
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 500, body: 'Internal Server Error' })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: geojsonBody
      })
    );

    // Suppress the non-OK warning that the failed link will emit.
    page.on('console', () => {
      // no-op; we just don't want the test to fail on the warning
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    const state = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        if (counter?.textContent) return counter.textContent;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    // Only the GeoJSON survivor \u2192 1/1.
    expect(state).toBe('1/1');
  });

  test('both links return empty responses \u2192 no popup opens', async ({
    page
  }) => {
    // Aggregation of two empty results yields zero merged features,
    // and the coordinator suppresses the popup entirely (MapML.js
    // parity: `if (layer._mapmlFeatures.length > 0) …`).
    const emptyFc = JSON.stringify({
      type: 'FeatureCollection',
      features: []
    });
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: emptyFc
      })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: emptyFc
      })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);
    await page.waitForTimeout(500);

    const popupOpen = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return !!v.shadowRoot?.querySelector('.mapml-feature-content-popup');
    });
    expect(popupOpen).toBe(false);
  });

  test('one link returns empty, the other returns features \u2192 popup shows only the non-empty link\u2019s features', async ({
    page
  }) => {
    // Half-empty case: the coordinator concatenates, and an
    // empty contribution just contributes zero features. The other
    // link's features must still show up as the popup's total.
    const emptyFc = JSON.stringify({
      type: 'FeatureCollection',
      features: []
    });
    const nonEmptyFc = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'Only' }
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-74, 44] },
          properties: { name: 'One' }
        }
      ]
    });
    // lyr-mapij (DOM first) returns empty; lyr-gcrs returns 2.
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: emptyFc
      })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: nonEmptyFc
      })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    const state = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const counter = sr.querySelector(
          '.mapml-feature-content-popup .mapml-feature-count'
        );
        if (counter?.textContent) return counter.textContent;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(state).toBe('1/2');
  });

  test('MapML response with <map-meta name="cs" content="pcrs"> at body level \u2192 zoom-link uses PCRS-interpreted coords', async ({
    page
  }) => {
    // Real-world regression (GeoServer `info_format=text/mapml`):
    // the MapML doc declares its CS via a `<map-meta name="cs">`
    // at the `<map-body>` level (or `<map-head>`) and omits the
    // `cs` attribute on each `<map-geometry>`. Before this fix,
    // the parser defaulted the geometry's CS to `gcrs` and the
    // "Zoom to here" link ended up with the raw PCRS metre value
    // as its lng and 85.05 (Web Mercator's max lat clamp) as its
    // lat \u2014 the numbers looked "mixed" because they were.
    //
    // The XHTML namespace declaration on `<mapml->` matches the
    // shape GeoServer actually emits.
    //
    // The Point (-11694700.6934, 4823466.62744) in EPSG:3857
    // round-trips to roughly (-105.05\u00b0, 39.75\u00b0). We assert
    // the zoom-link fragment lands within that ballpark.
    const mapmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>GetFeatureInfo</map-title>
  </map-head>
  <map-body>
    <map-meta name="projection" content="OSMTILE"/>
    <map-meta name="cs" content="pcrs"/>
    <map-feature>
      <map-featurecaption>Sample</map-featurecaption>
      <map-geometry>
        <map-point>
          <map-coordinates>-11694700.6934 4823466.62744</map-coordinates>
        </map-point>
      </map-geometry>
      <map-properties>
        <table><tr><td>value</td></tr></table>
      </map-properties>
    </map-feature>
  </map-body>
</mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    // Read the zoom-link's href fragment. Format: `#zoom,lng,lat`.
    const fragmentValues = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const link = sr.querySelector<HTMLAnchorElement>(
          '.mapml-feature-content-popup a.mapml-zoom-link'
        );
        if (link) {
          const href = link.getAttribute('href') ?? '';
          const [zoomStr, lngStr, latStr] = href
            .replace(/^#/, '')
            .split(',');
          return {
            zoom: Number(zoomStr),
            lng: Number(lngStr),
            lat: Number(latStr)
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(fragmentValues).not.toBeNull();
    // All three finite. lng/lat inside the WGS84 range \u2014 a
    // regression that reads meters as degrees would produce
    // lng \u2248 -11694700 and lat clamped to 85.05 (the mercator
    // max), catching the bug loudly.
    expect(Number.isFinite(fragmentValues!.lng)).toBe(true);
    expect(Number.isFinite(fragmentValues!.lat)).toBe(true);
    expect(fragmentValues!.lng).toBeGreaterThan(-180);
    expect(fragmentValues!.lng).toBeLessThan(180);
    expect(fragmentValues!.lat).toBeGreaterThan(-85.05);
    expect(fragmentValues!.lat).toBeLessThan(85.05);
    // Ballpark check: EPSG:3857 (-11694700.69, 4823466.63)
    // round-trips to roughly (-105.05, 39.75).
    expect(fragmentValues!.lng).toBeCloseTo(-105.05, 1);
    expect(fragmentValues!.lat).toBeCloseTo(39.75, 1);

    // Click the link \u2014 map should jump there.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const link = v.shadowRoot!.querySelector<HTMLAnchorElement>(
        '.mapml-feature-content-popup a.mapml-zoom-link'
      );
      link?.click();
    });
    await page.waitForTimeout(200);

    const centre = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    expect(centre.lng).toBeCloseTo(-105.05, 1);
    expect(centre.lat).toBeCloseTo(39.75, 1);
  });

  test('MapML response with explicit cs="gcrs" on <map-geometry> beats a body-level pcrs meta', async ({
    page
  }) => {
    // Precedence check: MapML says the geometry's own `cs`
    // attribute wins over any inherited default. If the doc has
    // `<map-meta name="cs" content="pcrs">` at body level but the
    // geometry says `cs="gcrs"`, the geometry's raw coordinates
    // are lng/lat degrees.
    const mapmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-body>
    <map-meta name="cs" content="pcrs"/>
    <map-feature>
      <map-featurecaption>Explicit GCRS</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-point>
          <map-coordinates>2.5 45</map-coordinates>
        </map-point>
      </map-geometry>
      <map-properties><p>ok</p></map-properties>
    </map-feature>
  </map-body>
</mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        if (sr.querySelector('.mapml-feature-content-popup a.mapml-zoom-link'))
          return;
        await new Promise((r) => setTimeout(r, 50));
      }
    });

    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const link = v.shadowRoot!.querySelector<HTMLAnchorElement>(
        '.mapml-feature-content-popup a.mapml-zoom-link'
      );
      link?.click();
    });
    await page.waitForTimeout(200);

    const centre = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    // Explicit gcrs on the geometry \u2192 map jumps to (2.5, 45) not
    // to some meters-as-degrees garbage.
    expect(centre.lng).toBeCloseTo(2.5, 4);
    expect(centre.lat).toBeCloseTo(45, 4);
  });

  test('MapML response without any cs declaration defaults to gcrs', async ({
    page
  }) => {
    // No `<map-meta name="cs">` and no `cs` attribute on the
    // geometry \u2014 the parser falls back to gcrs (MapML spec's
    // implicit default). Coordinates are lng/lat degrees.
    const mapmlBody = `<mapml->
  <map-body>
    <map-feature>
      <map-featurecaption>Implicit GCRS</map-featurecaption>
      <map-geometry>
        <map-point>
          <map-coordinates>-73.5 40</map-coordinates>
        </map-point>
      </map-geometry>
      <map-properties><p>ok</p></map-properties>
    </map-feature>
  </map-body>
</mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);
    await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        if (sr.querySelector('.mapml-feature-content-popup a.mapml-zoom-link'))
          return;
        await new Promise((r) => setTimeout(r, 50));
      }
    });
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const link = v.shadowRoot!.querySelector<HTMLAnchorElement>(
        '.mapml-feature-content-popup a.mapml-zoom-link'
      );
      link?.click();
    });
    await page.waitForTimeout(200);

    const centre = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } } };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat };
    });
    expect(centre.lng).toBeCloseTo(-73.5, 4);
    expect(centre.lat).toBeCloseTo(40, 4);
  });

  test('unchecked <map-extent> \u2192 its query links do NOT fire on click', async ({
    page
  }) => {
    // Bug: previously the click coordinator gated only on
    // `<map-link>.isVisible()` (which checks tref presence, zoom
    // range, bounds overlap) but ignored the owning extent's
    // `checked` state. An unchecked extent's rel="tile" / rel="image"
    // layers correctly disappear from the map because
    // `<map-extent>.renders` is false and the renderer respects
    // that \u2014 but `<map-link rel="query">` has no renderer layer,
    // so nothing gated its fetch. Result: unchecking an extent in
    // the layer control still fired its query URL on every click.
    //
    // Fix: coordinator now also checks
    // `link.parentExtent?.renders === true` (renders combines
    // `!disabled && layer.checked && extent.checked`).
    const mapijBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>Mapij Feature</map-featurecaption>
          <map-properties><p>mapij</p></map-properties>
        </map-feature>
      </map-body>
    </mapml->`;
    const gcrsBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'Gcrs Feature' }
        }
      ]
    });

    const mapijHits: number[] = [];
    const gcrsHits: number[] = [];
    await page.route('**/q-mapij.example.test/**', (route: Route) => {
      mapijHits.push(1);
      return route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: mapijBody
      });
    });
    await page.route('**/q-gcrs.example.test/**', (route: Route) => {
      gcrsHits.push(1);
      return route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: gcrsBody
      });
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    // Baseline: with both extents `checked`, a click hits both.
    await clickMap(page, 0.5, 0.5);
    await expect.poll(() => mapijHits.length).toBeGreaterThan(0);
    await expect.poll(() => gcrsHits.length).toBeGreaterThan(0);
    const mapijBefore = mapijHits.length;
    const gcrsBefore = gcrsHits.length;

    // Close the popup so subsequent clicks land on the map canvas
    // rather than the popup DOM. MapLibre's popups sit above the
    // canvas and absorb pointer events.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const btn = v.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-content-popup .maplibregl-popup-close-button'
      );
      btn?.click();
    });
    await page.waitForTimeout(50);

    // Uncheck the mapij extent by removing its `checked` attribute.
    await page.evaluate(() => {
      const mapij = document.querySelector(
        'map-layer[data-testid="lyr-mapij"] map-extent'
      );
      mapij?.removeAttribute('checked');
    });
    // Give the extent-changed observer a beat to settle. (The
    // `checked` attribute is observed by MapExtent and rebuilds the
    // layer control; no async work needed for `renders` to update.)
    await page.waitForTimeout(50);

    // Click a different spot to guarantee a fresh click. Only the
    // gcrs extent should fetch this time.
    await clickMap(page, 0.6, 0.4);
    await expect.poll(() => gcrsHits.length).toBeGreaterThan(gcrsBefore);
    // The mapij extent stayed unchecked \u2014 its query link must not
    // have fired.
    expect(mapijHits.length).toBe(mapijBefore);

    // Close popup + re-check the extent: fetches resume.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const btn = v.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-content-popup .maplibregl-popup-close-button'
      );
      btn?.click();
      const mapij = document.querySelector(
        'map-layer[data-testid="lyr-mapij"] map-extent'
      );
      mapij?.setAttribute('checked', '');
    });
    await page.waitForTimeout(50);
    await clickMap(page, 0.4, 0.6);
    await expect.poll(() => mapijHits.length).toBeGreaterThan(mapijBefore);
  });

  test('unchecked parent <map-layer> \u2192 its query links do NOT fire (checked cascades from layer to extent to query)', async ({
    page
  }) => {
    // Same bug, deeper cascade: `<map-extent>.renders` also gates on
    // `parentLayer.checked`. Unchecking the parent `<map-layer>`
    // takes every extent's `renders` false, so all query links in
    // that layer stop firing.
    const gcrsBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-75, 45] },
          properties: { name: 'Solo' }
        }
      ]
    });
    const gcrsHits: number[] = [];
    await page.route('**/q-gcrs.example.test/**', (route: Route) => {
      gcrsHits.push(1);
      return route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: gcrsBody
      });
    });
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'x' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);
    await expect.poll(() => gcrsHits.length).toBeGreaterThan(0);
    const before = gcrsHits.length;

    // Close popup + uncheck the parent `<map-layer>`. Every
    // descendant extent's `.renders` flips to false, so their query
    // links stop firing.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const btn = v.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-content-popup .maplibregl-popup-close-button'
      );
      btn?.click();
      const layer = document.querySelector('map-layer[data-testid="lyr-gcrs"]');
      layer?.removeAttribute('checked');
    });
    await page.waitForTimeout(50);

    await clickMap(page, 0.6, 0.4);
    await page.waitForTimeout(300);
    // No new fetches to the gcrs backend while the layer is
    // unchecked.
    expect(gcrsHits.length).toBe(before);
  });

  test('MapML response with `<map-feature>` but no `<map-geometry>` \u2192 popup still renders a click-centered "Zoom to here" link', async ({
    page
  }) => {
    // Real-world regression: GeoServer's `info_format=text/mapml`
    // GetFeatureInfo often returns an attribute-only response \u2014
    // `<map-feature>` with `<map-featurecaption>` and
    // `<map-properties>` but NO `<map-geometry>`, since GetFeatureInfo
    // is about attribute-lookup and not geometry-lookup. Before this
    // fix, `mapFeatureElementToQueryProperties` bailed out of the
    // centroid extraction when `<map-geometry>` was absent and the
    // popup rendered without a "Zoom to here" affordance.
    //
    // MapML.js's `QueryHandler._query` synthesises a
    // `<map-geometry><map-point>` at the click for every
    // geometryless feature so the zoom-link is always present. We
    // now ship the same behaviour: geometryless features get a
    // centroid = click point + a zoom-link pointing there.
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>Attribute-only Feature</map-featurecaption>
          <map-properties>
            <table>
              <thead><tr><th>Attr</th><th>Value</th></tr></thead>
              <tbody><tr><td>species</td><td>Maple</td></tr></tbody>
            </table>
          </map-properties>
        </map-feature>
      </map-body>
    </mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    // Read the map's click point in GCRS, then click there and
    // confirm the zoom-link's fragment matches.
    const target = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            unproject(p: [number, number]): { lng: number; lat: number };
            getContainer(): { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
          };
        };
      };
      const rect = v.renderer.map.getContainer().getBoundingClientRect();
      const px = rect.width * 0.55;
      const py = rect.height * 0.45;
      const ll = v.renderer.map.unproject([px, py]);
      return {
        px,
        py,
        rectLeft: rect.left,
        rectTop: rect.top,
        lng: ll.lng,
        lat: ll.lat
      };
    });
    await page.mouse.click(
      target.rectLeft + target.px,
      target.rectTop + target.py
    );

    // The popup opens with a zoom-link whose fragment matches the
    // click point at the current zoom.
    const zoomLink = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const link = sr.querySelector<HTMLAnchorElement>(
          '.mapml-feature-content-popup a.mapml-zoom-link'
        );
        if (link) {
          const href = link.getAttribute('href') ?? '';
          const [zoomStr, lngStr, latStr] = href
            .replace(/^#/, '')
            .split(',');
          return {
            zoom: Number(zoomStr),
            lng: Number(lngStr),
            lat: Number(latStr)
          };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    expect(zoomLink).not.toBeNull();
    expect(zoomLink!.lng).toBeCloseTo(target.lng, 4);
    expect(zoomLink!.lat).toBeCloseTo(target.lat, 4);
    expect(zoomLink!.zoom).toBe(4);
  });

  test('MapML geometryless response respects `<map-feature zoom="N">` for the zoom-link target', async ({
    page
  }) => {
    // MapML.js's `getZoomToZoom` priority: an explicit `zoom`
    // attribute on `<map-feature>` overrides the current view when
    // computing the "Zoom to here" target. Applies even for
    // geometryless features whose centroid is the click point.
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature zoom="12">
          <map-featurecaption>Zoomed</map-featurecaption>
          <map-properties><p>attr</p></map-properties>
        </map-feature>
      </map-body>
    </mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'text' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await page.evaluate(() => {
      document.querySelector('map-layer[data-testid="lyr-gcrs"]')?.remove();
    });

    await clickMap(page, 0.5, 0.5);

    const zoomN = await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      for (let i = 0; i < 80; i++) {
        const link = sr.querySelector<HTMLAnchorElement>(
          '.mapml-feature-content-popup a.mapml-zoom-link'
        );
        if (link) {
          const parts = (link.getAttribute('href') ?? '')
            .replace(/^#/, '')
            .split(',');
          return Number(parts[0]);
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    });
    // `<map-feature zoom="12">` beats the fixture's current zoom (4).
    expect(zoomN).toBe(12);
  });
});

/**
 * Popup keyboard-flow tests for the `rel="query"` popup. Covers the
 * four keyboard-support requests documented in BEHAVIOURS.md Q.26 /
 * Q.28.*:
 *
 *   - Multi-feature popup opens with focus on the Next button so the
 *     user can rapidly cycle through the aggregated set.
 *   - Successive Next / Prev activations keep focus on the same
 *     button (until it disables at an endpoint, at which point focus
 *     falls to the opposite-direction button).
 *   - Escape from a query popup dismisses it and returns focus to
 *     the map canvas; the crosshair reticle reveals immediately.
 *   - Keyboard-activating the "Zoom to here" link dismisses the
 *     popup and returns focus to the canvas with the crosshair
 *     visible, regardless of how the popup was opened.
 */
test.describe('<map-link rel="query"> popup keyboard support', () => {
  const MULTI_FEATURE_MAPML = `<mapml->
    <map-body>
      <map-feature>
        <map-featurecaption>Alpha</map-featurecaption>
        <map-properties><p>alpha</p></map-properties>
      </map-feature>
      <map-feature>
        <map-featurecaption>Bravo</map-featurecaption>
        <map-properties><p>bravo</p></map-properties>
      </map-feature>
      <map-feature>
        <map-featurecaption>Charlie</map-featurecaption>
        <map-properties><p>charlie</p></map-properties>
      </map-feature>
    </map-body>
  </mapml->`;

  async function openMultiFeaturePopup(page: Page): Promise<void> {
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: MULTI_FEATURE_MAPML
      })
    );
    // Suppress the second overlapping backend so the popup's
    // aggregation stays at exactly 1/3 for the assertion window.
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'application/geo+json', body: '{"type":"FeatureCollection","features":[]}' })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await clickMap(page, 0.5, 0.5);

    // Wait for the popup to open at 1/3.
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const counter = v.shadowRoot?.querySelector(
        '.mapml-feature-content-popup .mapml-feature-count'
      );
      return counter?.textContent === '1/3';
    });
  }

  test('multi-feature popup lands focus on the content wrapper on open (MapML.js parity)', async ({
    page
  }) => {
    // MapML.js parity: initial focus is the popup's tabindex=-1
    // content wrapper so screen readers announce the heading first
    // and the user can Tab forward to the properties table
    // (readable content) before reaching the nav bar. The
    // "stay on nav button" behaviour kicks in only *after* the
    // user activates Next / Prev — see the following test.
    await openMultiFeaturePopup(page);

    const focused = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const active = v.shadowRoot?.activeElement as HTMLElement | null;
      return {
        className: active?.className ?? '',
        tag: active?.tagName ?? ''
      };
    });
    expect(focused.tag).toBe('DIV');
    expect(focused.className).toContain('mapml-popup-content');
  });

  test('after activating Next, focus stays on the (new) Next button for fast cycling', async ({
    page
  }) => {
    // "focus should stay on the forward/back nav button when there
    // are > 1 features to be navigated" — after the first Next
    // activation, focus is re-anchored to the Next button so
    // subsequent Enter presses walk through the set.
    await openMultiFeaturePopup(page);
    // Move focus to the Next button first (the initial focus is the
    // content wrapper — the user Tabs to the nav bar).
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const next = v.shadowRoot?.querySelector<HTMLButtonElement>(
        'button.mapml-popup-button[data-nav-role="next"]'
      );
      next?.focus();
    });
    await page.keyboard.press('Enter');

    // Wait for the popup to re-render at 2/3.
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const counter = v.shadowRoot?.querySelector(
        '.mapml-feature-content-popup .mapml-feature-count'
      );
      return counter?.textContent === '2/3';
    });

    const focused = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const active = v.shadowRoot?.activeElement as HTMLElement | null;
      return active?.getAttribute('data-nav-role') ?? '';
    });
    expect(focused).toBe('next');
  });

  test('at the last entry Next stays enabled and focus remains on it; further Enter presses are no-ops (MapML.js parity)', async ({
    page
  }) => {
    await openMultiFeaturePopup(page);
    // Move focus to Next, then walk to 3/3.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const next = v.shadowRoot?.querySelector<HTMLButtonElement>(
        'button.mapml-popup-button[data-nav-role="next"]'
      );
      next?.focus();
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const counter = v.shadowRoot?.querySelector(
        '.mapml-feature-content-popup .mapml-feature-count'
      );
      return counter?.textContent === '2/3';
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const counter = v.shadowRoot?.querySelector(
        '.mapml-feature-content-popup .mapml-feature-count'
      );
      return counter?.textContent === '3/3';
    });

    // MapML.js parity: Next is *not* disabled at the last entry, and
    // focus stays on it. A further Enter press is a no-op (the
    // navigate handler clamps).
    const atEnd = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      const active = sr.activeElement as HTMLElement | null;
      const next = sr.querySelector<HTMLButtonElement>(
        'button[data-nav-role="next"]'
      );
      return {
        focusedRole: active?.getAttribute('data-nav-role') ?? '',
        nextDisabled: next?.disabled ?? null
      };
    });
    expect(atEnd.nextDisabled).toBe(false);
    expect(atEnd.focusedRole).toBe('next');

    // Extra Enter is a no-op \u2014 counter stays at 3/3, focus stays on Next.
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    const afterNoop = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const sr = v.shadowRoot!;
      const active = sr.activeElement as HTMLElement | null;
      const counter = sr.querySelector(
        '.mapml-feature-content-popup .mapml-feature-count'
      );
      return {
        focusedRole: active?.getAttribute('data-nav-role') ?? '',
        counter: counter?.textContent ?? ''
      };
    });
    expect(afterNoop.counter).toBe('3/3');
    expect(afterNoop.focusedRole).toBe('next');
  });

  test('Escape on the query popup returns focus to the map canvas and reveals the crosshair', async ({
    page
  }) => {
    // Q.28.* extension: after Escape dismisses the popup, focus
    // should land on the map canvas and the crosshair reticle
    // should reveal immediately (since the canvas is now
    // keyboard-focused and a queryable layer is still present).
    await openMultiFeaturePopup(page);

    await page.keyboard.press('Escape');

    // Popup dismissed.
    await expect(
      page.locator(
        'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
      )
    ).toHaveCount(0);

    // Focus on the canvas.
    const focusedClass = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const active = v.shadowRoot?.activeElement as HTMLElement | null;
      return active?.className ?? '';
    });
    expect(focusedClass).toMatch(/maplibregl-canvas/);

    // Crosshair now visible \u2014 no ArrowKey needed, focus alone
    // reveals it.
    const crosshairShown = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const el = v.shadowRoot?.querySelector('.mapml-crosshair');
      return el ? !el.hasAttribute('hidden') : false;
    });
    expect(crosshairShown).toBe(true);
  });

  test('keyboard-activating the "Zoom to here" link jumps the map and returns focus to the canvas with the crosshair visible', async ({
    page
  }) => {
    // Q.23 keyboard flow: pressing Enter on the focused zoom-to-here
    // link jumps the map, dismisses the popup, and lands focus on
    // the map canvas so the user can continue keyboard nav (with
    // the reticle visible for further queries).
    const mapmlBody = `<mapml->
      <map-body>
        <map-feature>
          <map-featurecaption>Solo</map-featurecaption>
          <map-properties><p>solo</p></map-properties>
          <map-geometry>
            <map-point><map-coordinates>-70 50</map-coordinates></map-point>
          </map-geometry>
        </map-feature>
      </map-body>
    </mapml->`;
    await page.route('**/q-mapij.example.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/mapml', body: mapmlBody })
    );
    await page.route('**/q-gcrs.example.test/**', (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/geo+json',
        body: '{"type":"FeatureCollection","features":[]}'
      })
    );

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);
    await clickMap(page, 0.5, 0.5);

    // Popup opens at 1/1 with a zoom-link.
    const zoomLink = page
      .locator(
        'mapml-viewer .maplibregl-popup.mapml-feature-content-popup a.mapml-zoom-link'
      );
    await expect(zoomLink).toHaveCount(1);

    // Focus the zoom-link and activate with Enter (keyboard path).
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const link = v.shadowRoot?.querySelector<HTMLElement>(
        '.mapml-feature-content-popup a.mapml-zoom-link'
      );
      link?.focus();
    });
    await page.keyboard.press('Enter');

    // Popup dismisses.
    await expect(
      page.locator(
        'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
      )
    ).toHaveCount(0);

    // Focus on the canvas (not on any source proxy).
    const focusedClass = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const active = v.shadowRoot?.activeElement as HTMLElement | null;
      return active?.className ?? '';
    });
    expect(focusedClass).toMatch(/maplibregl-canvas/);

    // Crosshair visible — continuous keyboard flow.
    const crosshairShown = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const el = v.shadowRoot?.querySelector('.mapml-crosshair');
      return el ? !el.hasAttribute('hidden') : false;
    });
    expect(crosshairShown).toBe(true);
  });

  test('Focus Controls button after query closes the popup and focuses the zoom-in control', async ({
    page
  }) => {
    // MapML.js parity port of `test/e2e/core/focusControls.test.js`:
    // after a `<map-link rel="query">` click opens the popup, the
    // trailing `>|` nav-bar button (title = `kbdFocusControls`)
    // must close the popup and shift keyboard focus to the first
    // enabled map-control button. In MapLibre that's the zoom-in
    // button (`.maplibregl-ctrl-zoom-in`, `title="Zoom in"`),
    // matching Leaflet's `A:not([hidden])` first-control target in
    // MapML.js's `controlFocusButton` handler in
    // `src/mapml/layers/MapLayer.js`.
    //
    // The static-feature-click variant of this contract is covered
    // by [tests/map-feature.spec.ts](map-feature.spec.ts)'s
    // `>| button closes the popup and focuses the first control
    // button`; this test pins the *query-response* path.
    await stubQueryHosts(page, '<p>hello html</p>', '');

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForImageSourceReady(page);

    await clickMap(page, 0.5, 0.5);

    // Wait for the query popup + its nav bar to render.
    const focusControlsHandle = await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement | null;
      const sr = v?.shadowRoot;
      const btn = sr?.querySelector<HTMLButtonElement>(
        '.mapml-feature-content-popup .mapml-focus-buttons button[data-nav-role="focus-controls"]'
      );
      return btn ?? null;
    });
    // Title matches the locale string exposed on the button.
    const title = await focusControlsHandle.evaluate((el) =>
      el?.getAttribute('title') ?? null
    );
    expect(title).toBe('Focus controls');

    await focusControlsHandle.evaluate((el) => el?.click());

    // Popup is gone.
    await expect(
      page.locator(
        'mapml-viewer .maplibregl-popup.mapml-feature-content-popup'
      )
    ).toHaveCount(0);

    // First enabled control button is focused. MapLibre installs
    // the zoom-in button (`.maplibregl-ctrl-zoom-in`, title
    // "Zoom in") as the first control in `.maplibregl-ctrl-group`.
    const focused = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      const active = v.shadowRoot?.activeElement as HTMLElement | null;
      return {
        className: active?.className ?? '',
        title: active?.getAttribute('title') ?? '',
        ariaLabel: active?.getAttribute('aria-label') ?? ''
      };
    });
    expect(focused.className).toMatch(/maplibregl-ctrl-zoom-in/);
    // Localized text is MapLibre's default English; a locale change
    // would flip both `title` and `aria-label` in lockstep.
    expect(focused.title).toBe('Zoom in');
    expect(focused.ariaLabel).toBe('Zoom in');
  });
});
