import { test, expect, type Page } from './hermetic-test';

/**
 * End-to-end coverage for the "disable when out of view" behaviour on
 * `<map-layer>` and `<map-extent>`. Complements
 * [tests/disabled-layers.spec.ts](disabled-layers.spec.ts) which
 * exercises the projection-mismatch trigger; here we exercise the
 * bounds/zoom-intersection trigger.
 *
 * Fixture: [demo/disabled-out-of-view.html](../demo/disabled-out-of-view.html)
 * ships three regional OSMTILE layers (British Isles, Australia, South
 * America) with declared GCRS bboxes + a `zoom` meta of `2..8`. The
 * initial view is centred at (0, 20) zoom 2, so all three regions
 * intersect the viewport and every layer starts enabled.
 *
 * The rule ported from MapML.js: an extent is `disabled` when either
 * (a) its projection doesn't match the viewer's or (b) none of its
 * tref-bearing `<map-link>` children is currently visible (bounds
 * overlap the viewer's PCRS bounds + current zoom within the link's
 * declared range). The viewer re-tallies on every `moveend`. A layer
 * is `disabled` when all its non-hidden extents are disabled.
 */

const FIXTURE = '/demo/disabled-out-of-view.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Wait for the first idle so the initial `#revalidateDisabled` has
  // fired and the layer control reflects the initial-view state.
  await page.locator('mapml-viewer').evaluate(async (el) => {
    await (el as unknown as { whenReady(): Promise<void> }).whenReady();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  });
}

/** Wait for the viewer's post-moveend disabled recheck to settle. */
async function afterMoveEnd(page: Page): Promise<void> {
  await page.locator('mapml-viewer').evaluate(async (el) => {
    const v = el as unknown as {
      renderer: {
        map: { once(e: string, cb: () => void): void; isMoving(): boolean };
      };
    };
    if (v.renderer.map.isMoving()) {
      await new Promise<void>((resolve) => v.renderer.map.once('moveend', resolve));
    }
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  });
}

/** Set the map's centre + zoom and wait for the moveend + re-tally. */
async function moveTo(page: Page, lon: number, lat: number, zoom: number): Promise<void> {
  await page.locator('mapml-viewer').evaluate(
    (el, args) => {
      const map = (el as unknown as {
        renderer: { map: { jumpTo(o: { center: [number, number]; zoom: number }): void } };
      }).renderer.map;
      map.jumpTo({ center: [args.lon, args.lat], zoom: args.zoom });
    },
    { lon, lat, zoom }
  );
  await afterMoveEnd(page);
}

test.describe('disabled-when-out-of-view', () => {
  test('all three layers start enabled at the initial world view', async ({ page }) => {
    await gotoFixture(page);
    for (const label of ['British Isles', 'Australia', 'South America']) {
      const layer = page.locator(`map-layer[label="${label}"]`);
      const disabled = await layer.evaluate(
        (el) => (el as unknown as { disabled: boolean }).disabled
      );
      expect(disabled, `${label} at initial world view`).toBe(false);
    }
  });

  test('panning + zooming into the British Isles disables the far-away layers', async ({
    page
  }) => {
    await gotoFixture(page);
    // Zoom in tight on the UK. Australia and South America should be
    // entirely outside the viewport at this scale.
    await moveTo(page, -4, 55, 6);

    const uk = await page
      .locator('map-layer[label="British Isles"]')
      .evaluate((el) => (el as unknown as { disabled: boolean }).disabled);
    const au = await page
      .locator('map-layer[label="Australia"]')
      .evaluate((el) => (el as unknown as { disabled: boolean }).disabled);
    const sa = await page
      .locator('map-layer[label="South America"]')
      .evaluate((el) => (el as unknown as { disabled: boolean }).disabled);

    expect(uk, 'British Isles when centred on UK zoom 6').toBe(false);
    expect(au, 'Australia when centred on UK zoom 6').toBe(true);
    expect(sa, 'South America when centred on UK zoom 6').toBe(true);
  });

  test('the layer-control fieldset for a disabled layer picks up the disabled class + inert controls', async ({
    page
  }) => {
    await gotoFixture(page);
    await moveTo(page, -4, 55, 6);
    // Hover the layer control to keep it expanded.
    await page.locator('mapml-viewer .mapml-layer-control').hover();

    const viewer = page.locator('mapml-viewer');
    const auFieldset = viewer.locator('fieldset.mapml-layer-item', {
      hasText: 'Australia'
    });
    await expect(auFieldset).toHaveClass(/mapml-layer-item-disabled/);
    const auCheckbox = auFieldset.locator('input[type="checkbox"]').first();
    await expect(auCheckbox).toBeDisabled();
    await expect(auCheckbox).toHaveAttribute('aria-disabled', 'true');
  });

  test('panning back out re-enables the far-away layers', async ({ page }) => {
    await gotoFixture(page);
    // Disable Australia and SA by zooming into the UK.
    await moveTo(page, -4, 55, 6);
    // Then zoom back out to the world.
    await moveTo(page, 0, 20, 2);

    for (const label of ['British Isles', 'Australia', 'South America']) {
      const disabled = await page
        .locator(`map-layer[label="${label}"]`)
        .evaluate((el) => (el as unknown as { disabled: boolean }).disabled);
      expect(disabled, `${label} after zooming back out`).toBe(false);
    }
  });

  test('zooming outside the declared zoom range disables every layer', async ({ page }) => {
    await gotoFixture(page);
    // Each layer declares `<map-meta name="zoom" content="min=2,max=8">`,
    // and the map's zoom range is its layers' (as MapML.js), so add a layer
    // that reaches lower first, as upstream's fixtures do ("Static MapML
    // with tiles"), or the map can't be zoomed below 2 at all.
    await page.locator('mapml-viewer').evaluate(async (el) => {
      const layer = document.createElement('map-layer');
      layer.setAttribute('label', 'Static MapML with tiles');
      layer.setAttribute('checked', '');
      layer.innerHTML = `
        <map-meta name="zoom" content="min=0,max=8"></map-meta>
        <map-meta name="projection" content="OSMTILE"></map-meta>
        <map-tile zoom="0" row="0" col="0"
          src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="></map-tile>`;
      el.appendChild(layer);
    });
    await expect
      .poll(() =>
        page
          .locator('mapml-viewer')
          .evaluate(
            (el) => {
              // The map's min zoom, as a MapML zoom.
              const r = (el as unknown as {
                renderer: { map: { getMinZoom(): number }; toMapmlZoom(z: number): number };
              }).renderer;
              return r.toMapmlZoom(r.map.getMinZoom());
            }
          )
      )
      .toBe(0);
    // Zoom 0 sits below the min: every extent's tref-links are out of
    // zoom range \u2192 every layer disabled.
    await moveTo(page, 0, 20, 0);

    for (const label of ['British Isles', 'Australia', 'South America']) {
      const disabled = await page
        .locator(`map-layer[label="${label}"]`)
        .evaluate((el) => (el as unknown as { disabled: boolean }).disabled);
      expect(disabled, `${label} at zoom 0 (below the declared min=2)`).toBe(true);
    }
  });

  test('the child <map-extent> flips disabled in lockstep with its parent layer', async ({
    page
  }) => {
    await gotoFixture(page);
    await moveTo(page, -4, 55, 6);

    // Open Australia's settings panel to expose its <map-extent> fieldset.
    await page.locator('mapml-viewer .mapml-layer-control').hover();
    const viewer = page.locator('mapml-viewer');
    const auFieldset = viewer.locator('fieldset.mapml-layer-item', {
      hasText: 'Australia'
    });
    await auFieldset
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();

    // Extent fieldset carries the same disabled decoration.
    const auExtentFs = auFieldset.locator('fieldset.mapml-layer-extent').first();
    await expect(auExtentFs).toHaveClass(/mapml-layer-item-disabled/);

    // And the underlying `<map-extent>` element's `.disabled` reflects true.
    const disabled = await page
      .locator('map-layer[label="Australia"] > map-extent')
      .evaluate((el) => (el as unknown as { disabled: boolean }).disabled);
    expect(disabled).toBe(true);
  });
});
