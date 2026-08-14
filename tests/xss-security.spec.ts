import { expect, test, type Page } from '@playwright/test';

/**
 * XSS regression tests for the three author-untrusted URL sinks that
 * were hardened after the initial port. A `<map-feature>` /
 * `<map-link>` / pasted layer can arrive verbatim from an attacker
 * (copied MapML, a remote layer, clipboard content), so every sink
 * that navigates with an author-supplied URL must refuse a
 * `javascript:` (or any non-http(s)) scheme.
 *
 * Vectors covered:
 *   1. `<map-a href="javascript:…">` feature activation must NOT reach
 *      `window.location.href = href` in
 *      [handleFeatureLink](../src/core/featureLinks.ts).
 *   2. `<map-link rel="license" href="javascript:…">` must render in
 *      the attribution control as inert text — never a clickable
 *      `javascript:` anchor
 *      ([formatLicenseLink](../src/elements/map-link.ts)).
 *   3. Pasting a `javascript:` URL via the context menu must NOT graft
 *      a `<map-layer src="javascript:…">`
 *      ([pasteUrlToViewer](../src/controls/contextMenuCopyPaste.ts)).
 *
 * Each `javascript:` URL sets a `window.__…Xss` sentinel so a
 * regression flips the flag observably rather than relying on a
 * swallowed `alert`.
 *
 * Fixture: [demo/xss-security.html](../demo/xss-security.html).
 */

const FIXTURE = '/demo/xss-security.html';

async function waitForViewer(page: Page): Promise<void> {
  await page.locator('mapml-viewer canvas.maplibregl-canvas').waitFor();
}

/** Focus the feature focus-proxy whose aria-label starts with `prefix`. */
async function focusProxyByCaption(page: Page, prefix: string): Promise<void> {
  await page.evaluate((p) => {
    const viewer = document.querySelector('mapml-viewer');
    const proxies = viewer?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
      '.mapml-feature-focus-proxy'
    );
    const target = Array.from(proxies ?? []).find((el) =>
      (el.getAttribute('aria-label') ?? '').startsWith(p)
    );
    target?.focus();
  }, prefix);
}

test.describe('XSS hardening', () => {
  test('`<map-a href="javascript:">` activation does not execute the URL', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    // Sentinel starts cleared. If `handleFeatureLink`'s scheme guard
    // regressed, `window.location.href = 'javascript:window.__mapaXss=1'`
    // would execute in this page's global scope and flip it to 1.
    await page.evaluate(() => {
      (window as unknown as { __mapaXss: number }).__mapaXss = 0;
    });

    // Wait until the linked feature's focus proxy has mounted.
    await page.waitForFunction(() => {
      const viewer = document.querySelector('mapml-viewer');
      const proxies = viewer?.shadowRoot?.querySelectorAll(
        '.mapml-feature-focus-proxy'
      );
      return Array.from(proxies ?? []).some((el) =>
        (el.getAttribute('aria-label') ?? '').startsWith('Evil link feature')
      );
    });

    const urlBefore = page.url();
    await focusProxyByCaption(page, 'Evil link feature');
    await page.keyboard.press('Enter');

    // Give any (regressed) navigation / script execution a microtask
    // to land before asserting.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));

    const xss = await page.evaluate(
      () => (window as unknown as { __mapaXss: number }).__mapaXss
    );
    expect(xss).toBe(0);
    // The page must not have navigated away either.
    expect(page.url()).toBe(urlBefore);
  });

  test('`<map-link rel="license" href="javascript:">` renders as inert text, not a link', async ({
    page
  }) => {
    await page.goto(FIXTURE, { waitUntil: 'networkidle' });
    await waitForViewer(page);

    const viewer = page.locator('mapml-viewer');

    // Force the compact attribution popover open so its inner links
    // are queryable (same idempotent approach as attribution.spec.ts).
    await page.evaluate(() => {
      const v = document.querySelector('mapml-viewer');
      const details = v?.shadowRoot?.querySelector<HTMLDetailsElement>(
        '.maplibregl-ctrl-attrib'
      );
      if (details) {
        details.open = true;
        details.classList.add('maplibregl-compact-show');
      }
    });

    const inner = viewer.locator(
      '.maplibregl-ctrl-attrib .maplibregl-ctrl-attrib-inner'
    );
    // The evil license title still surfaces (as text), so we know the
    // attribution pipeline processed it rather than dropping it.
    await expect(inner).toContainText('Evil License');

    // But it must NOT be rendered as a `javascript:` anchor.
    await expect(
      viewer.locator('.maplibregl-ctrl-attrib a[href^="javascript:"]')
    ).toHaveCount(0);

    // And the sentinel the URL would set was never executed.
    const xss = await page.evaluate(
      () => (window as unknown as { __licenseXss?: number }).__licenseXss ?? 0
    );
    expect(xss).toBe(0);
  });

  test.describe('paste a `javascript:` URL', () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

    test('is ignored — no `<map-layer>` is grafted', async ({ page }) => {
      await page.goto(FIXTURE, { waitUntil: 'networkidle' });
      const viewer = page.locator('mapml-viewer');
      await viewer.locator('canvas.maplibregl-canvas').waitFor();

      await page.evaluate(() => {
        (window as unknown as { __pasteXss: number }).__pasteXss = 0;
        return navigator.clipboard.writeText('javascript:window.__pasteXss=1');
      });

      const before = await viewer.evaluate(
        (el) => (el as unknown as { layers: readonly unknown[] }).layers.length
      );

      await viewer.locator('canvas.maplibregl-canvas').click({ button: 'right' });
      await page.keyboard.press('p');

      // The paste flow is async (clipboard read → fetch attempt →
      // scheme guard). Give it a beat to run and prove nothing landed.
      await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));

      const after = await viewer.evaluate(
        (el) => (el as unknown as { layers: readonly unknown[] }).layers.length
      );
      expect(after).toBe(before);

      // No layer with a javascript: src anywhere in the light DOM.
      await expect(
        viewer.locator('map-layer[src^="javascript:"]')
      ).toHaveCount(0);

      // And the sentinel never executed.
      const xss = await page.evaluate(
        () => (window as unknown as { __pasteXss?: number }).__pasteXss ?? 0
      );
      expect(xss).toBe(0);
    });
  });
});
