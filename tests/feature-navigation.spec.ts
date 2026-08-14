import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Port of MapML.js's
 * [`test/e2e/core/featureNavigation.test.js`](../../MapML.js/test/e2e/core/featureNavigation.test.js).
 *
 * Upstream has 4 tests; the first three overlap with keyboard-focus
 * coverage already in [tests/map-feature.spec.ts](map-feature.spec.ts):
 *
 *   - **Upstream test 1** ("Tab focuses inline features") \u2014 covered by
 *     `the tabindex="0" focus proxy is the first tab stop after the
 *     map canvas` + `ArrowDown / ArrowRight moves focus to the next
 *     feature; ArrowUp / ArrowLeft to the previous`.
 *   - **Upstream test 3** ("arrow down goes to first feature") \u2014
 *     covered by `arrow-key navigation wraps at both ends of the
 *     focus list`.
 *
 * This file ports the two behaviours that don't have a home yet:
 *
 *   - **Upstream test 2** ("Tab focuses fetched features") \u2014
 *     features that land in a `<map-layer>`'s aggregated source via
 *     an *async* pipeline (upstream: `<map-layer src="\u2026">`; port:
 *     `<map-link rel="features" tref="\u2026">`) must also be reachable
 *     via Tab + arrow keys, not just inline `<map-feature>` children.
 *     The proxy container has to reflect the source *after* the
 *     remote fetch resolves.
 *   - **Upstream test 4** ("Center feature is always refocused") \u2014
 *     after arrow-navigating away from the initial (nearest-to-centre)
 *     proxy, Shift+Tab out of the container and Tab back in must
 *     land on the *nearest-to-centre* proxy again, not on the
 *     arrow-navigated one. Mirrors MapML.js's `FeatureIndex`
 *     `mapkeyboardfocused` recompute: each fresh canvas \u2192 features
 *     Tab-in starts at the closest feature to the map centre. Port
 *     implementation: `FeatureFocusIndex#onFocusOut` resets
 *     `#currentIndex = 0` (and repromotes `sorted[0].proxy.tabIndex
 *     = 0`) whenever focus leaves the container fully.
 */

// Reuses the map-feature.html fixture for the "center refocused"
// case \u2014 it has three inline features in view at zoom 4, which is
// enough for arrow-nav + tab-out + tab-in to be observable.
const INLINE_FIXTURE = '/demo/map-feature.html';

// The link-features.html fixture has both an inline
// <map-link rel="features"> layer AND a remote one with a `tref`
// pointing at the fake host we stub below. Reusing it means the
// remote fetch machinery is exercised by the existing pipeline (no
// duplicated route interception, no bespoke fixture).
const LINK_FIXTURE = '/demo/link-features.html';

// Same MapML fragment shape as [link-features.spec.ts](link-features.spec.ts)'s
// `buildMapmlFragment` \u2014 three features (Point, LineString, Polygon)
// at obviously-distinct GCRS coordinates so we can identify them by
// caption when they surface as focus proxies. Duplicated here so the
// two spec files stay independently readable.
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
      renderer: {
        map: { loaded(): boolean; once(e: string, cb: () => void): void };
      };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

/**
 * Read the ordered aria-label list for every currently-mounted
 * focus proxy in the viewer's shadow root. The order is
 * `FeatureFocusIndex`'s sorted (distance-from-centre) order, which
 * is what tab / arrow-key navigation walks through.
 */
async function proxyLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const viewer = document.querySelector('mapml-viewer');
    return Array.from(
      viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
        '.mapml-feature-focus-proxy'
      ) ?? []
    ).map((b) => b.getAttribute('aria-label') ?? '');
  });
}

async function activeProxyLabel(page: Page): Promise<string> {
  return page.evaluate(() => {
    const viewer = document.querySelector('mapml-viewer');
    const active = viewer?.shadowRoot?.activeElement as HTMLElement | null;
    return active?.getAttribute('aria-label') ?? '';
  });
}

test.describe('feature navigation (parity with MapML.js featureNavigation.test.js)', () => {
  test('Tab focuses fetched features (upstream test 2)', async ({ page }) => {
    // Port note: MapML.js's original test loads a whole US-states
    // MapML via `<map-layer src="\u2026">` and expects arrow-nav to
    // walk Vermont \u2192 NY \u2192 NH \u2192 Massachusetts (sorted by
    // distance from the map centre). Our equivalent async ingest
    // point is `<map-link rel="features" tref="\u2026">`; once its
    // fetched response is grafted, the enclosing `<map-layer>`
    // rebuilds its aggregated GeoJSON source and
    // `FeatureFocusIndex.setFeatureFocusItems` picks the fetched
    // features up alongside the inline ones. The invariant we
    // assert is the same: **fetched features are keyboard-reachable
    // exactly like inline ones**.
    await stubRemoteHost(page);
    await page.goto(LINK_FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);

    // Wait until both remote features (3) AND inline features (2)
    // have surfaced as focus proxies. Remote fetch is async so we
    // can't rely on a single microtask flush.
    await page.waitForFunction(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll(
        '.mapml-feature-focus-proxy'
      );
      return (proxies?.length ?? 0) === 5;
    });

    // Every fetched feature has a proxy with its <map-featurecaption>
    // surfaced as the accessible name.
    const labels = await proxyLabels(page);
    expect(labels).toEqual(
      expect.arrayContaining(['Remote point', 'Remote line', 'Remote polygon'])
    );

    // Focus the initial tab stop (the nearest-to-centre proxy).
    // Then walk the ring with ArrowDown \u2014 every fetched feature must
    // be reachable in some rotation.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = viewer?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });

    const visited = new Set<string>();
    visited.add(await activeProxyLabel(page));
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowDown');
      visited.add(await activeProxyLabel(page));
    }
    // All three remote features have been reached by arrow-nav.
    expect(visited).toEqual(
      expect.objectContaining({
        size: expect.any(Number)
      })
    );
    for (const label of ['Remote point', 'Remote line', 'Remote polygon']) {
      expect(visited.has(label)).toBe(true);
    }
  });

  test('Center feature is always refocused after Tab-out + Tab-in (upstream test 4)', async ({
    page
  }) => {
    // Port note: MapML.js's `FeatureIndex` re-picks the
    // nearest-to-centre feature on every `mapkeyboardfocused`
    // event, so a fresh canvas \u2192 features tab-in always lands on
    // the "center" feature regardless of where a previous
    // interaction left arrow-key nav. Port equivalent: our
    // `FeatureFocusIndex#onFocusOut` resets `#currentIndex = 0`
    // whenever focus leaves the container fully; the next
    // browser-driven Tab-in then lands on `sorted[0]` (nearest to
    // the map centre) rather than the arrow-navigated proxy.
    await page.goto(INLINE_FIXTURE, { waitUntil: 'networkidle' });
    await waitForMapReady(page);
    // Let the focus-index microtask publish its proxies (same
    // pattern as map-feature.spec.ts's arrow-nav tests).
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );

    // The nearest-to-centre proxy is Ottawa (fixture centre is
    // -75.7, 45.4). Capture it up front so the "refocused" check is
    // by identity, not by relying on a specific arrow-nav sequence.
    const centerLabel = await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = viewer?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      return btn?.getAttribute('aria-label') ?? '';
    });
    expect(centerLabel).toBe('Ottawa');

    // Focus the center proxy, then arrow-navigate off it twice \u2014
    // matches upstream `ArrowDown` x2. The proxy we land on must
    // NOT be the center one, or the "refocused" assertion later is
    // vacuously true.
    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer');
      const btn = viewer?.shadowRoot?.querySelector<HTMLButtonElement>(
        '.mapml-feature-focus-proxy[tabindex="0"]'
      );
      btn?.focus();
    });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const afterArrowNav = await activeProxyLabel(page);
    expect(afterArrowNav).not.toBe(centerLabel);

    // Shift+Tab out of the feature layer (Playwright walks the
    // browser's real tab order across shadow boundaries), then Tab
    // back in. After the round-trip, the browser's tab stop should
    // land on whichever proxy currently carries `tabindex="0"` \u2014
    // and `#onFocusOut` has reset that back to the center proxy.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');

    const refocused = await activeProxyLabel(page);
    expect(refocused).toBe(centerLabel);
  });
});
