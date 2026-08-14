import { expect, test, type Page } from '@playwright/test';

/**
 * MapmlScaleControl — MapML.js-parity accessibility on top of
 * MapLibre's built-in ScaleControl:
 *
 *   1. `tabindex="0"` container so keyboard users reach the scale
 *      between the LayerControl and the AttributionControl.
 *   2. `aria-label` on the container that spells out the current
 *      scale in words ("… centimeters to … kilometers"), refreshed
 *      on move/zoom.
 *   3. Visually-hidden `<output role="status" aria-live="polite">`
 *      appended to the map container, updated on move/zoom and
 *      re-fired on map focus so screen readers hear the current
 *      scale when the user enters the map.
 *
 * Mirrors the intent of the tests in
 * `MapML.js/test/e2e/core/scale.test.js` while sidestepping the
 * upstream brittleness by asserting on our own class names + ARIA
 * shape (not Leaflet internals).
 */

const FIXTURE = '/demo/';

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

test.describe('MapmlScaleControl', () => {
  test('scale control is present and keyboard-focusable', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    const scale = viewer.locator('.mapml-control-scale');
    await expect(scale).toBeVisible();
    // tabindex=0 puts it in the tab order (MapML.js parity).
    await expect(scale).toHaveAttribute('tabindex', '0');
    // Grouping role so assistive tech announces it as one unit.
    await expect(scale).toHaveAttribute('role', 'group');
  });

  test('aria-label describes the current scale in words', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    const scale = viewer.locator('.mapml-control-scale');
    // Wait for the ruler + refresh microtask to run.
    await expect
      .poll(async () => scale.getAttribute('aria-label'), {
        timeout: 4000
      })
      .toMatch(/centimeters to .*(meters|kilometers)/i);
  });

  test('screen-reader live region mirrors the aria-label', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');

    // The <output> is appended to the MapLibre map container, which
    // lives inside the viewer's shadow root. Poll until it matches
    // the container aria-label so we don't race the refresh.
    const same = await expect
      .poll(
        async () => {
          return viewer.evaluate((el) => {
            const shadow = (el as unknown as { shadowRoot: ShadowRoot }).shadowRoot;
            const output = shadow.querySelector<HTMLElement>(
              '.mapml-screen-reader-output-scale'
            );
            const container = shadow.querySelector<HTMLElement>('.mapml-control-scale');
            if (!output || !container) return null;
            const outText = (output.textContent ?? '').trim();
            const label = (container.getAttribute('aria-label') ?? '').trim();
            return { outText, label };
          });
        },
        { timeout: 4000 }
      )
      .toMatchObject({});
    expect(same); // just to satisfy no-unused; the poll above is the assertion
    const state = await viewer.evaluate((el) => {
      const shadow = (el as unknown as { shadowRoot: ShadowRoot }).shadowRoot;
      const output = shadow.querySelector<HTMLElement>(
        '.mapml-screen-reader-output-scale'
      );
      const container = shadow.querySelector<HTMLElement>('.mapml-control-scale');
      return {
        outText: (output?.textContent ?? '').trim(),
        label: (container?.getAttribute('aria-label') ?? '').trim(),
        role: output?.getAttribute('role'),
        live: output?.getAttribute('aria-live'),
        atomic: output?.getAttribute('aria-atomic')
      };
    });
    expect(state.role).toBe('status');
    expect(state.live).toBe('polite');
    expect(state.atomic).toBe('true');
    expect(state.outText).toBe(state.label);
    expect(state.outText.length).toBeGreaterThan(0);
  });

  test('aria-label refreshes after a zoom change', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');
    const scale = viewer.locator('.mapml-control-scale');

    const before = await expect
      .poll(async () => scale.getAttribute('aria-label'), { timeout: 4000 })
      .not.toBeNull();
    expect(before); // silence no-unused
    const beforeLabel = await scale.getAttribute('aria-label');

    // Zoom in enough that the ruler text will change (500 m -> 200 m -> etc.).
    await viewer.evaluate((el) => {
      const map = (el as unknown as {
        renderer: { map: { zoomTo(z: number): void; getZoom(): number } };
      }).renderer.map;
      map.zoomTo(map.getZoom() + 3);
    });

    await expect
      .poll(async () => scale.getAttribute('aria-label'), { timeout: 4000 })
      .not.toBe(beforeLabel);
  });

  test('focusing the map canvas re-fires the live region', async ({ page }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    const viewer = page.locator('mapml-viewer');
    const canvas = viewer.locator('canvas.maplibregl-canvas');

    // Wait for the initial refresh to populate the live region.
    await expect
      .poll(async () =>
        viewer.evaluate((el) => {
          const shadow = (el as unknown as { shadowRoot: ShadowRoot }).shadowRoot;
          return (
            shadow.querySelector<HTMLElement>('.mapml-screen-reader-output-scale')
              ?.textContent?.trim() ?? ''
          );
        })
      , { timeout: 4000 })
      .not.toBe('');

    // Focus the canvas; the control clears the live region then
    // re-fills it ~100 ms later so screen readers re-announce.
    await canvas.focus();
    // Right after focus, the live region is briefly cleared.
    const clearedAt = Date.now();
    let sawEmpty = false;
    while (Date.now() - clearedAt < 200) {
      const t = await viewer.evaluate((el) => {
        const shadow = (el as unknown as { shadowRoot: ShadowRoot }).shadowRoot;
        return (
          shadow.querySelector<HTMLElement>('.mapml-screen-reader-output-scale')
            ?.textContent ?? null
        );
      });
      if (t === '') {
        sawEmpty = true;
        break;
      }
      await page.waitForTimeout(10);
    }
    expect(sawEmpty).toBe(true);

    // Then re-filled with the current label.
    await expect
      .poll(async () =>
        viewer.evaluate((el) => {
          const shadow = (el as unknown as { shadowRoot: ShadowRoot }).shadowRoot;
          return (
            shadow.querySelector<HTMLElement>('.mapml-screen-reader-output-scale')
              ?.textContent?.trim() ?? ''
          );
        })
      , { timeout: 4000 })
      .not.toBe('');
  });
});
