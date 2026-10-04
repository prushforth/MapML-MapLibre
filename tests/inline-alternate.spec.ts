import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Projection negotiation for inline content: a `<map-layer>` whose
 * children are written in the page, declaring a projection the viewer
 * cannot draw plus a matching `<map-link rel="alternate">`, follows
 * that link and fetches the compatible document.
 *
 * Upstream runs the same check for both kinds of layer —
 * `selectAlternateOrChangeProjection()` is called in both branches of
 * `src/layer.js` and resolves its content root as
 * `this.src ? this.shadowRoot : this`. See Rm.10 in
 * [.github/BEHAVIOURS.md](../.github/BEHAVIOURS.md) for the fetched
 * half of the behaviour.
 */

const FIXTURE = '/demo/inline-alternate.html';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

test.describe('inline <map-layer> — rel="alternate" projection negotiation', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/tile.openstreetmap.org/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
    await page.route('**/cbmtile.test/**', (route: Route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL_PNG })
    );
  });

  test('inline projection mismatch follows the alternate and fetches the compatible doc', async ({
    page
  }) => {
    const fetched: string[] = [];
    page.on('request', (req) => {
      if (req.url().endsWith('.mapml')) fetched.push(req.url());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    await page.waitForFunction(
      () => {
        const l = document.querySelector(
          '[data-testid="inline-alt"]'
        ) as HTMLElement & { shadowRoot: ShadowRoot | null };
        return (
          l.shadowRoot?.querySelector('map-extent[units="OSMTILE"]') != null &&
          l.shadowRoot
            ?.querySelector('map-title')
            ?.textContent?.includes('Remote OSM tiles') === true
        );
      },
      undefined,
      { timeout: 5000 }
    );

    expect(
      fetched.some((u) => u.endsWith('remote-osmtile.mapml')),
      'the alternate document should have been fetched'
    ).toBe(true);

    const state = await page.evaluate(() => {
      const l = document.querySelector('[data-testid="inline-alt"]') as HTMLElement;
      return { src: l.getAttribute('src'), disabled: l.hasAttribute('disabled') };
    });
    expect(state.src).toMatch(/remote-osmtile\.mapml$/);
    expect(state.disabled, 'the layer should be drawable once negotiated').toBe(false);
  });

  test('inline projection mismatch with no alternate fetches nothing and stays disabled', async ({
    page
  }) => {
    const fetched: string[] = [];
    page.on('request', (req) => {
      if (req.url().endsWith('.mapml')) fetched.push(req.url());
    });

    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            document
              .querySelector('[data-testid="inline-no-alt"]')!
              .hasAttribute('disabled')
          ),
        { timeout: 5000 }
      )
      .toBe(true);

    const state = await page.evaluate(() => {
      const l = document.querySelector('[data-testid="inline-no-alt"]') as HTMLElement;
      return { src: l.getAttribute('src'), shadow: l.shadowRoot !== null };
    });
    expect(state.src).toBeNull();
    expect(state.shadow, 'nothing should have been grafted').toBe(false);
  });
});
