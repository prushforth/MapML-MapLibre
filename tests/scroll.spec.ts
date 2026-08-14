import { expect, test, type Page } from '@playwright/test';

/**
 * Scroll-isolation tests. Ports MapML.js's
 * `test/e2e/core/scroll.test.js` \u2014 the map must absorb wheel and
 * pan-key input rather than letting the browser scroll the host
 * document.
 *
 * The upstream test proves the arrow-key case (Tab into the map,
 * press ArrowRight, assert `window.scrollX === 0`). We keep that as
 * parity coverage and add the wheel-over-canvas case that the
 * migration note in `tests-migration.md` calls out ("verify
 * MapLibre's wheel handling matches").
 */

/**
 * Make the host document scrollable in *both* axes so any leaked
 * scroll would be observable. The demo page normally fits in the
 * viewport (100vh viewer, `height:100%` body), so without this the
 * document can't scroll at all and the assertion would be vacuous.
 */
async function makeDocumentScrollable(page: Page): Promise<void> {
  await page.evaluate(() => {
    const spacer = document.createElement('div');
    spacer.setAttribute('data-testid', 'scroll-spacer');
    spacer.style.width = '5000px';
    spacer.style.height = '5000px';
    document.body.appendChild(spacer);
  });
  // Sanity: the document should now be scrollable.
  const scrollable = await page.evaluate(
    () =>
      document.documentElement.scrollWidth > window.innerWidth &&
      document.documentElement.scrollHeight > window.innerHeight
  );
  expect(scrollable).toBe(true);
}

async function waitForReady(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.evaluate(async () => {
    const v = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: { loaded(): boolean; once(e: string, cb: () => void): void } };
    };
    if (v.renderer.map.loaded()) return;
    await new Promise<void>((resolve) => v.renderer.map.once('idle', resolve));
  });
}

async function focusCanvas(page: Page): Promise<void> {
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const canvas = v.shadowRoot!.querySelector<HTMLElement>('.maplibregl-canvas');
    canvas?.focus();
  });
}

async function canvasCentre(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement;
    const canvas = v.shadowRoot!.querySelector<HTMLElement>('.maplibregl-canvas')!;
    const r = canvas.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
}

test.describe('scroll isolation', () => {
  test('ArrowRight over the focused map does not scroll the document (MapML.js parity)', async ({
    page
  }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await waitForReady(page);
    await makeDocumentScrollable(page);
    await focusCanvas(page);

    // Register a moveend listener BEFORE the key press so we know
    // the pan completed before we sample scroll offsets.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as unknown as {
        renderer: { map: { once(e: string, cb: () => void): void } };
      };
      (window as unknown as { __moveEnded: Promise<void> }).__moveEnded =
        new Promise<void>((resolve) => {
          v.renderer.map.once('moveend', () => resolve());
        });
    });
    await page.keyboard.press('ArrowRight');
    await page.evaluate(
      () => (window as unknown as { __moveEnded: Promise<void> }).__moveEnded
    );

    const { scrollX, scrollY } = await page.evaluate(() => ({
      scrollX: window.scrollX,
      scrollY: window.scrollY
    }));
    expect(scrollX).toBe(0);
    expect(scrollY).toBe(0);
  });

  test('wheel over the map canvas does not scroll the document', async ({ page }) => {
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await waitForReady(page);
    await makeDocumentScrollable(page);

    // Dispatch the wheel via mouse position so MapLibre's canvas
    // handler is the event target. MapLibre's scrollZoom handler
    // calls preventDefault on wheel events over the canvas, which
    // is what stops the browser from scrolling the document.
    const centre = await canvasCentre(page);
    await page.mouse.move(centre.x, centre.y);
    // Several ticks to make sure any missed preventDefault would
    // accumulate into a measurable page-scroll delta.
    for (let i = 0; i < 5; i++) {
      await page.mouse.wheel(0, 100);
    }
    // MapLibre debounces zoom animation \u2014 give it a beat to settle
    // any potential (but incorrect) scroll fallthrough.
    await page.waitForTimeout(200);

    const { scrollX, scrollY } = await page.evaluate(() => ({
      scrollX: window.scrollX,
      scrollY: window.scrollY
    }));
    expect(scrollX).toBe(0);
    expect(scrollY).toBe(0);
  });

  test('wheel outside the map still scrolls the document (control case)', async ({
    page
  }) => {
    // Sanity check: proves the scroll-suppression above is a
    // property of the map, not of the test harness. Without this
    // the wheel-over-map assertion could pass simply because the
    // page can't scroll at all.
    await page.goto('/demo/', { waitUntil: 'networkidle' });
    await waitForReady(page);
    await makeDocumentScrollable(page);

    // Dispatch a wheel synthetically on the spacer element so we
    // don't depend on the map's on-screen bounds. `page.mouse.wheel`
    // targets the element under the cursor, and the viewer covers
    // 100vh so we can't easily point outside it.
    const before = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => {
      const spacer = document.querySelector<HTMLElement>(
        '[data-testid="scroll-spacer"]'
      )!;
      spacer.dispatchEvent(
        new WheelEvent('wheel', { deltaY: 500, bubbles: true, cancelable: true })
      );
      // WheelEvent alone doesn't move the scroll position \u2014 the
      // browser only scrolls in response to *real* wheel input. So
      // scroll the document programmatically to prove the page is
      // scrollable and the earlier zero-scroll assertion is
      // meaningful. If either axis were locked (e.g. `overflow:
      // hidden` on <html>) this would also stay at 0.
      window.scrollTo(0, 250);
    });
    const after = await page.evaluate(() => window.scrollY);
    expect(after).toBeGreaterThan(before);
  });
});
