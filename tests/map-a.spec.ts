import { expect, test, type Page } from './hermetic-test';

/**
 * Element-level + link-dispatch tests for `<map-a>`.
 *
 * Coverage:
 *   1. Custom element upgrade + attribute reflection (`href` / `target`
 *      / `type` / `inplace`).
 *   2. `<map-a>`-wrapped shapes emit into the layer's aggregated
 *      GeoJSON with `linkHref` / `linkTarget` / `linkType` baked
 *      into `properties`.
 *   3. Mouse-click on a linked feature dispatches via
 *      `handleFeatureLink` — pan-only fragment (`#z,lon,lat`) pans
 *      the viewer instead of opening the properties popup.
 *   4. Keyboard Enter on a focused link proxy fires the same
 *      dispatch (mirrors MapML.js's `Path.attachLinkHandler`
 *      keypress branch).
 *   5. Halifax (no link, has `<map-properties>`) still opens the
 *      properties popup — link precedence is per-feature, not global.
 *   6. Layer-append variants — `_blank` (non-html) appends a new
 *      `<map-layer src=…>` at the end of the viewer, `_parent`
 *      replaces every sibling with the new layer, `_self` (default)
 *      replaces just the owning layer in place.
 *   7. Sub-part links — a `<map-a>` run inside `<map-coordinates>` and a
 *      `<map-a>`-wrapped `<map-geometrycollection>` member are focus
 *      stops (role `link`) of their own; Enter follows the sub-part's
 *      link, zooming to the new layer unless the link is `inplace`.
 *
 * Fixtures:
 *   - [demo/map-a.html](../demo/map-a.html) — linked features
 *     covering every `target` branch of `handleFeatureLink`.
 *   - [demo/data/map-a-target.mapml](../demo/data/map-a-target.mapml)
 *     — minimal `text/mapml` target for the `_blank` / `_parent` /
 *     `_self` traversals (grafts a `<map-title>` so the resulting
 *     layer is identifiable).
 *
 * Deferred:
 *   - Link-preview hover toast (`.mapml-link-preview`).
 *   - Visited-state styling.
 */

const FIXTURE = '/demo/map-a.html';

async function waitForMapReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Two feature layers (OSM tiles + linked features).
  await page.waitForFunction(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer?: { map?: { getStyle?(): { layers?: Array<{ id: string }> } | undefined } };
    };
    const layers = v?.renderer?.map?.getStyle?.()?.layers ?? [];
    const composites = new Set<string>();
    for (const l of layers) {
      const m = /^(map-features-\d+):/.exec(l.id);
      if (m) composites.add(m[1]!);
    }
    return composites.size === 1;
  });
}

test.describe('<map-a>', () => {
  test('registers as a custom element with expected attribute reflection', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    const info = await page.evaluate(() => {
      const ctor = customElements.get('map-a');
      const a = document.querySelector<HTMLElement>(
        '[data-testid="ottawa"] map-a'
      );
      const anyA = a as unknown as {
        href: string;
        target: string;
        type: string;
        inplace: boolean;
      };
      return {
        defined: Boolean(ctor),
        // MapA extends HTMLElement, not the built-in HTMLAnchorElement,
        // so `instanceof HTMLAnchorElement` is intentionally false —
        // it's an HTMLUnknownElement-upgraded custom element.
        isElement: a instanceof HTMLElement,
        href: anyA.href,
        target: anyA.target,
        type: anyA.type,
        inplace: anyA.inplace
      };
    });
    expect(info.defined).toBe(true);
    expect(info.isElement).toBe(true);
    expect(info.href).toBe('https://en.wikipedia.org/wiki/Ottawa');
    expect(info.target).toBe('_blank');
    expect(info.type).toBe('text/html');
    expect(info.inplace).toBe(false);

    // Setter round-trip: writing to `.href` reflects to the attribute
    // (fixes an MapML.js upstream bug where the setter recursed
    // infinitely into itself).
    const setterCheck = await page.evaluate(() => {
      const a = document.querySelector<HTMLElement>(
        '[data-testid="ottawa"] map-a'
      );
      const anyA = a as unknown as { href: string; inplace: boolean };
      anyA.href = 'https://example.org/';
      const readBack = anyA.href;
      const attrRead = a?.getAttribute('href');
      anyA.inplace = true;
      const inplaceAttrPresent = a?.hasAttribute('inplace') ?? false;
      anyA.inplace = false;
      const inplaceAttrCleared = a?.hasAttribute('inplace') ?? true;
      return { readBack, attrRead, inplaceAttrPresent, inplaceAttrCleared };
    });
    expect(setterCheck.readBack).toBe('https://example.org/');
    expect(setterCheck.attrRead).toBe('https://example.org/');
    expect(setterCheck.inplaceAttrPresent).toBe(true);
    expect(setterCheck.inplaceAttrCleared).toBe(false);
  });

  test('emits linkHref / linkTarget / linkType into the aggregated GeoJSON source', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Reach into the layer's aggregated FeatureCollection and pick
    // out the entries for the three linked features.
    const features = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: {
            getStyle(): { layers: Array<{ id: string }> };
            getSource(id: string): {
              serialize?(): { data?: { features?: Array<Record<string, unknown>> } };
            } | undefined;
          };
        };
      };
      const style = v.renderer.map.getStyle();
      const compositeId = style.layers
        .map((l) => /^(map-features-\d+):/.exec(l.id)?.[1])
        .find((id) => id !== undefined) as string;
      const data = v.renderer.map.getSource(compositeId)?.serialize?.().data;
      const feats = (data?.features ?? []) as Array<{
        properties: Record<string, unknown>;
      }>;
      return feats.map((f) => ({
        caption: String(f.properties.caption ?? ''),
        linkHref: (f.properties.linkHref as string | undefined) ?? null,
        linkTarget: (f.properties.linkTarget as string | undefined) ?? null,
        linkType: (f.properties.linkType as string | undefined) ?? null,
        propertiesHtml:
          (f.properties.propertiesHtml as string | undefined) ?? null
      }));
    });

    const byCaption = new Map(features.map((f) => [f.caption, f]));

    const toronto = byCaption.get('Toronto (pan-only link)');
    expect(toronto).toBeDefined();
    expect(toronto!.linkHref).toBe('#8,-79.38,43.65');
    expect(toronto!.linkTarget).toBeNull();
    expect(toronto!.linkType).toBeNull();

    const ottawa = byCaption.get('Ottawa (opens new tab)');
    expect(ottawa).toBeDefined();
    expect(ottawa!.linkHref).toBe('https://en.wikipedia.org/wiki/Ottawa');
    expect(ottawa!.linkTarget).toBe('_blank');
    expect(ottawa!.linkType).toBe('text/html');

    const montreal = byCaption.get('Montréal (whole-window nav)');
    expect(montreal).toBeDefined();
    expect(montreal!.linkHref).toBe('https://en.wikipedia.org/wiki/Montreal');
    expect(montreal!.linkTarget).toBe('_top');

    // Halifax has properties but no link → linkHref is not baked.
    const halifax = byCaption.get('Halifax (properties popup only)');
    expect(halifax).toBeDefined();
    expect(halifax!.linkHref).toBeNull();
    expect(halifax!.propertiesHtml).toContain('No link on this feature');
  });

  test('keyboard Enter on a pan-only `<map-a>` link pans the viewer', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Direct-focus the Toronto proxy so we don't have to guess the
    // arrow-key order.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
        '.mapml-feature-focus-proxy'
      );
      const target = Array.from(proxies ?? []).find((p) =>
        (p.getAttribute('aria-label') ?? '').startsWith('Toronto')
      );
      target?.focus();
    });

    const before = await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { getCenter(): { lng: number; lat: number } }; getZoom(): number };
      };
      const c = v.renderer.map.getCenter();
      return { lng: c.lng, lat: c.lat, zoom: v.renderer.getZoom() };
    });
    // Sanity: initial view is close to the fixture's `lat=45.4 lon=-75.7 zoom=3`.
    expect(before.zoom).toBeCloseTo(3, 0);

    await page.keyboard.press('Enter');

    // After Enter, jumpTo(#8,-79.38,43.65) should pan + zoom.
    await expect
      .poll(async () => {
        const c = await page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as unknown as {
            renderer: {
              map: { getCenter(): { lng: number; lat: number } };
              getZoom(): number;
            };
          };
          const center = v.renderer.map.getCenter();
          return { lng: center.lng, lat: center.lat, zoom: v.renderer.getZoom() };
        });
        return `${c.zoom.toFixed(0)}|${c.lng.toFixed(2)}|${c.lat.toFixed(2)}`;
      })
      .toBe('8|-79.38|43.65');

    // No content popup was opened by the pan-only link (matches
    // MapML.js's `justPan` branch — no `<map-layer>` insert, no popup).
    const popupOpen = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      return Boolean(
        viewer?.shadowRoot?.querySelector(
          '.maplibregl-popup .mapml-popup-content'
        )
      );
    });
    expect(popupOpen).toBe(false);
  });

  test('keyboard Enter on a `_blank` + text/html `<map-a>` calls window.open', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Stub `window.open` so we can assert the URL without actually
    // opening a browser tab.
    await page.evaluate(() => {
      const opens: string[] = [];
      (window as unknown as { __opens: string[] }).__opens = opens;
      window.open = ((url?: string | URL) => {
        opens.push(String(url ?? ''));
        return null;
      }) as typeof window.open;
    });

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
        '.mapml-feature-focus-proxy'
      );
      const target = Array.from(proxies ?? []).find((p) =>
        (p.getAttribute('aria-label') ?? '').startsWith('Ottawa')
      );
      target?.focus();
    });

    await page.keyboard.press('Enter');

    const opens = await page.evaluate(
      () => (window as unknown as { __opens: string[] }).__opens
    );
    expect(opens).toEqual(['https://en.wikipedia.org/wiki/Ottawa']);
  });

  test('keyboard Enter on a `<map-a target="_top">` navigates the top window', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Point the `_top` link at a same-origin URL so we can observe
    // the top-window navigation via `page.url()` without leaving the
    // test host. Chromium refuses `Object.defineProperty(window,
    // 'location', …)`, so mutating the fixture is the simplest way
    // to exercise the `window.location.href = href` code path.
    await page.evaluate(() => {
      const a = document.querySelector<HTMLElement>(
        '[data-testid="montreal"] map-a'
      );
      a?.setAttribute('href', '/demo/index.html');
    });

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
        '.mapml-feature-focus-proxy'
      );
      const target = Array.from(proxies ?? []).find((p) =>
        (p.getAttribute('aria-label') ?? '').startsWith('Montréal')
      );
      target?.focus();
    });

    const navigation = page.waitForURL(/\/demo\/index\.html$/);
    await page.keyboard.press('Enter');
    await navigation;
    expect(page.url()).toMatch(/\/demo\/index\.html$/);
  });

  test('keyboard Enter on a non-linked feature opens the properties popup', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
        '.mapml-feature-focus-proxy'
      );
      const target = Array.from(proxies ?? []).find((p) =>
        (p.getAttribute('aria-label') ?? '').startsWith('Halifax')
      );
      target?.focus();
    });

    await page.keyboard.press('Enter');

    // The properties popup opens with the feature caption in the h3.
    const heading = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const h = viewer?.shadowRoot?.querySelector<HTMLElement>(
        '.maplibregl-popup .mapml-popup-content h3'
      );
      return h?.textContent ?? null;
    });
    expect(heading).toBe('Halifax (properties popup only)');
  });

  // ------------------------------------------------------------------
  // Layer-append variants (`_blank` non-html, `_parent`, `_self`)
  // ------------------------------------------------------------------

  /**
   * Focus a `<map-feature>`'s focus-proxy by data-testid + press
   * Enter. Extracted so the three layer-append tests below don't
   * repeat the same proxy-locate + focus + keypress dance.
   *
   * The FeatureFocusIndex builds proxies with an aria-label taken
   * from the feature's `<map-featurecaption>`; we match by
   * `caption.startsWith(prefix)` so the tests don't have to spell
   * out the whole (parenthesised, punctuated) caption.
   */
  async function pressEnterOn(page: Page, captionPrefix: string): Promise<void> {
    await page.evaluate((prefix) => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
        '.mapml-feature-focus-proxy'
      );
      const target = Array.from(proxies ?? []).find((p) =>
        (p.getAttribute('aria-label') ?? '').startsWith(prefix)
      );
      target?.focus();
    }, captionPrefix);
    await page.keyboard.press('Enter');
  }

  /**
   * Wait for a `<map-layer src="/demo/data/map-a-target.mapml">`
   * (freshly appended by a link traversal) to finish fetching +
   * grafting its `<map-title>` into the shadow root. The traversal
   * pipeline is async: the layer is inserted synchronously, but
   * `whenReady()` on it resolves only after the fetch parses and the
   * `<map-head>` / `<map-body>` children graft.
   */
  async function waitForTraversalTarget(page: Page): Promise<void> {
    await page.waitForFunction(() => {
      const layer = document.querySelector<HTMLElement & { shadowRoot: ShadowRoot | null }>(
        'map-layer[src="/demo/data/map-a-target.mapml"]'
      );
      if (!layer) return false;
      const title = layer.shadowRoot?.querySelector('map-title');
      return title !== null && title !== undefined;
    });
  }

  test('`_blank` (non-html) appends a new `<map-layer src=…>` at the end of the viewer', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    const layersBefore = await page.evaluate(() =>
      Array.from(document.querySelectorAll('map-layer')).map(
        (l) => l.getAttribute('label') ?? ''
      )
    );
    expect(layersBefore).toEqual(['OpenStreetMap', 'Linked features']);

    await pressEnterOn(page, 'Sudbury');
    await waitForTraversalTarget(page);

    const layersAfter = await page.evaluate(() =>
      Array.from(document.querySelectorAll('map-layer')).map((l) => ({
        label: l.getAttribute('label') ?? '',
        src: l.getAttribute('src'),
        // Shadow-grafted title reflects the fetched fixture's
        // `<map-title>` — used as `label` for a src-mode layer.
        shadowTitle:
          (l as HTMLElement & { shadowRoot: ShadowRoot | null }).shadowRoot?.querySelector(
            'map-title'
          )?.textContent?.trim() ?? null
      }))
    );
    // Original two survive; the new remote layer is appended at the end.
    expect(layersAfter).toHaveLength(3);
    expect(layersAfter[0]!.label).toBe('OpenStreetMap');
    expect(layersAfter[1]!.label).toBe('Linked features');
    expect(layersAfter[2]!.src).toBe('/demo/data/map-a-target.mapml');
    expect(layersAfter[2]!.shadowTitle).toBe('Map-a target layer');
  });

  test('`_parent` removes every sibling `<map-layer>` and replaces the owning layer with the new one', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await pressEnterOn(page, 'Vancouver');
    await waitForTraversalTarget(page);

    const layersAfter = await page.evaluate(() =>
      Array.from(document.querySelectorAll('map-layer')).map((l) => ({
        label: l.getAttribute('label') ?? '',
        src: l.getAttribute('src'),
        shadowTitle:
          (l as HTMLElement & { shadowRoot: ShadowRoot | null }).shadowRoot?.querySelector(
            'map-title'
          )?.textContent?.trim() ?? null
      }))
    );
    // Only the freshly-traversed layer survives.
    expect(layersAfter).toHaveLength(1);
    expect(layersAfter[0]!.src).toBe('/demo/data/map-a-target.mapml');
    expect(layersAfter[0]!.shadowTitle).toBe('Map-a target layer');
  });

  test('`_self` (default) replaces just the owning `<map-layer>` in place', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    await pressEnterOn(page, 'Winnipeg');
    await waitForTraversalTarget(page);

    const layersAfter = await page.evaluate(() =>
      Array.from(document.querySelectorAll('map-layer')).map((l) => ({
        label: l.getAttribute('label') ?? '',
        src: l.getAttribute('src'),
        shadowTitle:
          (l as HTMLElement & { shadowRoot: ShadowRoot | null }).shadowRoot?.querySelector(
            'map-title'
          )?.textContent?.trim() ?? null
      }))
    );
    // OSM stays in slot 0; the linked-features layer is replaced
    // in place by the remote target, which now occupies slot 1.
    expect(layersAfter).toHaveLength(2);
    expect(layersAfter[0]!.label).toBe('OpenStreetMap');
    expect(layersAfter[1]!.src).toBe('/demo/data/map-a-target.mapml');
    expect(layersAfter[1]!.shadowTitle).toBe('Map-a target layer');
  });

  test('sub-part links are focus stops of their own, exposed as links', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    const stops = await page.evaluate(() =>
      Array.from(
        document
          .querySelector('mapml-viewer')
          ?.shadowRoot?.querySelectorAll('.mapml-feature-focus-proxy') ?? []
      )
        .map((p) => `${p.getAttribute('aria-label')}|${p.getAttribute('role')}`)
        .filter((s) => /^(Sub-part links|Corner link|Inplace point)\|/.test(s))
        .sort()
    );
    // The feature itself keeps its popup (a button); each sub-part links.
    expect(stops).toEqual(['Corner link|link', 'Inplace point|link', 'Sub-part links|null']);
  });

  test('Enter on an inplace sub-part adds its layer without moving the map', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    const center = (): Promise<string> =>
      page.evaluate(() => {
        const v = document.querySelector('mapml-viewer') as unknown as {
          renderer: { map: { getCenter(): { lng: number; lat: number } }; getZoom(): number };
        };
        const c = v.renderer.map.getCenter();
        return `${v.renderer.getZoom().toFixed(2)}|${c.lng.toFixed(4)}|${c.lat.toFixed(4)}`;
      });
    const before = await center();
    await pressEnterOn(page, 'Inplace point');
    await waitForTraversalTarget(page);
    await page.evaluate(async () => {
      const layer = document.querySelector('map-layer[src="/demo/data/map-a-target.mapml"]') as
        | (HTMLElement & { whenReady(): Promise<void> })
        | null;
      await layer?.whenReady();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(await center()).toBe(before);
  });

  test('Enter on a sub-part link inside <map-coordinates> zooms to the layer it adds', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    await pressEnterOn(page, 'Corner link');
    // MapML.js `Util._handleLink`: once the new layer is ready, the map
    // zooms to it (its extent is centred on -95, 45).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const v = document.querySelector('mapml-viewer') as unknown as {
            renderer: { map: { getCenter(): { lng: number } } };
          };
          return Math.round(v.renderer.map.getCenter().lng);
        })
      )
      .toBe(-95);
    const layers = await page.evaluate(() =>
      Array.from(document.querySelectorAll('map-layer')).map((l) => l.getAttribute('src'))
    );
    expect(layers.at(-1)).toBe('/demo/data/map-a-target-extent.mapml');
  });
});
