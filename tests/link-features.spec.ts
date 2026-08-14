import { expect, test, type Page, type Request, type Route } from '@playwright/test';

/**
 * `<map-link rel="features">` pipeline tests — the MapLibre-native
 * counterpart to MapML.js's
 * `test/e2e/layers/templatedFeatures.test.js` (which targets Leaflet
 * + CBMTILE).
 *
 * v1 exercises the port's two operational modes:
 *
 *   - **Inline** (`rel="features"` with no `tref`): light-DOM
 *     `<map-feature>` children of the link are collected into the
 *     enclosing `<map-layer>`'s aggregated GeoJSON source via the
 *     rebuild walker's `<map-extent> > <map-link rel="features">`
 *     dive.
 *   - **Remote** (`rel="features"` with `tref`): every `moveend`
 *     resolves the template against the current viewport, fetches
 *     `text/mapml`, and grafts the response's `<map-feature>`
 *     children into the link's own shadow root. Grafted features
 *     register with the enclosing `<map-layer>` on connect and
 *     feed the same aggregated source as the inline case.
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

/**
 * Snapshot the ordered list of feature-source ids MapLibre currently
 * has (one per `<map-layer>` that emitted a rebuild). Used to assert
 * that both inline and remote layers install their own aggregated
 * source, and to key into the source's serialized data.
 */
async function featureSourceIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
    };
    const composites = new Set<string>();
    for (const l of v.renderer.map.getStyle().layers) {
      const m = /^(map-features-\d+):(fill|line|circle)$/.exec(l.id);
      if (m) composites.add(m[1]!);
    }
    return [...composites].sort();
  });
}

interface FeatureSnapshot {
  id: string | number | undefined;
  caption: string;
  hasPropertiesHtml: boolean;
}

async function featuresFor(page: Page, sourceId: string): Promise<FeatureSnapshot[]> {
  return page.evaluate((id: string) => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: {
        map: {
          getSource(id: string): {
            serialize(): {
              data?: {
                features?: Array<{
                  id?: string | number;
                  properties?: { caption?: unknown; propertiesHtml?: unknown };
                }>;
              };
            };
          };
        };
      };
    };
    const src = v.renderer.map.getSource(id);
    const feats = src?.serialize()?.data?.features ?? [];
    return feats.map((f) => ({
      id: f.id,
      caption: typeof f.properties?.caption === 'string' ? f.properties!.caption : '',
      hasPropertiesHtml: typeof f.properties?.propertiesHtml === 'string' &&
        (f.properties!.propertiesHtml as string).length > 0
    }));
  }, sourceId);
}

async function waitForFeatureCount(
  page: Page,
  sourceId: string,
  count: number
): Promise<void> {
  await page.waitForFunction(
    ({ id, expected }) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getSource(id: string):
              | { serialize(): { data?: { features?: unknown[] } } }
              | undefined;
          };
        };
      };
      const src = v?.renderer?.map?.getSource?.(id);
      const feats = src?.serialize?.()?.data?.features ?? [];
      return feats.length === expected;
    },
    { id: sourceId, expected: count }
  );
}

test.describe('<map-link rel="features">', () => {
  test('inline mode: light-DOM <map-feature> children of the link render into the layer\'s aggregated source', async ({
    page
  }) => {
    await stubRemoteHost(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Two feature sources should be installed: one per layer.
    await expect
      .poll(async () => (await featureSourceIds(page)).length)
      .toBe(2);

    const [inlineId, remoteId] = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      const composites = new Set<string>();
      for (const l of v.renderer.map.getStyle().layers) {
        const m = /^(map-features-\d+):/.exec(l.id);
        if (m) composites.add(m[1]!);
      }
      // Determine which composite id belongs to which layer by
      // walking the `<map-layer>` DOM order (remote first, inline
      // second in the fixture).
      const layers = document.querySelectorAll('map-layer');
      // Each layer emits one composite in DOM order via
      // `nextFeatureLayerId`. Return the (inline, remote) pair by
      // sorting.
      const sorted = [...composites].sort();
      void layers;
      // Fixture order: lyr-remote first (id N), lyr-inline second (id N+1).
      // But nextFeatureLayerId is monotonic per-first-emit — remote's
      // rebuild fires after fetch resolves (async), while inline's
      // fires from its light-DOM `<map-feature>`s' connect callback
      // (sync-ish). So inline lands first. Assert both are present
      // and let the per-source content check determine which is which.
      return sorted;
    });

    // Look up which source contains "Inline A" — that's the inline
    // layer's composite id.
    const first = await featuresFor(page, inlineId!);
    const second = await featuresFor(page, remoteId!);
    const findCaption = (
      snap: FeatureSnapshot[],
      caption: string
    ): boolean => snap.some((f) => f.caption === caption);

    const inlineSnap = findCaption(first, 'Inline A') ? first : second;
    const remoteSnap = inlineSnap === first ? second : first;

    // Inline layer: exactly 2 features (Point + Polygon) with the
    // authored captions.
    expect(inlineSnap).toHaveLength(2);
    const inlineCaps = inlineSnap.map((f) => f.caption).sort();
    expect(inlineCaps).toEqual(['Inline A', 'Inline B']);

    // The one with `<map-properties>` has propertiesHtml set.
    expect(inlineSnap.find((f) => f.caption === 'Inline A')!.hasPropertiesHtml).toBe(true);
    expect(inlineSnap.find((f) => f.caption === 'Inline B')!.hasPropertiesHtml).toBe(false);

    // Remote layer: 3 features from the fake response.
    expect(remoteSnap).toHaveLength(3);
    const remoteCaps = remoteSnap.map((f) => f.caption).sort();
    expect(remoteCaps).toEqual(['Remote line', 'Remote point', 'Remote polygon']);
  });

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

  test('remote mode: moveend triggers a fresh fetch with the new viewport bbox', async ({
    page
  }) => {
    await stubRemoteHost(page);
    const bboxes: string[] = [];
    page.on('request', (req: Request) => {
      const m = /^https:\/\/features\.example\.test\/[^?]+\?(.*)$/.exec(req.url());
      if (m) {
        const bbox = new URLSearchParams(m[1]).get('bbox');
        if (bbox) bboxes.push(bbox);
      }
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    await expect.poll(() => bboxes.length).toBeGreaterThan(0);
    const initial = bboxes[0]!;

    // Pan the map deliberately far so the new bbox differs.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { panTo(c: [number, number], opts?: { animate?: boolean }): void };
        };
      };
      v.renderer.map.panTo([-40, 20], { animate: false });
    });

    await expect
      .poll(() => bboxes[bboxes.length - 1])
      .not.toBe(initial);
  });

  test('remote mode: the fetched fragment lives in the link\'s shadow root', async ({
    page
  }) => {
    await stubRemoteHost(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Wait until at least one <map-feature> has landed in the remote
    // link's shadow root.
    await page.waitForFunction(() => {
      const link = document.querySelector(
        'map-layer[data-testid="lyr-remote"] map-extent map-link[rel="features"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot | null };
      return (link?.shadowRoot?.querySelectorAll('map-feature').length ?? 0) === 3;
    });

    const inlineFeatureCount = await page.evaluate(() => {
      const link = document.querySelector(
        'map-layer[data-testid="lyr-inline"] map-extent map-link[rel="features"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot | null };
      return {
        // Inline mode should NOT attach a shadow root.
        hasShadow: link?.shadowRoot !== null,
        // Features live in the light DOM instead.
        lightDomCount: link?.querySelectorAll(':scope > map-feature').length ?? 0
      };
    });
    expect(inlineFeatureCount.hasShadow).toBe(false);
    expect(inlineFeatureCount.lightDomCount).toBe(2);
  });

  test('remote mode: HTTP error suppresses the graft but keeps the layer alive', async ({
    page
  }) => {
    // Serve a 500 from the fake host so the fetch fails cleanly.
    await page.route('**/features.example.test/**', (route: Route) =>
      route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' })
    );
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // The inline layer's composite must still exist.
    const inlineSourceId = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
      };
      for (const l of v.renderer.map.getStyle().layers) {
        const m = /^(map-features-\d+):/.exec(l.id);
        if (m) return m[1]!;
      }
      return null;
    });
    expect(inlineSourceId).not.toBeNull();
    await waitForFeatureCount(page, inlineSourceId!, 2);

    // At least one 500-log should have surfaced.
    await expect
      .poll(() => warnings.some((w) => /HTTP 500/.test(w)))
      .toBe(true);
  });

  test('remote mode: unchecking the parent layer hides both fill and circle sub-layers', async ({
    page
  }) => {
    await stubRemoteHost(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    await page.waitForFunction(() => {
      const link = document.querySelector(
        'map-layer[data-testid="lyr-remote"] map-extent map-link[rel="features"]'
      ) as HTMLElement & { shadowRoot: ShadowRoot | null };
      return (link?.shadowRoot?.querySelectorAll('map-feature').length ?? 0) === 3;
    });

    // Toggle the remote layer off; the composite's sub-layers'
    // visibility must go to 'none'.
    await page.evaluate(() => {
      const l = document.querySelector(
        'map-layer[data-testid="lyr-remote"]'
      ) as HTMLElement;
      l.removeAttribute('checked');
    });

    const vis = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getStyle(): { layers: Array<{ id: string; layout?: Record<string, unknown> }> };
            getLayoutProperty(id: string, prop: string): unknown;
          };
        };
      };
      // Find the *remote* composite: the one whose source has the
      // 'Remote point' caption.
      const composites = new Set<string>();
      for (const l of v.renderer.map.getStyle().layers) {
        const m = /^(map-features-\d+):/.exec(l.id);
        if (m) composites.add(m[1]!);
      }
      let remoteId: string | null = null;
      for (const id of composites) {
        const src = (v.renderer.map as unknown as {
          getSource(id: string): {
            serialize(): {
              data?: { features?: Array<{ properties?: { caption?: unknown } }> };
            };
          };
        }).getSource(id);
        const feats = src?.serialize?.().data?.features ?? [];
        if (feats.some((f) => f.properties?.caption === 'Remote point')) {
          remoteId = id;
          break;
        }
      }
      if (!remoteId) return null;
      return {
        fill: v.renderer.map.getLayoutProperty(`${remoteId}:fill`, 'visibility'),
        line: v.renderer.map.getLayoutProperty(`${remoteId}:line`, 'visibility'),
        circle: v.renderer.map.getLayoutProperty(`${remoteId}:circle`, 'visibility')
      };
    });
    expect(vis).toEqual({ fill: 'none', line: 'none', circle: 'none' });
  });

  test('remote mode inside a <map-layer src="…"> shadow graft: initial features render without needing a moveend (upgrade-race regression)', async ({
    page
  }) => {
    // Regression: when a `<map-link rel="features" tref="…">` arrives
    // via a `<map-layer src="…">` shadow graft, the enclosing
    // `<map-extent>` upgrades before its `<map-link>` children.
    // The extent's `connectedCallback` runs `#validateDisabled`
    // which walks link children via `isVisible()` — but on unUpgraded
    // links that method is `undefined`, so the extent flags itself
    // `disabled` for a tick. If `#applyFeatures` then runs the
    // initial fetch while the extent still claims `disabled`, the
    // fetch short-circuits and features only appear after the first
    // moveend re-validates. This test asserts the fetch DOES fire
    // and features DO render on initial load, no moveend required.

    const featuresHost = 'features-race.example.test';
    const layerHost = 'remote-layer-race.example.test';

    await page.route(`**/${featuresHost}/**`, (route: Route) => {
      const url = new URL(route.request().url());
      const z = url.searchParams.get('z') ?? '?';
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: buildMapmlFragment(z)
      });
    });

    // A minimal remote MapML doc that mirrors the shape of a real
    // GeoServer `mapmlusefeatures=true` response: `<map-extent>`
    // containing `<map-input>` set + a single `<map-link
    // rel="features" tref="…">`.
    const remoteDoc = `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Remote layer wrapping remote features</map-title>
  </map-head>
  <map-body>
    <map-extent units="OSMTILE" checked="checked">
      <map-input name="z" type="zoom" min="0" max="18"/>
      <map-input name="w" type="width"/>
      <map-input name="h" type="height"/>
      <map-input name="xmin" type="location" units="gcrs" axis="longitude" position="top-left"/>
      <map-input name="ymin" type="location" units="gcrs" axis="latitude" position="bottom-left"/>
      <map-input name="xmax" type="location" units="gcrs" axis="longitude" position="bottom-right"/>
      <map-input name="ymax" type="location" units="gcrs" axis="latitude" position="top-right"/>
      <map-link rel="features" tref="https://${featuresHost}/mapml?w={w}&amp;h={h}&amp;z={z}&amp;bbox={xmin},{ymin},{xmax},{ymax}"/>
    </map-extent>
  </map-body>
</mapml->`;

    await page.route(`**/${layerHost}/**`, (route: Route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: remoteDoc
      });
    });

    // Track outbound feature-doc requests so we can prove the
    // initial fetch fired (rather than only firing after moveend).
    const featureReqs: string[] = [];
    page.on('request', (req: Request) => {
      const u = req.url();
      if (u.includes(featuresHost)) featureReqs.push(u);
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Sanity: our synthetic doc parses as XML in the browser context
    // (catches template-literal escaping bugs before we blame the race).
    const parseOk = await page.evaluate((body) => {
      const doc = new DOMParser().parseFromString(body, 'text/xml');
      const err = doc.querySelector('parsererror');
      return err === null ? 'ok' : err.textContent ?? 'unknown parse error';
    }, remoteDoc);
    expect(parseOk).toBe('ok');

    // Programmatically add the remote layer — matches the paste path
    // (`viewer.insertAdjacentHTML('beforeend', '<map-layer src="…">')`).
    await page.evaluate((src) => {
      const viewer = document.querySelector('mapml-viewer')!;
      viewer.insertAdjacentHTML(
        'beforeend',
        `<map-layer data-testid="lyr-remote-features-race" src="${src}" checked></map-layer>`
      );
    }, `https://${layerHost}/states.mapml`);

    // The features fetch must fire without any user interaction. If
    // the race regresses, this poll times out — the fetch would only
    // happen after the first user pan. Timeout is generous (10s) to
    // absorb the chain: layer fetch → parse → graft → link upgrade →
    // extent revalidate → link fetch.
    await expect
      .poll(() => featureReqs.length, { timeout: 10000 })
      .toBeGreaterThan(0);

    // And features should actually render into the layer's
    // aggregated source.
    await page.waitForFunction(
      () => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              getStyle(): { layers: Array<{ id: string }> };
              getSource(id: string): {
                serialize?(): { data?: { features?: unknown[] } };
              } | undefined;
            };
          };
        };
        // Find any composite feature source that has our remote-
        // fragment features in it.
        for (const layer of v.renderer.map.getStyle().layers) {
          const m = /^(map-features-\d+):fill$/.exec(layer.id);
          if (!m) continue;
          const src = v.renderer.map.getSource(m[1]!);
          const feats = src?.serialize?.().data?.features ?? [];
          if (feats.length >= 3) return true;
        }
        return false;
      },
      undefined,
      { timeout: 10000 }
    );
  });
});

test.describe('<map-link rel="features"> — upstream test parity', () => {
  test('remote-mode graft filters out <map-extent> from the fetched fragment (recursion guard, MapML.js templatedFeaturesOrTilesLayer parity)', async ({
    page
  }) => {
    // Upstream regression: a MapML fragment served by a `rel="features"`
    // host might include `<map-extent>` alongside features (e.g. the
    // author copy-pasted a full doc). Grafting the extent into the
    // link's shadow root would recursively install its own templated
    // layer + fire further fetches, an infinite recursion the upstream
    // `TemplatedFeaturesOrTilesLayer._onMoveEnd` selector explicitly
    // guards against.
    //
    // Our source query in `MapLink.#fetchFeaturesForView` follows
    // MapML.js verbatim: it picks up `map-head > map-link`,
    // `map-body > map-link`, `map-head > map-meta`, `map-body > map-meta`,
    // `map-head > map-style`, `map-body > map-style`, `map-tile`, and
    // `map-feature` — but NOT `map-extent`. This test pins that the
    // link's shadow root ends up without any grafted `<map-extent>`.
    await page.route('**/features.example.test/**', (route: Route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/mapml',
        body: `<?xml version="1.0" encoding="UTF-8"?>
<mapml- xmlns="http://www.w3.org/1999/xhtml">
  <map-head>
    <map-title>Fragment with a stray extent</map-title>
  </map-head>
  <map-body>
    <map-extent units="OSMTILE" checked="checked">
      <map-input name="z" type="zoom" min="0" max="18"></map-input>
      <map-link rel="tile" tref="https://tile.openstreetmap.org/{z}/{x}/{y}.png"></map-link>
    </map-extent>
    <map-feature id="graft-a">
      <map-featurecaption>A</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-point><map-coordinates>-75 45</map-coordinates></map-point>
      </map-geometry>
    </map-feature>
    <map-feature id="graft-b">
      <map-featurecaption>B</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-point><map-coordinates>-74 44</map-coordinates></map-point>
      </map-geometry>
    </map-feature>
    <map-feature id="graft-c">
      <map-featurecaption>C</map-featurecaption>
      <map-geometry cs="gcrs">
        <map-point><map-coordinates>-73 43</map-coordinates></map-point>
      </map-geometry>
    </map-feature>
  </map-body>
</mapml->`
      });
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Wait until the remote graft has landed and produced its three
    // features on the enclosing layer's aggregated source.
    await page.waitForFunction(() => {
      const link = document
        .querySelector('[data-testid="lyr-remote"]')!
        .querySelector('map-link[rel="features"]') as Element & {
        shadowRoot: ShadowRoot | null;
      };
      const featCount =
        link.shadowRoot?.querySelectorAll('map-feature').length ?? 0;
      return featCount === 3;
    });

    const state = await page.evaluate(() => {
      const link = document
        .querySelector('[data-testid="lyr-remote"]')!
        .querySelector('map-link[rel="features"]') as Element & {
        shadowRoot: ShadowRoot | null;
      };
      const root = link.shadowRoot!;
      return {
        featureCount: root.querySelectorAll('map-feature').length,
        extentCount: root.querySelectorAll('map-extent').length,
        directFeatureIds: [...root.querySelectorAll('map-feature')]
          .map((f) => f.id)
          .sort()
      };
    });

    // Features grafted; extent NOT grafted (the recursion guard).
    expect(state.featureCount).toBe(3);
    expect(state.extentCount).toBe(0);
    expect(state.directFeatureIds).toEqual(['graft-a', 'graft-b', 'graft-c']);
  });

  test('remote-mode refetch reuses the same MapLibre feature source across zoom / pan (renderer cleanup fidelity, MapML.js templatedFeaturesCleanup parity)', async ({
    page
  }) => {
    // Upstream test asserts "one templated-layer SVG at a time" after
    // a zoom sequence — i.e. the renderer replaces the previous
    // draw instead of stacking. Our port aggregates features per
    // `<map-layer>` into a single MapLibre GeoJSON source, so the
    // corresponding invariant is: across arbitrarily many moveend-
    // driven refetches, the count + identity of `map-features-N`
    // composite source ids on the map style is stable. If the code
    // path ever regressed to `addSource(new-id, …)` per fetch, the
    // set would grow.
    await stubRemoteHost(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Fixture has two layers (remote + inline) → exactly two
    // composite feature source ids once both have painted.
    await page.waitForFunction(
      () => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getStyle(): { layers: Array<{ id: string }> } } };
        };
        const composites = new Set<string>();
        for (const l of v.renderer.map.getStyle().layers) {
          const m = /^(map-features-\d+):(fill|line|circle)$/.exec(l.id);
          if (m) composites.add(m[1]!);
        }
        return composites.size === 2;
      },
      undefined,
      { timeout: 10000 }
    );

    const initialIds = await featureSourceIds(page);
    expect(initialIds).toHaveLength(2);

    // Drive three moveend cycles: zoom in, pan east, zoom out. Each
    // should trigger a fresh fetch on the remote link + a fresh
    // aggregated-source rebuild on each layer.
    for (const step of [
      { center: [-74, 45] as [number, number], zoom: 5 },
      { center: [-72, 44] as [number, number], zoom: 5 },
      { center: [-75, 45] as [number, number], zoom: 4 }
    ]) {
      await page.evaluate((s) => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: {
            map: {
              jumpTo(o: { center: [number, number]; zoom: number }): void;
              once(e: string, cb: () => void): void;
            };
          };
        };
        v.renderer.map.jumpTo({ center: s.center, zoom: s.zoom });
      }, step);
      // Give the remote fetch + graft + rebuild a chance to settle.
      await page.evaluate(async () => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { once(e: string, cb: () => void): void } };
        };
        await new Promise<void>((resolve) =>
          v.renderer.map.once('idle', resolve)
        );
      });
    }

    // Source-id set unchanged: no growth, same identities.
    const finalIds = await featureSourceIds(page);
    expect(finalIds).toEqual(initialIds);
  });

  test('a bounded features layer becomes disabled when panned out of its declared bounds (templatedFeatures case b parity)', async ({
    page
  }) => {
    // Port of MapML.js templatedFeatures.test.js's "templated features
    // disabled when panned out of bounds". The bounded layer's extent
    // is constrained to an eastern-Canada bbox via <map-meta
    // name="extent">, so it renders at the fixture's initial view but
    // must flip `disabled` once the viewport no longer overlaps those
    // bounds. Cloned from a <template> so it doesn't perturb the other
    // tests' source/feature counts.
    await stubRemoteHost(page);
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await page.evaluate(() => {
      const tpl = document.querySelector(
        'template[data-testid="bounded-features"]'
      ) as HTMLTemplateElement;
      const viewer = document.querySelector('mapml-viewer') as HTMLElement;
      viewer.appendChild(tpl.content.cloneNode(true));
    });

    const bounded = page.locator('map-layer[data-testid="lyr-bounded"]');
    await bounded.waitFor({ state: 'attached' });

    // Enabled at the initial in-bounds view (lat 45, lon -75).
    await expect
      .poll(() =>
        bounded.evaluate((el) => (el as unknown as { disabled: boolean }).disabled)
      )
      .toBe(false);

    // Pan far away — Sydney, Australia — outside the eastern-Canada
    // bbox. The layer's sole (features) template no longer overlaps
    // the viewport, so the extent + layer must go disabled.
    await page.evaluate(async () => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            jumpTo(o: { center: [number, number]; zoom: number }): void;
            once(e: string, cb: () => void): void;
            isMoving(): boolean;
          };
        };
      };
      v.renderer.map.jumpTo({ center: [151.21, -33.87], zoom: 6 });
      if (v.renderer.map.isMoving()) {
        await new Promise<void>((r) => v.renderer.map.once('moveend', r));
      }
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });

    await expect
      .poll(() =>
        bounded.evaluate((el) => (el as unknown as { disabled: boolean }).disabled)
      )
      .toBe(true);

    // The layer-control checkbox for the disabled layer is inert.
    await page.locator('mapml-viewer .mapml-layer-control').hover();
    const fieldset = page
      .locator('mapml-viewer')
      .locator('fieldset.mapml-layer-item', { hasText: 'Bounded features' });
    await expect(fieldset).toHaveClass(/mapml-layer-item-disabled/);
    const checkbox = fieldset.locator('input[type="checkbox"]').first();
    await expect(checkbox).toBeDisabled();
  });
});
