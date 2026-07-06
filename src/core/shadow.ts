/**
 * Shadow-DOM-aware traversal helpers.
 *
 * MapML `<map-layer>` grafts a remote MapML document into its own
 * shadow root when `src` is set (see MapML.js `src/layer.js`
 * `copyRemoteContentToShadowRoot`). Remote-hosted `<map-extent>`,
 * `<map-link>`, `<map-feature>`, `<map-meta>` etc. therefore need to
 * be able to reach *up* past the shadow boundary to their owning
 * `<map-layer>` — and consumers (attribution, layer control, viewer
 * validation) need to walk *down* into the shadow to find them.
 *
 * `Element.closest()` deliberately does **not** cross shadow
 * boundaries, so we can't use it for the up-walk. These helpers
 * step through `ShadowRoot.host` when they hit one.
 *
 * The port doesn't attach a shadow root on `<map-layer>` yet
 * (Slice B lands that with `src` fetching), so for now these helpers
 * degrade to the same behaviour as `closest()` / `element.children`.
 * They exist so the many child-walking / parent-walking sites can be
 * refactored once, ahead of the fetch work, without a behaviour
 * change.
 */

/**
 * Return the parent element of `node`, crossing shadow-root
 * boundaries by using `ShadowRoot.host`. Returns `null` when the walk
 * reaches the top-level document without finding an ancestor Element.
 */
export function shadowCrossingParentElement(node: Node): Element | null {
  const parent = node.parentNode;
  if (parent === null) return null;
  if (parent instanceof Element) return parent;
  if (parent instanceof ShadowRoot) return parent.host as Element;
  return null;
}

/**
 * Like `Element.closest()` but crosses shadow-root boundaries. Walks
 * up from `start` (inclusive) until a matching ancestor is found or
 * the document root is reached.
 */
export function shadowCrossingClosest<T extends Element>(
  start: Element,
  predicate: (el: Element) => el is T
): T | null {
  let current: Element | null = start;
  while (current !== null) {
    if (predicate(current)) return current;
    current = shadowCrossingParentElement(current);
  }
  return null;
}

/**
 * Tag-based shadow-crossing ancestor lookup. Used by `connectedCallback`
 * cache-at-connect sites where the target element (viewer / layer /
 * extent) may not have upgraded yet — `instanceof` would return false
 * for a not-yet-upgraded custom element, but its `tagName` is
 * dependable. Tag comparison is case-insensitive per DOM conventions
 * (custom-element names are always lowercase, but the host document's
 * `tagName` may report upper for HTML-namespaced parsing).
 */
export function shadowCrossingClosestByTag(
  start: Element,
  tagName: string
): Element | null {
  const lower = tagName.toLowerCase();
  let current: Element | null = start;
  while (current !== null) {
    if (current.tagName.toLowerCase() === lower) return current;
    current = shadowCrossingParentElement(current);
  }
  return null;
}

/**
 * The MapML content root for an element that can carry children in
 * either its light DOM or its shadow DOM. `<map-layer>` returns its
 * shadow root once one is attached (from Slice B onwards); every
 * other element (and `<map-layer>` before its `src` is fetched)
 * returns `this` — the element itself — so consumers can walk
 * `.children` / `querySelector` uniformly regardless of where the
 * MapML content actually lives.
 *
 * The return type is `HTMLElement | ShadowRoot` because both expose
 * the read-only `children`, `querySelector`, and `querySelectorAll`
 * members the callers use. TypeScript's structural typing keeps the
 * ergonomics identical to a plain `HTMLElement` return.
 */
export type ContentRoot = HTMLElement | ShadowRoot;

/**
 * Resolve the content root of a host element: its shadow root if
 * one is attached (Slice B: remote-content `<map-layer src="…">`),
 * otherwise the element itself. Callers can then use
 * `root.children` / `root.querySelector(...)` uniformly.
 */
export function contentRootOf(host: HTMLElement): ContentRoot {
  return host.shadowRoot ?? host;
}
