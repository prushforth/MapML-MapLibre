import { expect, test, type Page } from '@playwright/test';

/**
 * `<mapml-viewer static>` boolean attribute.
 *
 * Ports the observable behaviour from upstream
 * `MapML.js/test/e2e/mapml-viewer/staticAttribute.test.js`, rewriting
 * the Leaflet handler-state assertions (`_map.dragging._enabled`,
 * `_zoomControl._disabled`) as MapLibre `isEnabled()` reads and a
 * check on the zoom-in/zoom-out buttons' `disabled` state.
 */

const FIXTURE = '/demo/static-attribute.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
  await page.locator('mapml-viewer .maplibregl-ctrl-zoom-in').waitFor();
}

async function handlerStates(page: Page): Promise<Record<string, boolean>> {
  return page.evaluate(() => {
    const viewer = document.querySelector('mapml-viewer') as unknown as {
      renderer: { map: import('maplibre-gl').Map };
    };
    const map = viewer.renderer.map;
    return {
      dragPan: map.dragPan.isEnabled(),
      scrollZoom: map.scrollZoom.isEnabled(),
      doubleClickZoom: map.doubleClickZoom.isEnabled(),
      touchZoomRotate: map.touchZoomRotate.isEnabled(),
      boxZoom: map.boxZoom.isEnabled(),
      keyboard: map.keyboard.isEnabled(),
      dragRotate: map.dragRotate.isEnabled()
    };
  });
}

async function zoomButtonsDisabled(page: Page): Promise<boolean[]> {
  return page.evaluate(() => {
    const viewer = document.querySelector('mapml-viewer') as HTMLElement;
    const shadow = viewer.shadowRoot!;
    const buttons = shadow.querySelectorAll<HTMLButtonElement>(
      '.maplibregl-ctrl-zoom-in, .maplibregl-ctrl-zoom-out'
    );
    return Array.from(buttons).map((b) => b.disabled);
  });
}

test.describe('<mapml-viewer static> attribute', () => {
  test('setting viewer.static = true disables all interaction handlers and the zoom control', async ({
    page
  }) => {
    await gotoFixture(page);

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as unknown as {
        static: boolean;
      };
      viewer.static = true;
    });

    const hasAttribute = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.hasAttribute('static')
    );
    expect(hasAttribute).toBe(true);

    const states = await handlerStates(page);
    expect(states.dragPan).toBe(false);
    expect(states.scrollZoom).toBe(false);
    expect(states.doubleClickZoom).toBe(false);
    expect(states.touchZoomRotate).toBe(false);
    expect(states.boxZoom).toBe(false);
    expect(states.keyboard).toBe(false);
    expect(states.dragRotate).toBe(false);

    const btns = await zoomButtonsDisabled(page);
    expect(btns.length).toBeGreaterThan(0);
    expect(btns.every((d) => d === true)).toBe(true);
  });

  test('setting viewer.static = false re-enables all interaction handlers and the zoom control', async ({
    page
  }) => {
    await gotoFixture(page);

    await page.evaluate(() => {
      const viewer = document.querySelector('mapml-viewer') as unknown as {
        static: boolean;
      };
      viewer.static = true;
      viewer.static = false;
    });

    const hasAttribute = await page.evaluate(() =>
      document.querySelector('mapml-viewer')!.hasAttribute('static')
    );
    expect(hasAttribute).toBe(false);

    const states = await handlerStates(page);
    expect(states.dragPan).toBe(true);
    expect(states.scrollZoom).toBe(true);
    expect(states.doubleClickZoom).toBe(true);
    expect(states.touchZoomRotate).toBe(true);
    expect(states.boxZoom).toBe(true);
    // MapLibre's stock keyboard handler stays permanently disabled: the
    // renderer turns it off at init (its Shift/Ctrl+Arrow bindings
    // tilt/rotate rather than pan) and the viewer owns keyboard input via
    // its own keydown handler. Un-setting `static` must NOT revive it, or
    // the stock handler would fire alongside ours.
    expect(states.keyboard).toBe(false);
    expect(states.dragRotate).toBe(true);

    const btns = await zoomButtonsDisabled(page);
    expect(btns.length).toBeGreaterThan(0);
    expect(btns.every((d) => d === false)).toBe(true);
  });

  test('setAttribute("static") / removeAttribute("static") also toggles state', async ({
    page
  }) => {
    await gotoFixture(page);

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')!.setAttribute('static', '');
    });
    let states = await handlerStates(page);
    expect(states.dragPan).toBe(false);
    expect(states.scrollZoom).toBe(false);
    let btns = await zoomButtonsDisabled(page);
    expect(btns.every((d) => d === true)).toBe(true);

    await page.evaluate(() => {
      document.querySelector('mapml-viewer')!.removeAttribute('static');
    });
    states = await handlerStates(page);
    expect(states.dragPan).toBe(true);
    expect(states.scrollZoom).toBe(true);
    btns = await zoomButtonsDisabled(page);
    expect(btns.every((d) => d === false)).toBe(true);
  });
});
