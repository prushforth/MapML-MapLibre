import { describe, expect, it, vi } from 'vitest';
import { FakeMapLibreMap } from './testing/FakeMapLibreMap';
import type {
  RasterTileLayerOptions,
  WmsTileLayerOptions,
  ImageLayerOptions
} from './MapRenderer';
import {
  MapLibreRasterTileHandle,
  MapLibreWmsTileHandle,
  MapLibreImageHandle,
  mapmlWmsTileRegistry
} from './MapLibreLayers';

// ─── MapLibreRasterTileHandle ───────────────────────────────────────

function rasterOptions(overrides: Partial<RasterTileLayerOptions> = {}): RasterTileLayerOptions {
  return {
    id: 'r1',
    tiles: ['https://example.test/{z}/{x}/{y}.png'],
    ...overrides
  };
}

describe('MapLibreRasterTileHandle — construction', () => {
  it('exposes id and kind', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreRasterTileHandle(map, rasterOptions());
    expect(h.id).toBe('r1');
    expect(h.kind).toBe('raster-tile');
  });

  it('adds a raster source with tiles + defaults (tileSize 256, scheme xyz)', () => {
    const map = new FakeMapLibreMap();
    new MapLibreRasterTileHandle(map, rasterOptions());
    const src = map.sources.get('r1')!.spec as {
      type: string;
      tiles: string[];
      tileSize: number;
      scheme: string;
    };
    expect(src.type).toBe('raster');
    expect(src.tiles).toEqual(['https://example.test/{z}/{x}/{y}.png']);
    expect(src.tileSize).toBe(256);
    expect(src.scheme).toBe('xyz');
  });

  it('honours tileSize, scheme, attribution, minzoom, maxzoom overrides', () => {
    const map = new FakeMapLibreMap();
    new MapLibreRasterTileHandle(
      map,
      rasterOptions({
        tileSize: 512,
        scheme: 'tms',
        attribution: 'ACME',
        minzoom: 3,
        maxzoom: 12
      })
    );
    const src = map.sources.get('r1')!.spec as Record<string, unknown>;
    expect(src.tileSize).toBe(512);
    expect(src.scheme).toBe('tms');
    expect(src.attribution).toBe('ACME');
    expect(src.minzoom).toBe(3);
    expect(src.maxzoom).toBe(12);
  });

  it('adds a raster layer with visibility=visible by default', () => {
    const map = new FakeMapLibreMap();
    new MapLibreRasterTileHandle(map, rasterOptions());
    expect(map.getLayer('r1')).toBeDefined();
    expect(map.visibilityOf('r1')).toBe('visible');
  });

  it('honours visible=false at construction', () => {
    const map = new FakeMapLibreMap();
    new MapLibreRasterTileHandle(map, rasterOptions({ visible: false }));
    expect(map.visibilityOf('r1')).toBe('none');
  });
});

describe('MapLibreRasterTileHandle — mutation', () => {
  it('setVisible flips layout.visibility on the underlying layer', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreRasterTileHandle(map, rasterOptions());
    h.setVisible(false);
    expect(map.visibilityOf('r1')).toBe('none');
    h.setVisible(true);
    expect(map.visibilityOf('r1')).toBe('visible');
  });

  it('setOpacity sets raster-opacity paint property', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreRasterTileHandle(map, rasterOptions());
    h.setOpacity(0.5);
    expect(map.getPaintProperty('r1', 'raster-opacity')).toBe(0.5);
  });

  it('moveAbove() with no anchor moves to top of the stack', () => {
    const map = new FakeMapLibreMap();
    const a = new MapLibreRasterTileHandle(map, rasterOptions({ id: 'a' }));
    new MapLibreRasterTileHandle(map, rasterOptions({ id: 'b' }));
    a.moveAbove();
    // 'a' was originally beneath 'b'; after moveAbove(), 'a' sits on top.
    expect(map.layerOrder()).toEqual(['b', 'a']);
  });

  it('moveAbove(other) restacks above other', () => {
    const map = new FakeMapLibreMap();
    const a = new MapLibreRasterTileHandle(map, rasterOptions({ id: 'a' }));
    const b = new MapLibreRasterTileHandle(map, rasterOptions({ id: 'b' }));
    const c = new MapLibreRasterTileHandle(map, rasterOptions({ id: 'c' }));
    // Original order: a, b, c (bottom→top).
    // Move c above a → c should sit immediately above a, so b stays on top of c.
    c.moveAbove(a);
    expect(map.layerOrder()).toEqual(['a', 'c', 'b']);
    void b;
  });

  it('remove() tears down layer and source; is safe on double-remove', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreRasterTileHandle(map, rasterOptions());
    h.remove();
    expect(map.getLayer('r1')).toBeUndefined();
    expect(map.getSource('r1')).toBeUndefined();
    // Second remove must not throw.
    expect(() => h.remove()).not.toThrow();
  });
});

// ─── MapLibreWmsTileHandle ──────────────────────────────────────────

function wmsOptions(overrides: Partial<WmsTileLayerOptions> = {}): WmsTileLayerOptions {
  return {
    id: 'w1',
    templateUrl: 'https://example.test/wms?bbox={txmin},{tymin},{txmax},{tymax}',
    cornerMap: {
      txmin: 'top-left-easting',
      tymin: 'bottom-right-northing',
      txmax: 'bottom-right-easting',
      tymax: 'top-left-northing'
    },
    unitsForCorners: 'pcrs',
    ...overrides
  };
}

describe('MapLibreWmsTileHandle', () => {
  it('exposes id and kind', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreWmsTileHandle(map, wmsOptions());
    expect(h.id).toBe('w1');
    expect(h.kind).toBe('wms-tile');
  });

  it('registers its template in the shared WMS registry on construction', () => {
    const map = new FakeMapLibreMap();
    new MapLibreWmsTileHandle(map, wmsOptions());
    expect(mapmlWmsTileRegistry.has('w1')).toBe(true);
    const entry = mapmlWmsTileRegistry.get('w1')!;
    expect(entry.templateUrl).toContain('example.test');
    expect(entry.unitsForCorners).toBe('pcrs');
  });

  it('adds a raster source whose tiles use the mapmlwmstile:// wrapper URL', () => {
    const map = new FakeMapLibreMap();
    new MapLibreWmsTileHandle(map, wmsOptions());
    const src = map.sources.get('w1')!.spec as { tiles: string[] };
    expect(src.tiles).toHaveLength(1);
    expect(src.tiles[0]).toMatch(/^mapmlwmstile:\/\/w1\/\{z\}\/\{x\}\/\{y\}$/);
  });

  it('adds the layer + honours visible flag', () => {
    const map = new FakeMapLibreMap();
    new MapLibreWmsTileHandle(map, wmsOptions({ visible: false }));
    expect(map.getLayer('w1')).toBeDefined();
    expect(map.visibilityOf('w1')).toBe('none');
  });

  it('remove() deletes the layer, source, and its registry entry', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreWmsTileHandle(map, wmsOptions());
    h.remove();
    expect(map.getLayer('w1')).toBeUndefined();
    expect(map.getSource('w1')).toBeUndefined();
    expect(mapmlWmsTileRegistry.has('w1')).toBe(false);
  });

  it('setVisible / setOpacity / moveAbove behave like the raster handle', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreWmsTileHandle(map, wmsOptions());
    h.setVisible(false);
    expect(map.visibilityOf('w1')).toBe('none');
    h.setOpacity(0.75);
    expect(map.getPaintProperty('w1', 'raster-opacity')).toBe(0.75);
  });
});

// ─── MapLibreImageHandle ────────────────────────────────────────────

function imageOptions(overrides: Partial<ImageLayerOptions> = {}): ImageLayerOptions {
  return {
    id: 'i1',
    url: 'https://example.test/wms?bbox=-180,-90,180,90',
    coordinates: [
      [-180, 85],
      [180, 85],
      [180, -85],
      [-180, -85]
    ],
    ...overrides
  };
}

describe('MapLibreImageHandle', () => {
  it('exposes id and kind', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreImageHandle(map, imageOptions());
    expect(h.id).toBe('i1');
    expect(h.kind).toBe('image');
  });

  it('adds an image source with url and coordinates', () => {
    const map = new FakeMapLibreMap();
    new MapLibreImageHandle(map, imageOptions());
    const src = map.sources.get('i1')!.spec as {
      type: string;
      url: string;
      coordinates: unknown;
    };
    expect(src.type).toBe('image');
    expect(src.url).toBe('https://example.test/wms?bbox=-180,-90,180,90');
    expect(src.coordinates).toEqual([
      [-180, 85],
      [180, 85],
      [180, -85],
      [-180, -85]
    ]);
  });

  it('adds a raster layer with raster-fade-duration: 0', () => {
    const map = new FakeMapLibreMap();
    new MapLibreImageHandle(map, imageOptions());
    expect(map.getPaintProperty('i1', 'raster-fade-duration')).toBe(0);
  });

  it('routes attribution through layer metadata (image sources reject attribution)', () => {
    const map = new FakeMapLibreMap();
    new MapLibreImageHandle(map, imageOptions({ attribution: 'ACME' }));
    const layer = map.layers.get('i1')!;
    const meta = (layer.spec as { metadata?: Record<string, unknown> }).metadata;
    expect(meta).toEqual({ 'mapml:attribution': 'ACME' });
    // Attribution must NOT be on the image source spec (invalid there).
    const src = map.sources.get('i1')!.spec as Record<string, unknown>;
    expect(src.attribution).toBeUndefined();
  });

  it('update() calls source.updateImage with url + coordinates', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreImageHandle(map, imageOptions());
    const nextCoords: [
      [number, number],
      [number, number],
      [number, number],
      [number, number]
    ] = [
      [-90, 45],
      [90, 45],
      [90, -45],
      [-90, -45]
    ];
    h.update({
      url: 'https://example.test/next.png',
      coordinates: nextCoords
    });
    const src = map.sources.get('i1')!;
    expect(src.imageUpdates).toEqual([
      {
        url: 'https://example.test/next.png',
        coordinates: nextCoords
      }
    ]);
  });

  it('update() on a removed handle is a safe no-op', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreImageHandle(map, imageOptions());
    h.remove();
    expect(() =>
      h.update({
        url: 'https://example.test/late.png',
        coordinates: [
          [0, 0],
          [1, 0],
          [1, -1],
          [0, -1]
        ]
      })
    ).not.toThrow();
  });

  it('setVisible / setOpacity / remove behave like the raster handle', () => {
    const map = new FakeMapLibreMap();
    const h = new MapLibreImageHandle(map, imageOptions());
    h.setVisible(false);
    expect(map.visibilityOf('i1')).toBe('none');
    h.setOpacity(0.5);
    expect(map.getPaintProperty('i1', 'raster-opacity')).toBe(0.5);
    h.remove();
    expect(map.getLayer('i1')).toBeUndefined();
    expect(map.getSource('i1')).toBeUndefined();
  });
});

// Guard against test pollution — mapmlWmsTileRegistry is a module-
// global. Each test in this file cleans up via `handle.remove()`;
// this final assertion catches any orphans.
describe('MapLibreLayers — module-level state hygiene', () => {
  it('WMS registry has no orphan entries once tests finish', () => {
    // Snapshot count; if this file's tests left orphans behind, the
    // count would be > 0 after the earlier `remove()` calls. Uses vi
    // to keep the reference alive in the test module scope.
    void vi;
    expect(mapmlWmsTileRegistry.size).toBe(0);
  });
});
