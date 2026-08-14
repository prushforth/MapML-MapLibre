import { expect, test, type Page } from '@playwright/test';

/**
 * `<map-link media="...">` — MapML-flavoured media query gating a
 * link's participation. Ports MapML.js's
 * `test/e2e/elements/map-link/map-link-media.test.js` shape onto
 * MapML-MapLibre.
 *
 * The gate is expressed via the same `disabled` attribute the
 * link already exposes: when the media query doesn't match, the
 * link flips to `disabled`, which cascades through the existing
 * extent / layer disabled tally (see
 * [src/elements/map-extent.ts](../src/elements/map-extent.ts)'s
 * `#validateDisabled` + [src/elements/map-layer.ts](../src/elements/map-layer.ts)'s
 * `validateDisabled`). The link's own renderer layer is torn down
 * in the process — no tile requests fire while disabled.
 *
 * Fixture: [demo/map-link-media.html](../demo/map-link-media.html).
 *
 * Deliberately uses simple single-comparison queries
 * (`(map-zoom > 12)`) instead of MapML.js's double-range
 * `(11 < map-zoom <= 18)`; the double-range parser node isn't
 * routed through the range solver yet, tracked in TODO.md.
 */

const FIXTURE = '/demo/map-link-media.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Wait for the initial `matchMedia` registration to settle. It
  // awaits `viewer.whenReady()` internally; giving MapLibre a paint
  // frame is more than enough.
  await page.waitForFunction(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement & {
      whenReady?: () => Promise<void>;
    };
    return v.whenReady !== undefined;
  });
  await page.evaluate(() => {
    const v = document.querySelector('mapml-viewer') as HTMLElement & {
      whenReady?: () => Promise<void>;
    };
    return v.whenReady?.();
  });
}

test.describe('<map-link media="…">', () => {
  test('link + layer are disabled when the media query does not match; re-enable on zoom-in', async ({ page }) => {
    await gotoFixture(page);

    const layer = page.getByTestId('layer');
    const link = page.getByTestId('tile-link');

    // Fixture starts at zoom 14, inside `(map-zoom > 12)`.
    await expect(link).not.toHaveAttribute('disabled', /.*/);
    await expect(layer).not.toHaveAttribute('disabled', /.*/);

    // Zoom out below the query threshold → link + layer flip to disabled.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 10);
    });
    await expect(link).toHaveAttribute('disabled', '');
    await expect(layer).toHaveAttribute('disabled', '');

    // Zoom back in → link + layer re-enable.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 15);
    });
    await expect(link).not.toHaveAttribute('disabled', /.*/);
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
  });

  test('removing the media attribute clears the gate; zoom-out no longer disables', async ({ page }) => {
    await gotoFixture(page);
    const layer = page.getByTestId('layer');
    const link = page.getByTestId('tile-link');

    // Drop the gate via the JS setter (equivalent to
    // `removeAttribute('media')`).
    await link.evaluate((el: Element) => {
      (el as HTMLElement & { media: string }).media = '';
    });
    // Zoom outside the (now cleared) threshold — should NOT disable.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 10);
    });
    await expect(link).not.toHaveAttribute('disabled', /.*/);
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
  });

  test('setting a new media attribute installs a fresh gate', async ({ page }) => {
    await gotoFixture(page);
    const layer = page.getByTestId('layer');
    const link = page.getByTestId('tile-link');

    // Clear the initial gate, then install one requiring zoom ≥ 15.
    await link.evaluate((el: Element) => {
      const l = el as HTMLElement & { media: string };
      l.media = '';
    });
    await link.evaluate((el: Element) =>
      el.setAttribute('media', '(map-zoom >= 15)')
    );

    // Fixture zoom is 14 → outside the new gate → disabled.
    await expect(link).toHaveAttribute('disabled', '');
    await expect(layer).toHaveAttribute('disabled', '');

    // Zoom to 16 → back inside.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 16);
    });
    await expect(link).not.toHaveAttribute('disabled', /.*/);
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
  });

  test('modifying the media attribute mid-flight replaces the gate', async ({ page }) => {
    await gotoFixture(page);
    const layer = page.getByTestId('layer');
    const link = page.getByTestId('tile-link');

    // Fixture starts at zoom 14, media `(map-zoom > 12)` matches.
    await expect(link).not.toHaveAttribute('disabled', /.*/);

    // Tighten the gate: only match at zoom > 15.
    await link.evaluate((el: Element) =>
      el.setAttribute('media', '(map-zoom > 15)')
    );
    await expect(link).toHaveAttribute('disabled', '');
    await expect(layer).toHaveAttribute('disabled', '');

    // Zoom to 16 — back inside the (tightened) gate.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 16);
    });
    await expect(link).not.toHaveAttribute('disabled', /.*/);
    await expect(layer).not.toHaveAttribute('disabled', /.*/);
  });

  test('no tile requests are made while the link is media-disabled', async ({ page }) => {
    const tileRequests: string[] = [];
    page.on('request', (req) => {
      if (/tile\.openstreetmap\.org\/.+\.png$/.test(req.url())) {
        tileRequests.push(req.url());
      }
    });
    await gotoFixture(page);

    // Zoom below the fixture's `(map-zoom > 12)` threshold and clear
    // requests seen so far.
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer') as HTMLElement & {
        zoomTo(lat: number, lon: number, zoom: number): void;
      };
      v.zoomTo(45.406314, -75.6883335, 10);
    });
    await expect(page.getByTestId('tile-link')).toHaveAttribute(
      'disabled',
      ''
    );

    // Snapshot the count now — anything fired below is what we
    // asked NOT to happen.
    const before = tileRequests.length;
    // Give MapLibre a moment; even a couple of unnecessary
    // moveend-driven requests would show up in the wait window.
    await page.waitForTimeout(300);
    expect(tileRequests.length - before).toBe(0);
  });
});
