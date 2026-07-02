import type { MapmlProjection } from '../core/projection';

export interface RendererInitOptions {
  container: HTMLElement;
  projection: MapmlProjection;
  /** [longitude, latitude] */
  center: [number, number];
  zoom: number;
  /** Optional lower zoom bound; defaults to MapLibre's own minimum. */
  minZoom?: number;
  /** Optional upper zoom bound; defaults to MapLibre's own maximum. */
  maxZoom?: number;
  controls?: boolean;
  /**
   * Localized UI strings for renderer-owned controls (zoom, fullscreen,
   * attribution, geolocate). Keys use the renderer's own namespace —
   * for MapLibre that's `NavigationControl.ZoomIn`, `FullscreenControl.Enter`,
   * etc. — because we can't retroactively change MapLibre's stock
   * button labels without hijacking its constructor.
   *
   * Set once at map creation; changing the viewer's locale later won't
   * relabel these buttons, matching MapML.js which also picks locale
   * once per install.
   */
  locale?: Record<string, string>;
}

export interface RasterTileLayerOptions {
  /** Stable id assigned by the caller; used by `removeLayer`. */
  id: string;
  /** Fully-substituted tile URL templates (MapLibre interpolates `{z}/{x}/{y}`). */
  tiles: string[];
  /** Tile pixel size; defaults to 256. */
  tileSize?: number;
  /** `xyz` (default) or `tms` (y-flipped). */
  scheme?: 'xyz' | 'tms';
  /** Optional attribution HTML. */
  attribution?: string;
  minzoom?: number;
  maxzoom?: number;
  /** When false, the layer is added with `visibility: none`. */
  visible?: boolean;
}

/**
 * Renderer-agnostic contract that the MapML custom elements depend on.
 *
 * The MapLibre implementation lives in `./MapLibreRenderer.ts`. A future
 * Leaflet implementation could conform to the same interface so both renderers
 * can be exercised by the same MapML element layer.
 *
 * The interface will grow as porting work proceeds (image layers, feature
 * layers, control registration, event subscription, point/feature querying).
 */
export interface MapRenderer {
  init(options: RendererInitOptions): void | Promise<void>;
  setView(center: [number, number], zoom: number): void;
  destroy(): void;

  /** Resolves once the underlying map is ready to accept sources/layers. */
  whenReady(): Promise<void>;

  addRasterTileLayer(options: RasterTileLayerOptions): void;
  removeLayer(id: string): void;
  /**
   * Move the layer with `id` so it renders above the layer with
   * `beforeId`, or to the top of the stack when `beforeId` is omitted.
   * No-op when `id` isn't registered. Used to keep the renderer's z-order
   * in sync with `<map-layer>` / `<map-extent>` DOM order after
   * drag-to-reorder in the layer control.
   */
  moveLayer(id: string, beforeId?: string): void;
  setLayerVisibility(id: string, visible: boolean): void;
  /** Opacity in [0..1]. For raster layers this maps to `raster-opacity`. */
  setLayerOpacity(id: string, opacity: number): void;
}
