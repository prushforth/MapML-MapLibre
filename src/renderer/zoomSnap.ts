/**
 * Keep a MapLibre map on whole MapML zoom levels, as Leaflet's default
 * `zoomSnap: 1` keeps MapML.js: zoom buttons, keys, double-click, the
 * wheel, pinch and `fitBounds` all land on a level of the viewer's
 * projection.
 *
 * Where a MapML level is a whole MapLibre zoom (OSMTILE, WGS84, APSTILE;
 * see `core/zoomScale.ts` {@link mapLibreZoomSnap}) the map is built with
 * MapLibre's own `zoomSnap: 1`, which snaps every camera method and
 * gesture handler. CBMTILE's levels are cartographic scales, unevenly
 * spaced on MapLibre's scale, so its map's camera methods are wrapped to
 * snap to the resolution table instead: `jumpTo` / `easeTo` / `flyTo` to
 * the nearest level and `cameraForBounds` (so `fitBounds`) down a level.
 *
 * A gesture that ends between levels without going through a camera
 * method — a pinch released without inertia, or CBMTILE's wheel, which
 * MapLibre zooms frame by frame — settles on a level after its
 * `zoomend`: the nearest for a pinch, as Leaflet's touch zoom does on
 * `touchend`, and the next one in the wheel's direction, as Leaflet's
 * scroll-wheel zoom (and MapLibre's, under `zoomSnap`) does. Until that
 * settling animation starts, {@link ZoomSnap.isSettling} is true, so the
 * viewer can leave the in-between view out of its history.
 *
 * `zoomIn` / `zoomOut` step one level from the level the map is zooming
 * to, so repeated clicks of a zoom button add up as they do in Leaflet.
 */
import type * as maplibregl from 'maplibre-gl';
import {
  isWholeMapmlLevel,
  mapLibreZoomSnap,
  snapMapLibreZoom,
  toMapLibreZoom,
  toMapmlZoom
} from '../core/zoomScale';

/** Leaflet's zoom animation lasts 0.25 s. */
const SETTLE_DURATION = 250;

const EPSILON = 1e-9;

export interface ZoomSnap {
  /** True from a between-levels `zoomend` until its settling animation starts. */
  isSettling(): boolean;
  /**
   * Snap to another projection's levels from now on (a live projection
   * switch). The listeners stay where they are, so they still run first.
   */
  setProjection(projection: string): void;
  destroy(): void;
}

type CameraOptionsWithZoom = { zoom?: number };

/**
 * Snap `map` to `projection`'s levels. Call right after the map is
 * constructed with `zoomSnap: mapLibreZoomSnap(projection)`, before any
 * other `zoomend` listener is added, so {@link ZoomSnap.isSettling} is
 * current when the others run.
 */
export function installZoomSnap(map: maplibregl.Map, initialProjection: string): ZoomSnap {
  let projection = initialProjection;
  const restoreSteps = snapZoomSteps(map, () => projection);
  const cameraSnap = (p: string): (() => void) =>
    mapLibreZoomSnap(p) ? () => {} : snapCameraMethods(map, p);
  let restoreCamera = cameraSnap(projection);

  let settling = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The scroll handler's events carry no wheel event, so the gesture and
  // its direction are read off the handler and the wheel events.
  let wheelGesture = false;
  let wheelDirection = 0;
  const onWheel = (e: WheelEvent): void => {
    if (e.deltaY) wheelDirection = -Math.sign(e.deltaY);
  };
  const container = map.getCanvasContainer();
  container.addEventListener('wheel', onWheel, { capture: true, passive: true });

  const onZoomStart = (): void => {
    wheelGesture = map.scrollZoom.isActive();
  };
  const onZoomEnd = (): void => {
    if (settling) return;
    const m = map.getZoom();
    if (isWholeMapmlLevel(projection, m)) return;
    const target = snapMapLibreZoom(projection, m, wheelGesture ? wheelDirection : 0);
    // MapLibre raises the zoom until the world fills the viewport; a
    // level below that can't be reached, so the view stays where it is.
    if (target < map.getMinZoom(true) - EPSILON || target > map.getMaxZoom() + EPSILON) return;
    settling = true;
    // After this zoomend's moveend: easing from inside the gesture's own
    // event dispatch would interleave the two moves' events.
    timer = setTimeout(() => {
      timer = undefined;
      settling = false;
      // A new gesture or animation has taken over; its end settles it.
      if (map.isMoving()) return;
      map.easeTo({ zoom: target, duration: SETTLE_DURATION });
    }, 0);
  };
  map.on('zoomstart', onZoomStart);
  map.on('zoomend', onZoomEnd);

  return {
    isSettling: () => settling,
    setProjection: (next) => {
      if (next === projection) return;
      restoreCamera();
      projection = next;
      restoreCamera = cameraSnap(next);
    },
    destroy: () => {
      map.off('zoomstart', onZoomStart);
      map.off('zoomend', onZoomEnd);
      container.removeEventListener('wheel', onWheel, { capture: true });
      if (timer !== undefined) clearTimeout(timer);
      settling = false;
      restoreCamera();
      restoreSteps();
    }
  };
}

/**
 * `zoomIn` / `zoomOut` one MapML level from the level the map is on, or
 * is zooming to — Leaflet's `zoomIn` steps from its target zoom, so a
 * second click during the animation goes one level further. MapLibre's
 * step from the in-between zoom the animation has reached, which a
 * snap rounds back to the first click's level. Returns a function that
 * removes the wrappers.
 */
function snapZoomSteps(map: maplibregl.Map, projectionOf: () => string): () => void {
  let target: number | null = null;
  let stepping = false;
  // Any other movement (a drag, the wheel, a fly-to) supersedes the target.
  const onMoveStart = (): void => {
    if (!stepping) target = null;
  };
  const step = (direction: number, options?: maplibregl.AnimationOptions, eventData?: unknown) => {
    const projection = projectionOf();
    const from =
      target !== null && map.isMoving() ? target : Math.round(toMapmlZoom(projection, map.getZoom()));
    target = from + direction;
    stepping = true;
    try {
      return map.zoomTo(toMapLibreZoom(projection, target), options, eventData);
    } finally {
      stepping = false;
    }
  };
  map.on('movestart', onMoveStart);
  Object.assign(map, {
    zoomIn: ((options, eventData) => step(1, options, eventData)) as maplibregl.Map['zoomIn'],
    zoomOut: ((options, eventData) => step(-1, options, eventData)) as maplibregl.Map['zoomOut']
  });
  return () => {
    map.off('movestart', onMoveStart);
    delete (map as unknown as Record<string, unknown>).zoomIn;
    delete (map as unknown as Record<string, unknown>).zoomOut;
  };
}

/**
 * Wrap `map`'s camera methods so they land on whole MapML levels — the
 * snapping MapLibre's `zoomSnap` does for a uniform grid, done through
 * the projection's resolution table. MapLibre's internals (gesture
 * handlers, `fitBounds`, `zoomTo`) call these through `this`, so the
 * instance properties catch them too. Returns a function that removes
 * the wrappers.
 */
function snapCameraMethods(map: maplibregl.Map, projection: string): () => void {
  const snapZoom = <T extends CameraOptionsWithZoom | undefined>(options: T, direction = 0): T =>
    options?.zoom === undefined
      ? options
      : { ...options, zoom: snapMapLibreZoom(projection, options.zoom, direction) };

  const proto = Object.getPrototypeOf(map) as maplibregl.Map;
  const wrapped = {
    jumpTo: ((options, eventData) =>
      proto.jumpTo.call(map, snapZoom(options), eventData)) as maplibregl.Map['jumpTo'],
    easeTo: ((options, eventData) =>
      proto.easeTo.call(map, snapZoom(options), eventData)) as maplibregl.Map['easeTo'],
    flyTo: ((options, eventData) =>
      proto.flyTo.call(map, snapZoom(options), eventData)) as maplibregl.Map['flyTo'],
    cameraForBounds: ((bounds, options) =>
      snapZoom(proto.cameraForBounds.call(map, bounds, options), -1)) as maplibregl.Map['cameraForBounds']
  };
  Object.assign(map, wrapped);
  return () => {
    for (const key of Object.keys(wrapped)) delete (map as unknown as Record<string, unknown>)[key];
  };
}
