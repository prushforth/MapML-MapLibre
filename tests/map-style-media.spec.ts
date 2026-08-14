import { expect, test, type Page } from '@playwright/test';

/**
 * `<map-style media="...">` — MapML-flavoured media query gating a
 * `<map-style>` contributor. Ports MapML.js's
 * `test/e2e/elements/map-style/map-style-media.test.js` shape onto
 * MapML-MapLibre without image snapshots — assertions read
 * MapLibre's compiled `fill-color` expression directly (much
 * cheaper than screenshots and unaffected by tile paint timing).
 *
 * The gate reuses the layer's existing style aggregator:
 * `MapStyle.isActive` returns `false` while the query doesn't
 * match, the aggregator filters the contributor out on the next
 * rebuild, and the mirrored `<style>` in the viewer shadow root
 * is removed too. See
 * [src/elements/map-style.ts](../src/elements/map-style.ts)
 * (`#registerMediaQuery` / `#applyMediaMatch`).
 *
 * Fixture: [demo/map-style-media.html](../demo/map-style-media.html).
 * Three stacked `<map-style>`s compete for the same class; later
 * contributors override earlier ones, matching MapML.js's cascade.
 */

const FIXTURE = '/demo/map-style-media.html';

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

async function readFillColorExpression(
  page: Page,
  composite: string
): Promise<unknown> {
  return page.evaluate(
    (id) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getPaintProperty(id: string, p: string): unknown };
        };
      };
      return v.renderer.map.getPaintProperty(
        `${id}:fill`,
        'fill-color'
      );
    },
    composite
  );
}

/** Serialize the compiled fill-color expression and search for a hex. */
async function fillExpressionContains(
  page: Page,
  composite: string,
  hex: string
): Promise<boolean> {
  const expr = await readFillColorExpression(page, composite);
  return JSON.stringify(expr).toLowerCase().includes(hex.toLowerCase());
}

async function waitForFillExpression(
  page: Page,
  composite: string,
  hex: string,
  present: boolean
): Promise<void> {
  await page.waitForFunction(
    ({ id, hex, present }) => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: {
          map: { getPaintProperty(id: string, p: string): unknown };
        };
      };
      const expr = v.renderer.map.getPaintProperty(`${id}:fill`, 'fill-color');
      const has = JSON.stringify(expr).toLowerCase().includes(hex.toLowerCase());
      return present ? has : !has;
    },
    { id: composite, hex, present }
  );
}

async function gotoFixture(page: Page): Promise<string> {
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

async function countMirroredStyles(page: Page): Promise<number> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    return (
      v.shadowRoot?.querySelectorAll('style[data-mapml-style="mirror"]')
        .length ?? 0
    );
  });
}

test.describe('<map-style media="…">', () => {
  test('matching media query at load time contributes to paint', async ({ page }) => {
    const composite = await gotoFixture(page);
    // Initial state: `orange` matches at zoom=14; `invalid-mq` and
    // `pink` do not. Only orange's #ffa500 should appear in the
    // fill-color case expression.
    await waitForFillExpression(page, composite, '#ffa500', true);
    expect(await fillExpressionContains(page, composite, '#800080')).toBe(false);
    expect(await fillExpressionContains(page, composite, '#ff69b4')).toBe(false);
  });

  test('non-matching media query keeps the mirrored <style> out of the shadow root', async ({ page }) => {
    await gotoFixture(page);
    // Only the `orange` contributor matches — one mirror in the shadow root.
    expect(await countMirroredStyles(page)).toBe(1);
  });

  test('zoom change flips which contributor matches', async ({ page }) => {
    const composite = await gotoFixture(page);
    // Move to zoom=12 — orange drops out, pink comes in.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 12);
    });
    await waitForFillExpression(page, composite, '#ff69b4', true);
    await waitForFillExpression(page, composite, '#ffa500', false);
  });

  test('removing media clears the gate; contributor rejoins on next rebuild', async ({ page }) => {
    const composite = await gotoFixture(page);
    // `invalid-mq` starts out inactive because its query is
    // unparseable. Removing `media` should promote it — and, because
    // it's declared *between* `orange` and `pink` in DOM order, the
    // aggregator's cascade puts its #800080 above orange's #ffa500 in
    // the `case` expression.
    await page.getByTestId('invalid-mq').evaluate((el: Element) =>
      el.removeAttribute('media')
    );
    await waitForFillExpression(page, composite, '#800080', true);
    // Two mirrors now: `orange` (still matching at zoom=14) + the
    // freshly promoted `invalid-mq`.
    await page.waitForFunction(async () => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return (
        v.shadowRoot?.querySelectorAll('style[data-mapml-style="mirror"]')
          .length === 2
      );
    });
  });

  test('setting a non-matching media disables an active contributor', async ({ page }) => {
    const composite = await gotoFixture(page);
    // `orange` was matching; tighten its media to zoom=13 so it drops out.
    await page.getByTestId('orange').evaluate((el: Element) =>
      el.setAttribute('media', '(map-zoom: 13)')
    );
    await waitForFillExpression(page, composite, '#ffa500', false);
    // No mirror in the shadow root (all three contributors non-matching now).
    await page.waitForFunction(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement;
      return (
        v.shadowRoot?.querySelectorAll('style[data-mapml-style="mirror"]')
          .length === 0
      );
    });
  });

  test('changing media to a matching query re-enables a previously non-matching contributor', async ({ page }) => {
    const composite = await gotoFixture(page);
    // `pink` starts non-matching; retarget it to zoom=14.
    await page.getByTestId('pink').evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '(map-zoom: 14)';
    });
    // Pink is last in DOM order, so it should override orange in the
    // cascaded case expression — the composite `.a` class fill lands
    // on #ff69b4.
    await waitForFillExpression(page, composite, '#ff69b4', true);
  });

  test('mid-flight media rewrite from matching to invalid drops the contributor', async ({ page }) => {
    const composite = await gotoFixture(page);
    // Orange starts matching; give it a nonsense query.
    await page.getByTestId('orange').evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = 'invalid mq';
    });
    await waitForFillExpression(page, composite, '#ffa500', false);
  });
});
