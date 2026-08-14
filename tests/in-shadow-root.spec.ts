import { expect, test, type Page } from '@playwright/test';

/**
 * Consolidated port of MapML.js's five `-in-shadow-root` upstream
 * tests for the child MapML elements:
 *
 *   - test/e2e/elements/map-extent/map-extent-in-shadow-root.test.js
 *   - test/e2e/elements/map-feature/feature-in-shadow-root.test.js
 *   - test/e2e/elements/map-input/map-input-in-shadow-root.test.js
 *   - test/e2e/elements/map-link/map-link-in-shadow-root.test.js
 *
 * (The `mapml-viewer-in-shadow-root` ports live in
 * [tests/mapml-viewer-in-shadow-root.spec.ts](tests/mapml-viewer-in-shadow-root.spec.ts)
 * because they exercise fullscreen behaviour rather than the simple
 * ancestor-lookup contract shared by the four child elements.)
 *
 * Contract: each MapML child element (`<map-extent>`, `<map-feature>`,
 * `<map-input>`, `<map-link>`) must resolve its enclosing viewer /
 * layer even when the entire `<mapml-viewer>` subtree lives inside
 * *another* custom element's shadow root. Our port shipping the four
 * `getMapEl()` / `getLayerEl()` methods on shadow-crossing walkers
 * (see [src/core/shadow.ts](../src/core/shadow.ts)) is what makes
 * this work.
 *
 * Fixture: [demo/in-shadow-root.html](../demo/in-shadow-root.html) —
 * a `<host-element>` custom-element wrapper that mounts a
 * `<mapml-viewer>` (with one inline layer / extent / input / link /
 * feature, each carrying a `data-testid`) inside its own open shadow
 * root. All queries below pierce two shadow-root boundaries: the
 * host wrapper's shadow, and (for controls) the viewer's own shadow.
 */

const FIXTURE = '/demo/in-shadow-root.html';

async function gotoFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE, { waitUntil: 'networkidle' });
  // Wait for the viewer inside the host's shadow root to mount and
  // MapLibre to render its canvas.
  await page.waitForFunction(() => {
    const host = document.querySelector('host-element');
    const viewer = host?.shadowRoot?.querySelector('mapml-viewer');
    return !!viewer?.shadowRoot?.querySelector('canvas.maplibregl-canvas');
  });
}

/**
 * Read the `data-testid` returned by calling `.getMapEl()` on the
 * MapML child element identified by `childTestId`. Evaluates inside
 * the page so we can pierce both shadow-root boundaries with a
 * single traversal.
 */
async function getMapElId(page: Page, childTestId: string): Promise<string | null> {
  return page.evaluate((testid) => {
    const host = document.querySelector('host-element') as HTMLElement;
    const child = host.shadowRoot!.querySelector(
      `[data-testid="${testid}"]`
    ) as HTMLElement & { getMapEl?: () => HTMLElement | null };
    const viewer = child?.getMapEl?.();
    return viewer?.getAttribute('data-testid') ?? null;
  }, childTestId);
}

async function getLayerElId(page: Page, childTestId: string): Promise<string | null> {
  return page.evaluate((testid) => {
    const host = document.querySelector('host-element') as HTMLElement;
    const child = host.shadowRoot!.querySelector(
      `[data-testid="${testid}"]`
    ) as HTMLElement & { getLayerEl?: () => HTMLElement | null };
    const layer = child?.getLayerEl?.();
    return layer?.getAttribute('data-testid') ?? null;
  }, childTestId);
}

test.describe('<map-extent> inside a host shadow root', () => {
  test('getMapEl() returns the enclosing <mapml-viewer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getMapElId(page, 'test-extent')).toBe('viewer');
  });

  test('getLayerEl() returns the enclosing <map-layer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getLayerElId(page, 'test-extent')).toBe('test-layer');
  });
});

test.describe('<map-feature> inside a host shadow root', () => {
  test('getMapEl() returns the enclosing <mapml-viewer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getMapElId(page, 'test-feature')).toBe('viewer');
  });

  test('getLayerEl() returns the enclosing <map-layer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getLayerElId(page, 'test-feature')).toBe('test-layer');
  });
});

test.describe('<map-input> inside a host shadow root', () => {
  test('getMapEl() returns the enclosing <mapml-viewer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getMapElId(page, 'test-input')).toBe('viewer');
  });

  test('getLayerEl() returns the enclosing <map-layer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getLayerElId(page, 'test-input')).toBe('test-layer');
  });
});

test.describe('<map-link> inside a host shadow root', () => {
  test('getMapEl() returns the enclosing <mapml-viewer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getMapElId(page, 'test-link')).toBe('viewer');
  });

  test('getLayerEl() returns the enclosing <map-layer>', async ({ page }) => {
    await gotoFixture(page);
    expect(await getLayerElId(page, 'test-link')).toBe('test-layer');
  });
});
