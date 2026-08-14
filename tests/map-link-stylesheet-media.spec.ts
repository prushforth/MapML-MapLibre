import { expect, test, type Page } from '@playwright/test';

/**
 * `<map-link rel="stylesheet" media="…">` — media-query gate on an
 * external CSS contributor. Ports MapML.js's
 * `test/e2e/elements/map-link/map-link-stylesheet-media.test.js` shape
 * onto MapML-MapLibre.
 *
 * Under the hood this is entirely a **test-only slice**: the
 * `<map-link>` element already ships a `media`-attribute gate
 * (see [src/elements/map-link.ts](../src/elements/map-link.ts) —
 * `#registerMediaQuery` sets `this.disabled = !mql.matches`), and the
 * `rel="stylesheet"` branch already registers itself with the layer's
 * style aggregator via `#stylesheetContributor` — teardown +
 * re-register happens via the shared `#apply()` / `#teardown()`
 * lifecycle when `disabled` flips. So the port just proves the
 * behaviour end-to-end.
 *
 * Fixture: [demo/map-link-stylesheet-media.html](../demo/map-link-stylesheet-media.html).
 * Assertions read MapLibre's compiled `fill-color` expression
 * (baseline `#3388ff` when the contributor is inactive; contains
 * `#ff0000` when active) instead of comparing image snapshots.
 */

const FIXTURE = '/demo/map-link-stylesheet-media.html';
const STYLESHEET_URL = 'https://stylesheet.example.test/red.css';
const RED_STYLESHEET_BODY = '.restaurant { fill: #ff0000; }';

/** Baseline paint value for MapLibre's fill sub-layer. */
const BASELINE_FILL = '#3388ff';

async function waitForComposite(page: Page): Promise<string> {
  const handle = await page.waitForFunction(() => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer?: { map?: { getStyle?(): { layers?: Array<{ id: string }> } } };
    };
    const layers = v?.renderer?.map?.getStyle?.()?.layers ?? [];
    for (const l of layers) {
      const m = /^(map-features-\d+):fill$/.exec(l.id);
      if (m) return m[1];
    }
    return null;
  });
  return (await handle.jsonValue()) as string;
}

async function readFillColor(page: Page, composite: string): Promise<unknown> {
  return page.evaluate(
    (id) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getPaintProperty(id: string, p: string): unknown };
        };
      };
      return v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
    },
    composite
  );
}

async function waitForContributorActive(
  page: Page,
  composite: string
): Promise<void> {
  await page.waitForFunction(
    (id) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getPaintProperty(id: string, p: string): unknown };
        };
      };
      const fc = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
      return Array.isArray(fc) && JSON.stringify(fc).includes('#ff0000');
    },
    composite
  );
}

async function waitForContributorInactive(
  page: Page,
  composite: string
): Promise<void> {
  await page.waitForFunction(
    (id) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getPaintProperty(id: string, p: string): unknown };
        };
      };
      return (
        v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color') ===
        '#3388ff'
      );
    },
    composite
  );
}

async function gotoFixture(page: Page): Promise<string> {
  // Serve the synthetic stylesheet. Doing it before goto so the very
  // first fetch (fired by the fixture's inline `<map-link
  // rel="stylesheet">`) is intercepted.
  await page.route(STYLESHEET_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/css',
      body: RED_STYLESHEET_BODY
    });
  });
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement & {
      whenReady?: () => Promise<void>;
    };
    return v.whenReady?.();
  });
  return waitForComposite(page);
}

test.describe('<map-link rel="stylesheet" media="…">', () => {
  test('initial fetch applies; setting a non-matching media disables the contributor', async ({ page }) => {
    const composite = await gotoFixture(page);
    // Initial: no media, stylesheet fetches + applies → composite
    // fill-color case expression contains #ff0000.
    await waitForContributorActive(page, composite);

    // Non-matching query at zoom=14 → the link's `disabled`
    // attribute is set by the media handler → the stylesheet
    // contributor is unregistered from the layer's aggregator on
    // teardown → paint reverts to the baseline.
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '(14 < map-zoom <= 18)';
    });
    await expect(page.getByTestId('stylesheet-link')).toHaveAttribute(
      'disabled',
      ''
    );
    await waitForContributorInactive(page, composite);
  });

  test('removing the media attribute re-enables the contributor', async ({ page }) => {
    const composite = await gotoFixture(page);
    await waitForContributorActive(page, composite);
    // Disable via media …
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '(14 < map-zoom <= 18)';
    });
    await waitForContributorInactive(page, composite);
    // … then clear it. The setter routes an empty string through
    // `removeAttribute('media')`, and the link's media handler
    // forces `disabled = false`, which triggers a fresh `#apply()`
    // that re-registers the stylesheet contributor.
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '';
    });
    await expect(page.getByTestId('stylesheet-link')).not.toHaveAttribute(
      'disabled',
      /.*/
    );
    await waitForContributorActive(page, composite);
  });

  test('toggling `disabled` directly drives contributor on/off', async ({ page }) => {
    const composite = await gotoFixture(page);
    await waitForContributorActive(page, composite);
    // JS write to the `disabled` property should reflect to the
    // attribute (via the `<map-link>.disabled` setter) and drive
    // the same teardown / apply cascade.
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { disabled: boolean }).disabled = true;
    });
    await waitForContributorInactive(page, composite);
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { disabled: boolean }).disabled = false;
    });
    await waitForContributorActive(page, composite);
  });

  test('setting disabled=false with a non-matching media in place still applies the stylesheet', async ({ page }) => {
    // Upstream comment: "disabled overrides the media query because
    // they compete to change it". Both handlers write the same
    // attribute; the last write wins until the next media event
    // fires. So an author-driven `disabled = false` clears the
    // attribute (even though the media matcher is still
    // subscribed), which triggers a fresh `#apply()` and the
    // contributor re-registers.
    const composite = await gotoFixture(page);
    await waitForContributorActive(page, composite);

    // Disable directly first.
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { disabled: boolean }).disabled = true;
    });
    await waitForContributorInactive(page, composite);

    // Now install a non-matching media. The link's media handler
    // reads `!mql.matches` → true → `this.disabled = true`. The
    // attribute is already set from the previous step so this is
    // a no-op — no fresh teardown+apply. Contributor stays out.
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '(14 < map-zoom <= 18)';
    });
    // Still inactive.
    expect(await readFillColor(page, composite)).toBe(BASELINE_FILL);

    // Author writes `disabled = false`. This wins over the media
    // matcher's most recent verdict — the attribute is removed
    // and `#apply()` runs, re-registering the contributor. The
    // media matcher is still subscribed but only fires again on
    // an actual `change` event (which we don't cause here).
    await page.getByTestId('stylesheet-link').evaluate((el: Element) => {
      (el as HTMLElement & { disabled: boolean }).disabled = false;
    });
    await waitForContributorActive(page, composite);
  });
});
