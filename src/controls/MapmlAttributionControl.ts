import maplibregl from 'maplibre-gl';

/**
 * MapML-flavoured attribution control.
 *
 * Extends MapLibre's `AttributionControl` and overrides `_updateAttributions`
 * to:
 *
 *   1. Put the Maps for HTML Community Group prefix (icon + link) FIRST,
 *      i.e. left-most in the expanded popover — MapML.js policy.
 *      MapLibre's stock control sorts attributions by length, which
 *      pushes our long HTML prefix to the right.
 *
 *   2. Preserve source insertion order for the rest. Sources are added
 *      to the map in `<map-layer>` DOM order, so this yields layer-order
 *      attribution. MapLibre's stock control length-sorts and does
 *      substring-dedup, both of which scramble that order.
 *
 *   3. Bypass MapLibre's `DOM.sanitize`, which strips `src` attributes
 *      containing `data:` URLs and thereby breaks the inlined W3C-CG
 *      badge (the icon renders as a broken image otherwise). Inputs are
 *      trusted: the prefix is a hardcoded constant in mapml-viewer.ts;
 *      `<map-link rel="license">` title/href values are escaped in
 *      map-link.ts's `formatLicenseLink`.
 *
 * All other behaviour (compact toggle, resize/drag reactivity, `<details>`
 * open state, ARIA wiring) is inherited unchanged from the base class.
 */
export class MapmlAttributionControl extends maplibregl.AttributionControl {
  override _updateAttributions(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const style = (this._map as any)?.style;
    if (!style) return;

    const parts: string[] = [];
    const seen = new Set<string>();

    // 1) Custom prefix always FIRST.
    const custom = this.options.customAttribution;
    if (typeof custom === 'string') {
      const trimmed = custom.trim();
      if (trimmed && !seen.has(trimmed)) {
        parts.push(custom);
        seen.add(trimmed);
      }
    } else if (Array.isArray(custom)) {
      for (const c of custom) {
        if (typeof c !== 'string') continue;
        const trimmed = c.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        parts.push(c);
        seen.add(trimmed);
      }
    }

    // 2) Source attributions in insertion order (= layer add order).
    //    `tileManagers` is a plain object; ES2015+ preserves insertion
    //    order for string keys, which matches MapLibre's own iteration.
    const tileManagers = style.tileManagers ?? {};
    for (const id in tileManagers) {
      const tm = tileManagers[id];
      if (!(tm.used || tm.usedForTerrain)) continue;
      const src = tm.getSource?.();
      const attr: unknown = src?.attribution;
      if (typeof attr !== 'string') continue;
      const trimmed = attr.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      parts.push(attr);
      seen.add(trimmed);
    }

    const html = parts.join(' | ');
    if (html === this._attribHTML) return;
    this._attribHTML = html;

    if (parts.length > 0) {
      // Direct innerHTML assignment; deliberately bypasses MapLibre's
      // DOM.sanitize. See file header for the trust argument.
      this._innerContainer.innerHTML = html;
      this._container.classList.remove('maplibregl-attrib-empty');
    } else {
      this._container.classList.add('maplibregl-attrib-empty');
    }
  }
}
