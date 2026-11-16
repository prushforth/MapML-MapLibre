import { expect, test, type Page } from './hermetic-test';

/**
 * `MapmlScaleControl` numeric output — ports the intent of
 * MapML.js's `test/e2e/mapml-viewer/mapml-viewerScale.test.js`,
 * which asserts the aria-label / live-region text at specific
 * zoom levels ("2.1 centimeters to 1000 kilometers", …).
 *
 * The MapML.js literals don't transfer directly: our port drives
 * MapLibre's `ScaleControl` (not Leaflet's), so the pixel-width
 * of the ruler at each zoom, and therefore the "paper distance"
 * cm number, differ. We pin OUR numbers at OSMTILE for the same
 * three zoom levels the upstream test spot-checks, and layer on
 * the durable invariant the upstream test was really guarding
 * against: **ground distance strictly decreases as you zoom in.**
 *
 * The behavioural surface (tabindex, role, live-region shape,
 * refresh-on-move, re-fire-on-focus) is covered by
 * [tests/scale.spec.ts](scale.spec.ts) and is not re-asserted
 * here — this file is only about the numeric output.
 *
 * Fixture: [demo/](../demo/index.html) — single OSMTILE viewer
 * loaded at `zoom=2 lat=54 lon=-91` in the default 1280×720
 * Playwright viewport with `devicePixelRatio=1`.
 */

const FIXTURE = '/demo/';

/** `<paper> centimeters to <ground> (meters|kilometers)`. */
const SCALE_LABEL_REGEX =
  /^(\d+(?:\.\d+)?) centimeters to (\d+(?:\.\d+)?) (meters|kilometers)$/;

async function waitForScaleLabel(page: Page): Promise<string> {
  const viewer = page.locator('mapml-viewer');
  const scale = viewer.locator('.mapml-control-scale');
  await expect
    .poll(async () => scale.getAttribute('aria-label'), { timeout: 4000 })
    .toMatch(SCALE_LABEL_REGEX);
  const label = await scale.getAttribute('aria-label');
  if (label === null) throw new Error('scale aria-label unexpectedly null');
  return label;
}

/**
 * Load the fixture, jump to the given zoom, and return the settled
 * `aria-label`. Sequential `jumpTo`s within the same page produce
 * DIFFERENT paper-cm values than a fresh navigation-per-zoom does
 * (MapLibre's `ScaleControl` re-buckets its ruler as the container
 * width re-settles), so every measurement here starts from a fresh
 * `page.goto` — the tests trade seconds of runtime for
 * determinism.
 */
async function loadAndReadAt(page: Page, zoom: number): Promise<string> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  const viewer = page.locator('mapml-viewer');
  await viewer.locator('canvas.maplibregl-canvas').waitFor();
  await viewer.evaluate((el, z) => {
    const map = (el as unknown as {
      renderer: {
        map: { jumpTo(opts: { center: [number, number]; zoom: number }): void };
      };
    }).renderer.map;
    // Pin the fixture's centre too: the ruler's paper width depends on
    // the latitude it is measured at. (Like Leaflet, the flat OSMTILE
    // map keeps only its centre in the world, so the centre stays at
    // 54° even where the world is barely taller than the viewport.)
    map.jumpTo({ center: [-91, 54], zoom: z });
  }, zoom);
  // Small settle so the ScaleControl's `move` handler fires and the
  // refresh microtask commits `aria-label`.
  await page.waitForTimeout(300);
  return waitForScaleLabel(page);
}

/**
 * Parse the ground-distance component of a scale label into a raw
 * meters value so tests can compare zoom-to-zoom monotonicity
 * regardless of whether the unit reads "meters" or "kilometers".
 */
function groundMetres(label: string): number {
  const m = SCALE_LABEL_REGEX.exec(label);
  if (m === null) throw new Error(`unparseable scale label: "${label}"`);
  const raw = m[2];
  const unit = m[3];
  if (raw === undefined || unit === undefined) {
    throw new Error(`unparseable scale label: "${label}"`);
  }
  const n = parseFloat(raw);
  return unit === 'kilometers' ? n * 1000 : n;
}

test.describe('MapmlScaleControl — numeric output at pinned zoom levels', () => {
  // The exact literals below were sampled with the port at commit
  // eb2fee0 (Chromium desktop, 1280×720 viewport, DPR 1) from a
  // *fresh page load* with a single `jumpTo({ zoom })`. Sampling
  // via sequential zoom-ins produces different paper-cm values
  // (MapLibre's ScaleControl re-buckets as the container size
  // settles), so tests here always start from a fresh navigation.
  //
  // These literals are MapLibre-version-sensitive: an upstream
  // ScaleControl change to the ruler bucket-picking heuristic
  // could shift the "paper cm" component while keeping the
  // ground-distance component intact. If MapLibre changes, update
  // these literals but leave the monotonicity + regex-shape
  // assertions untouched — those are the durable invariants the
  // upstream test was protecting.
  const expected: Array<{ zoom: number; label: string }> = [
    { zoom: 0, label: '2.5 centimeters to 3000 kilometers' },
    { zoom: 2, label: '2.3 centimeters to 1000 kilometers' },
    { zoom: 3, label: '2.3 centimeters to 500 kilometers' }
  ];

  for (const e of expected) {
    test(`zoom=${e.zoom} produces "${e.label}"`, async ({ page }) => {
      const label = await loadAndReadAt(page, e.zoom);
      expect(label).toBe(e.label);
    });
  }

  test('label shape at every zoom matches "<cm> centimeters to <n> (meters|kilometers)"', async ({
    page
  }) => {
    for (let z = 0; z <= 5; z++) {
      const label = await loadAndReadAt(page, z);
      expect(
        SCALE_LABEL_REGEX.test(label),
        `zoom=${z}: label "${label}" did not match expected shape`
      ).toBe(true);
    }
  });

  test('ground distance decreases monotonically as zoom increases (0..5)', async ({
    page
  }) => {
    // The MapML.js upstream test spot-checks this by asserting the
    // literals at zoom 0 → 2 → 3. We generalise the invariant: for
    // every consecutive pair (z, z+1) the ground-distance component
    // must strictly decrease (map covers less ground per screen).
    const samples: Array<{ zoom: number; label: string; metres: number }> = [];
    for (let z = 0; z <= 5; z++) {
      const label = await loadAndReadAt(page, z);
      samples.push({ zoom: z, label, metres: groundMetres(label) });
    }
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]!;
      const curr = samples[i]!;
      expect(
        curr.metres,
        `ground distance did not decrease from zoom=${prev.zoom} (${prev.label}) to zoom=${curr.zoom} (${curr.label})`
      ).toBeLessThan(prev.metres);
    }
  });

  test('live-region text matches aria-label at each pinned zoom', async ({
    page
  }) => {
    // The screen-reader live region should always mirror the
    // container's aria-label after the refresh microtask settles.
    // This complements the shape-only assertion in
    // [scale.spec.ts](scale.spec.ts) with a per-zoom check that
    // the two stay in lock-step across zoom changes (regression
    // guard for the microtask coalescing).
    for (const e of expected) {
      const label = await loadAndReadAt(page, e.zoom);
      expect(label).toBe(e.label);

      const outText = await page.locator('mapml-viewer').evaluate((el) => {
        const shadow = (el as unknown as { shadowRoot: ShadowRoot }).shadowRoot;
        const out = shadow.querySelector<HTMLElement>(
          '.mapml-screen-reader-output-scale'
        );
        return out?.textContent?.trim() ?? '';
      });
      expect(outText).toBe(label);
    }
  });
});
