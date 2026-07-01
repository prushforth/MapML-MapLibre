import type { MapmlViewer } from '../elements/mapml-viewer';
import type { Locale } from '../i18n/locale';

/**
 * Right-click / keyboard-activated context menu for `<mapml-viewer>`.
 *
 * Item ordering matches MapML.js's `src/mapml/handlers/ContextMenu.js`
 * verbatim (Back / Forward / Reload / Fullscreen / — / Copy / Paste /
 * — / Toggle Controls / Toggle Debug Mode). Items whose backing
 * feature isn't ported yet ship *disabled* (aria-disabled=true) so:
 *
 *   1. Authors can see, in every shipped language, which UI is
 *      coming — the localized labels reserve their slots.
 *   2. Focus order and keyboard navigation match MapML.js today, so
 *      when the underlying features land the enabled state is the only
 *      thing that flips.
 *   3. The View Map Source item at MapML.js index 10 is intentionally
 *      omitted for now; add it back alongside the actual serializer.
 *
 * Currently active items: Back / Forward / Reload / Fullscreen /
 * Toggle Controls.  Deferred (disabled) items: Copy (Map / Extent /
 * Location submenu — parent shown as a single disabled entry with a
 * `\u25B8` submenu indicator; the submenu itself is not built yet),
 * Paste, Toggle Debug Mode.
 *
 * The menu is rendered into the viewer's shadow root (not into a
 * MapLibre control well) so its positioning is unconstrained.
 *
 * Keyboard semantics match MapML.js
 * (see src/mapml/handlers/ContextMenu.js + src/mapml-viewer.js):
 *
 *   Map-wide (viewer focused, menu may be closed):
 *     - `Ctrl+R`   reload (only when the history ring has > 1 entry;
 *                  otherwise the browser's own reload is allowed through)
 *     - `Alt+ArrowLeft`   back()
 *     - `Alt+ArrowRight`  forward()
 *
 *   Menu-open (focus inside the menu):
 *     - `F`   toggle fullscreen
 *     - `T`   toggle controls
 *     - `Enter` / `Space`   activate focused item
 *     - `Escape`   close
 *     - `ArrowUp` / `ArrowDown` / `Home` / `End`   navigation
 *
 * Labels are pulled from {@link Locale} so the menu shows the same
 * strings as MapML.js and the Firefox MapML extension in every
 * shipped language. Shortcut hints stay English by policy — they
 * mirror physical keys, not the UI text.
 *
 * Project policy: "Toggle Controls" adds or removes the viewer's
 * `controls` attribute (matching MapML.js's `_toggleControls` in
 * src/mapml/handlers/ContextMenu.js, which flips `mapEl.controls`).
 * The attribute observer in {@link MapmlViewer} then installs or
 * uninstalls every optional control. The attribution control is
 * *sacred* — it lives outside `#installControls` / `#uninstallControls`
 * so authors cannot, even inadvertently, suppress the data-licensing UI.
 */
export class ContextMenu {
  readonly #viewer: MapmlViewer;
  readonly #locale: Locale;
  readonly #menu: HTMLDivElement;
  #items: ContextMenuItem[] = [];
  #activeIndex = 0;
  #wasOpenedByKeyboard = false;
  #onHistoryChanged: () => void;
  #onDocumentMouseDown: (e: MouseEvent) => void;
  #onDocumentKeyDown: (e: KeyboardEvent) => void;
  #onFullscreenChange: () => void;
  #mapContextHandler: ((e: { point: { x: number; y: number } }) => void) | undefined;

  constructor(viewer: MapmlViewer, mountInto: ShadowRoot, locale: Locale) {
    this.#viewer = viewer;
    this.#locale = locale;

    this.#menu = document.createElement('div');
    this.#menu.className = 'mapml-contextmenu';
    this.#menu.setAttribute('role', 'menu');
    this.#menu.setAttribute('tabindex', '-1');
    this.#menu.hidden = true;
    mountInto.appendChild(this.#menu);

    this.#buildItems();

    this.#onHistoryChanged = (): void => this.#updateEnabledState();
    this.#onDocumentMouseDown = (e: MouseEvent): void => {
      if (!this.#menu.hidden && !e.composedPath().includes(this.#menu)) {
        this.close();
      }
    };
    this.#onDocumentKeyDown = (e: KeyboardEvent): void => this.#handleDocumentKeyDown(e);
    this.#onFullscreenChange = (): void => this.#syncFullscreenLabel();

    this.#viewer.addEventListener('mapml:historychanged', this.#onHistoryChanged);
    this.#menu.addEventListener('keydown', this.#onMenuKeyDown);
    document.addEventListener('mousedown', this.#onDocumentMouseDown, true);
    document.addEventListener('keydown', this.#onDocumentKeyDown);
    document.addEventListener('fullscreenchange', this.#onFullscreenChange);

    void this.#bindToCanvas();
    this.#updateEnabledState();
  }

  destroy(): void {
    this.#viewer.removeEventListener('mapml:historychanged', this.#onHistoryChanged);
    this.#menu.removeEventListener('keydown', this.#onMenuKeyDown);
    document.removeEventListener('mousedown', this.#onDocumentMouseDown, true);
    document.removeEventListener('keydown', this.#onDocumentKeyDown);
    document.removeEventListener('fullscreenchange', this.#onFullscreenChange);

    const map = this.#viewer.renderer.map;
    if (map) {
      if (this.#mapContextHandler) map.off('contextmenu', this.#mapContextHandler);
    }

    this.#menu.remove();
  }

  async #bindToCanvas(): Promise<void> {
    await this.#viewer.whenReady();
    const map = this.#viewer.renderer.map;
    if (!map) return;
    this.#mapContextHandler = (e): void => {
      this.#openAtPoint(e.point.x, e.point.y, false);
    };
    map.on('contextmenu', this.#mapContextHandler);
  }

  #buildItems(): void {
    const L = this.#locale;
    const make = (def: ItemDef): ContextMenuItem => {
      if (def.kind === 'separator') {
        const sep = document.createElement('div');
        sep.className = 'mapml-contextmenu-separator';
        sep.setAttribute('role', 'separator');
        this.#menu.appendChild(sep);
        return { kind: 'separator', el: sep };
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mapml-contextmenu-item';
      btn.setAttribute('role', 'menuitem');
      btn.dataset.id = def.id;
      btn.tabIndex = -1;
      // `<span class="mapml-contextmenu-submenu-indicator">` — separate
      // element (not concatenated into the label text) so tests can
      // assert against the label alone with `:has-text` / `toContainText`.
      const indicator = def.submenuIndicator
        ? '<span class="mapml-contextmenu-submenu-indicator" aria-hidden="true">\u25B8</span>'
        : '';
      btn.innerHTML = `<span>${def.label}</span>${indicator}${def.kbd ? `<kbd>${def.kbd}</kbd>` : ''}`;
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        def.run();
        this.close();
      });
      this.#menu.appendChild(btn);
      return {
        kind: 'item',
        el: btn,
        id: def.id,
        isEnabled: def.isEnabled ?? ((): boolean => true)
      };
    };

    // Order and shortcut-hint text taken from MapML.js ContextMenu.js.
    // Items whose backing feature isn't ported yet are added disabled so
    // the localized label reserves its slot and focus order stays stable.
    // MapML.js index → our index (mapping shown for clarity):
    //   0 Back, 1 Forward, 2 Reload, 3 Fullscreen, 4 sep,
    //   5 Copy (submenu), 6 Paste, 7 sep, 8 Toggle Controls, 9 Debug,
    //   (10 View Source — deferred, not added here).
    this.#items = [
      make({ kind: 'item', id: 'back', label: L.cmBack, kbd: 'Alt+Left Arrow', run: () => this.#viewer.back(), isEnabled: () => this.#viewer.historyIndex > 0 }),
      make({ kind: 'item', id: 'forward', label: L.cmForward, kbd: 'Alt+Right Arrow', run: () => this.#viewer.forward(), isEnabled: () => this.#viewer.historyIndex + 1 < this.#viewer.historyLength }),
      make({ kind: 'item', id: 'reload', label: L.cmReload, kbd: 'Ctrl+R', run: () => this.#viewer.reload(), isEnabled: () => this.#viewer.historyIndex > 0 }),
      make({ kind: 'item', id: 'fullscreen', label: L.btnFullScreen, kbd: 'F', run: () => this.#toggleFullscreen() }),
      make({ kind: 'separator' }),
      // Copy has a Map / Extent / Location submenu in MapML.js. The
      // parent entry is disabled today; the submenu popup is not built
      // yet (deferred with the copy feature). The trailing `\u25B8`
      // marks it visually as a "will open a submenu" item so we don't
      // silently change the DOM shape when the submenu ships.
      make({ kind: 'item', id: 'copy', label: L.cmCopyCoords, kbd: 'C', submenuIndicator: true, run: () => {}, isEnabled: () => false }),
      make({ kind: 'item', id: 'paste', label: L.cmPasteLayer, kbd: 'P', run: () => {}, isEnabled: () => false }),
      make({ kind: 'separator' }),
      make({ kind: 'item', id: 'toggle-controls', label: L.cmToggleControls, kbd: 'T', run: () => this.#toggleControls() }),
      make({ kind: 'item', id: 'toggle-debug', label: L.cmToggleDebug, kbd: 'D', run: () => {}, isEnabled: () => false })
    ];
  }

  #updateEnabledState(): void {
    for (const item of this.#items) {
      if (item.kind !== 'item') continue;
      const enabled = item.isEnabled();
      item.el.disabled = !enabled;
      item.el.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    }
    this.#syncFullscreenLabel();
  }

  /**
   * Swap the fullscreen item's label between “View fullscreen” and
   * “Exit fullscreen” based on the current fullscreen element. We use
   * the same target as the MapLibre `FullscreenControl` (the map
   * container) so the menu, the control, and the browser stay in sync.
   */
  #syncFullscreenLabel(): void {
    const item = this.#items.find((it) => it.kind === 'item' && it.id === 'fullscreen');
    if (!item || item.kind !== 'item') return;
    const inFs = this.#isFullscreen();
    const label = inFs ? this.#locale.btnExitFullScreen : this.#locale.btnFullScreen;
    item.el.innerHTML = `<span>${label}</span><kbd>F</kbd>`;
  }

  #fullscreenTarget(): HTMLElement | undefined {
    // Match the element passed to MapLibre's FullscreenControl in
    // mapml-viewer.ts (the viewer host) so the control and the menu
    // agree on what "fullscreen" means. Fullscreening the host keeps
    // the menu rendered (it's a sibling of the map container inside
    // the shadow root).
    return this.#viewer;
  }

  #isFullscreen(): boolean {
    const target = this.#fullscreenTarget();
    if (!target) return false;
    return document.fullscreenElement === target;
  }

  #openAtPoint(x: number, y: number, byKeyboard: boolean): void {
    this.#updateEnabledState();
    this.#wasOpenedByKeyboard = byKeyboard;
    this.#menu.hidden = false;

    const host = this.#viewer.getBoundingClientRect();
    const menuW = this.#menu.offsetWidth;
    const menuH = this.#menu.offsetHeight;
    const maxX = Math.max(0, host.width - menuW - 2);
    const maxY = Math.max(0, host.height - menuH - 2);
    this.#menu.style.left = `${Math.min(Math.max(0, x), maxX)}px`;
    this.#menu.style.top = `${Math.min(Math.max(0, y), maxY)}px`;

    if (byKeyboard) {
      const first = this.#firstEnabledIndex();
      if (first >= 0) this.#focusItem(first);
      else this.#menu.focus();
    }
  }

  close(): void {
    if (this.#menu.hidden) return;
    this.#menu.hidden = true;
    if (this.#wasOpenedByKeyboard) {
      this.#viewer.renderer.map?.getCanvas().focus();
    }
    this.#wasOpenedByKeyboard = false;
  }

  // --- Keyboard handlers ---

  /**
   * Document-level fallback so map-wide bindings work even when focus
   * is on the viewer host (or its shadow root) rather than the canvas
   * itself. We only act when the event's composed path includes our
   * viewer, to avoid swallowing keys for other elements on the page.
   */
  #handleDocumentKeyDown(e: KeyboardEvent): void {
    const path = e.composedPath();
    if (!path.includes(this.#viewer)) return;

    // Escape closes the menu from anywhere when it's open. Matches
    // MapML.js where Escape on the map keydown handler closes it.
    if (!this.#menu.hidden && e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }

    // ContextMenu / Shift+F10 toggle the menu — close when already open.
    if (!this.#menu.hidden && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault();
      this.close();
      return;
    }

    if (this.#menu.hidden) {
      this.#handleMapWideShortcut(e);
    }
  }

  /**
   * Map-wide bindings, plus the ContextMenu / Shift+F10 keys that open the
   * menu itself. Mirrors MapML.js's mapml-viewer.js keydown handler
   * (Ctrl+R / Alt+Arrow) plus the menu-open hotkeys.
   */
  #handleMapWideShortcut(e: KeyboardEvent): void {
    if (this.#menu.hidden && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      // Defer to LayerContextMenu when focus is inside a layer or
      // extent fieldset — that menu will open at the fieldset instead
      // of at map center. Also stand down if a layer / extent menu is
      // already open (focus is on its buttons, not in a fieldset, but
      // stealing the shortcut would open a second menu on top).
      if (this.#isFocusInLayerFieldset() || this.#isLayerContextMenuOpen()) return;
      e.preventDefault();
      const rect = this.#viewer.renderer.map!.getCanvas().getBoundingClientRect();
      const host = this.#viewer.getBoundingClientRect();
      this.#openAtPoint(
        rect.left - host.left + rect.width / 2,
        rect.top - host.top + rect.height / 2,
        true
      );
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (e.code === 'ArrowLeft') {
        e.preventDefault();
        this.#viewer.back();
        return;
      }
      if (e.code === 'ArrowRight') {
        e.preventDefault();
        this.#viewer.forward();
        return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyR' && !e.altKey && !e.shiftKey) {
      if (this.#viewer.historyLength > 1) {
        e.preventDefault();
        this.#viewer.reload();
      }
    }
  }

  /**
   * True when focus is currently on an element inside a layer or extent
   * fieldset of the LayerControl. Lives here (rather than being pulled
   * from LayerContextMenu) so ContextMenu stays self-sufficient — the
   * check is a couple of `closest()` calls against the shadow root.
   */
  #isFocusInLayerFieldset(): boolean {
    const shadow = this.#viewer.shadowRoot;
    if (!shadow) return false;
    let active: Element | null = shadow.activeElement;
    if (!active) return false;
    while (active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return !!active.closest(
      'fieldset.mapml-layer-item, fieldset.mapml-layer-extent'
    );
  }

  /**
   * True while either the layer-menu or extent-menu popup owned by
   * `LayerContextMenu` is visible. Same detection strategy as
   * LayerControl uses when deciding whether to auto-collapse.
   */
  #isLayerContextMenuOpen(): boolean {
    const shadow = this.#viewer.shadowRoot;
    if (!shadow) return false;
    const menus = shadow.querySelectorAll<HTMLElement>(
      '.mapml-contextmenu.mapml-layer-menu, .mapml-contextmenu.mapml-extent-menu'
    );
    for (const menu of menus) {
      if (!menu.hidden) return true;
    }
    return false;
  }

  /**
   * Menu-open bindings: single-letter item shortcuts plus navigation.
   * Mirrors `_onKeyDown` in MapML.js's ContextMenu.js — which exits
   * early when the menu isn't visible, so the same keys do nothing when
   * the menu is closed.
   */
  #onMenuKeyDown = (e: KeyboardEvent): void => {
    switch (e.code) {
      case 'Escape':
        e.preventDefault();
        this.close();
        return;
      case 'ArrowDown':
        e.preventDefault();
        this.#moveFocus(1);
        return;
      case 'ArrowUp':
        e.preventDefault();
        this.#moveFocus(-1);
        return;
      case 'Tab':
        // Trap Tab / Shift+Tab inside the menu and cycle like the arrow
        // keys. Matches MapML.js's ContextMenu, which treats Tab as
        // ArrowDown and Shift+Tab as ArrowUp (see `_onKeyDown`).
        e.preventDefault();
        this.#moveFocus(e.shiftKey ? -1 : 1);
        return;
      case 'Home':
        e.preventDefault();
        this.#focusItem(this.#firstEnabledIndex());
        return;
      case 'End':
        e.preventDefault();
        this.#focusItem(this.#lastEnabledIndex());
        return;
      case 'Enter':
      case 'Space': {
        const active = this.#items[this.#activeIndex];
        if (active && active.kind === 'item' && !active.el.disabled) {
          e.preventDefault();
          active.el.click();
        }
        return;
      }
      case 'KeyT':
        e.preventDefault();
        this.#toggleControls();
        this.close();
        return;
      case 'KeyF':
        e.preventDefault();
        this.#toggleFullscreen();
        this.close();
        return;
    }
  };

  // --- Navigation helpers ---

  #moveFocus(delta: 1 | -1): void {
    const n = this.#items.length;
    if (n === 0) return;
    let i = this.#activeIndex;
    for (let step = 0; step < n; step++) {
      i = (i + delta + n) % n;
      const it = this.#items[i]!;
      if (it.kind === 'item' && !it.el.disabled) {
        this.#focusItem(i);
        return;
      }
    }
  }

  #firstEnabledIndex(): number {
    for (let i = 0; i < this.#items.length; i++) {
      const it = this.#items[i]!;
      if (it.kind === 'item' && !it.el.disabled) return i;
    }
    return -1;
  }

  #lastEnabledIndex(): number {
    for (let i = this.#items.length - 1; i >= 0; i--) {
      const it = this.#items[i]!;
      if (it.kind === 'item' && !it.el.disabled) return i;
    }
    return -1;
  }

  #focusItem(i: number): void {
    if (i < 0) return;
    for (let j = 0; j < this.#items.length; j++) {
      const it = this.#items[j]!;
      if (it.kind !== 'item') continue;
      it.el.tabIndex = j === i ? 0 : -1;
    }
    this.#activeIndex = i;
    const it = this.#items[i];
    if (it && it.kind === 'item') it.el.focus();
  }

  // --- Actions ---

  /**
   * Flip the viewer's `controls` property, mirroring MapML.js's
   * `_toggleControls` in `src/mapml/handlers/ContextMenu.js`
   * (`if (mapEl.controls) mapEl.controls = false; else mapEl.controls = true;`).
   * The setter on {@link MapmlViewer} reflects to the `controls`
   * attribute, and the viewer's `attributeChangedCallback` handles
   * install/uninstall of the individual controls (zoom, fullscreen,
   * layer control, reload, scale, geolocate). Attribution is sacred
   * and lives outside that path.
   */
  #toggleControls(): void {
    this.#viewer.controls = !this.#viewer.controls;
  }

  #toggleFullscreen(): void {
    if (this.#isFullscreen()) {
      void document.exitFullscreen();
      return;
    }
    const target = this.#fullscreenTarget();
    if (target) void target.requestFullscreen();
  }
}

type ItemDef =
  | { kind: 'separator' }
  | {
      kind: 'item';
      id: string;
      label: string;
      kbd?: string;
      /**
       * If true, the item renders a trailing `\u25B8` glyph indicating
       * that activating it will open a submenu. Used today only by the
       * disabled Copy item (submenu popup is deferred); when the actual
       * submenu ships, this flag stays true and the click handler is
       * what changes.
       */
      submenuIndicator?: boolean;
      run: () => void;
      isEnabled?: () => boolean;
    };

type ContextMenuItem =
  | { kind: 'separator'; el: HTMLDivElement }
  | { kind: 'item'; el: HTMLButtonElement; id: string; isEnabled: () => boolean };
