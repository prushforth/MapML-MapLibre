import { expect, test, type Page } from '@playwright/test';

/**
 * `map-change` event surface — port of
 * `MapML.js/test/e2e/api/events/map-change-event.test.js`.
 *
 * `map-change` fires on `<map-layer>` and `<map-extent>` **only** when
 * the user toggles the corresponding checkbox in the layer control
 * (mouse click or keyboard Space/Enter which natively dispatches
 * `change` on the checkbox). Programmatic `.checked = …` writes and
 * direct `setAttribute('checked', '')` / `removeAttribute('checked')`
 * calls do NOT fire the event. Matches MapML.js's
 * `createLayerControlForLayer.js#changeCheck` /
 * `createLayerControlForExtent.js#changeCheck` — the dispatch is
 * scoped to the layer-control checkbox handler, so authors get a
 * UI-only signal distinct from any programmatic layer-state
 * mutation.
 *
 * Uses [demo/map-extent.html](../demo/map-extent.html) as the fixture
 * (one layer with three extents — visible / hidden / second visible —
 * enough surface to exercise both element-level dispatches).
 */

const FIXTURE = '/demo/map-extent.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  // Expand the layer control so its checkboxes are hit-testable.
  await page.locator('mapml-viewer .mapml-layer-control').hover();
}

/**
 * Wire a `map-change` counter onto the given selector inside the
 * viewer's light DOM. Returns a getter that reads the current count
 * out of the page via a WeakMap-ish window slot keyed by the test's
 * unique `key`.
 */
async function installCounter(
  page: Page,
  selector: string,
  key: string
): Promise<() => Promise<number>> {
  await page.evaluate(
    ({ selector, key }) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`no element for selector ${selector}`);
      const w = window as unknown as Record<string, number>;
      w[key] = 0;
      el.addEventListener('map-change', () => {
        w[key] = (w[key] ?? 0) + 1;
      });
    },
    { selector, key }
  );
  return async (): Promise<number> => {
    return page.evaluate(
      (k) => (window as unknown as Record<string, number>)[k] ?? 0,
      key
    );
  };
}

test.describe('map-change event', () => {
  test('<map-layer> map-change fires ONLY from user-driven layer-control checkbox toggles', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    const getCount = await installCounter(
      page,
      'map-layer[data-testid="lyr-a"]',
      '__mapChangeLayer'
    );

    // 1. Programmatic `.checked = true/false` must NOT fire map-change.
    await page.evaluate(() => {
      const l = document.querySelector(
        'map-layer[data-testid="lyr-a"]'
      ) as HTMLElement & { checked: boolean };
      l.checked = false;
      l.checked = true;
    });
    expect(await getCount()).toBe(0);

    // 2. `setAttribute` / `removeAttribute('checked')` must NOT fire.
    await page.evaluate(() => {
      const l = document.querySelector(
        'map-layer[data-testid="lyr-a"]'
      ) as HTMLElement;
      l.removeAttribute('checked');
      l.setAttribute('checked', '');
    });
    expect(await getCount()).toBe(0);

    // 3. Mouse click on the layer control checkbox DOES fire (once per click).
    const layerCheckbox = viewer
      .locator('fieldset.mapml-layer-item')
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-toggle input[type="checkbox"]');
    await layerCheckbox.click(); // uncheck
    await layerCheckbox.click(); // re-check
    expect(await getCount()).toBe(2);

    // 4. Keyboard Space on the focused layer checkbox DOES fire — the
    //    browser natively dispatches `change` on Space, same code path
    //    as a mouse click. (Upstream's test also uses Space here.)
    await layerCheckbox.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    expect(await getCount()).toBe(4);
  });

  test('<map-extent> map-change fires ONLY from user-driven layer-control checkbox toggles', async ({
    page
  }) => {
    await gotoFixture(page);
    const viewer = page.locator('mapml-viewer');
    const getCount = await installCounter(
      page,
      'map-extent[data-testid="ext-visible"]',
      '__mapChangeExtent'
    );

    // 1. Programmatic `.checked = true/false` must NOT fire.
    await page.evaluate(() => {
      const ext = document.querySelector(
        'map-extent[data-testid="ext-visible"]'
      ) as HTMLElement & { checked: boolean };
      ext.checked = false;
      ext.checked = true;
    });
    expect(await getCount()).toBe(0);

    // 2. `setAttribute` / `removeAttribute('checked')` must NOT fire.
    await page.evaluate(() => {
      const ext = document.querySelector(
        'map-extent[data-testid="ext-visible"]'
      ) as HTMLElement;
      ext.removeAttribute('checked');
      ext.setAttribute('checked', '');
    });
    expect(await getCount()).toBe(0);

    // 3. Expand the parent layer's settings so the extent fieldsets
    //    (and their checkboxes) are visible / hit-testable.
    const layerFieldset = viewer.locator('fieldset.mapml-layer-item');
    await layerFieldset
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-settings-control')
      .click();

    // The first visible extent (matches `data-testid="ext-visible"`,
    // labelled "Visible" in the fixture). We can't set a `data-testid`
    // on the rendered fieldset directly, so pick by label text.
    const extentCheckbox = viewer
      .locator('fieldset.mapml-layer-extent', { hasText: 'Visible' })
      .first()
      .locator(':scope > .mapml-layer-item-properties .mapml-layer-item-toggle input[type="checkbox"]');

    // 4. Mouse click on the extent checkbox DOES fire.
    await extentCheckbox.click(); // uncheck
    await extentCheckbox.click(); // re-check
    expect(await getCount()).toBe(2);

    // 5. Keyboard Space on the focused extent checkbox DOES fire.
    await extentCheckbox.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    expect(await getCount()).toBe(4);
  });
});
