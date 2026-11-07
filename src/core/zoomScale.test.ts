import { describe, expect, it } from 'vitest';
import {
  quadGrid,
  toMapLibreZoom,
  toMapLibreZoomExpression,
  toMapmlZoom,
  wholeMapmlZoom
} from './zoomScale';
import { tiledCrs } from './projections';

/** MapLibre's resolution at zoom m: extentAtZoom0 / (512 · 2^m). */
const mapLibreResolution = (p: string, m: number) => quadGrid(p).extentAtZoom0 / (512 * 2 ** m);

describe('quadGrid', () => {
  it('OSMTILE, APSTILE: one MapML zoom-0 tile is MapLibre tile 0/0/0', () => {
    for (const p of ['OSMTILE', 'APSTILE']) {
      const g = quadGrid(p);
      expect(g.native).toBe(true);
      expect(g.k).toBe(0);
      expect(g.zoomOffset).toBe(-1);
      expect(g.extentAtZoom0).toBeCloseTo(256 * tiledCrs(p).resolutions[0]!, 3);
    }
  });

  it('WGS84: zoom 0 is two tiles wide, so the quad grid starts a level above', () => {
    const g = quadGrid('WGS84');
    expect(g).toMatchObject({ native: true, k: 1, zoomOffset: 0, extentAtZoom0: 360 });
    expect(g.origin).toEqual([-180, 90]);
  });

  it('CBMTILE: not a power-of-two pyramid; the square covers the CRS bounds', () => {
    const g = quadGrid('CBMTILE');
    const crs = tiledCrs('CBMTILE');
    expect(g.native).toBe(false);
    expect(g.origin).toEqual([-34655800, 39310000]);
    expect(g.extentAtZoom0).toBeGreaterThanOrEqual(crs.bounds.max[1] - crs.bounds.min[1]);
  });

  it('GLOBE is OSMTILE', () => {
    expect(quadGrid('GLOBE')).toBe(quadGrid('OSMTILE'));
  });
});

describe('toMapLibreZoom / toMapmlZoom', () => {
  it('shows each MapML level at its own resolution, in every CRS', () => {
    for (const p of ['OSMTILE', 'WGS84', 'CBMTILE', 'APSTILE']) {
      const res = tiledCrs(p).resolutions;
      for (const z of [0, 3, 7]) {
        expect(mapLibreResolution(p, toMapLibreZoom(p, z)) / res[z]!).toBeCloseTo(1, 6);
      }
    }
  });

  it('OSMTILE stays an exact integer offset', () => {
    expect(toMapLibreZoom('OSMTILE', 3)).toBe(2);
    expect(toMapmlZoom('OSMTILE', 2)).toBe(3);
  });

  it('round-trips fractional zooms, CBMTILE included', () => {
    for (const p of ['OSMTILE', 'WGS84', 'CBMTILE', 'APSTILE']) {
      for (const z of [0, 2.5, 5.25, 11]) {
        expect(toMapmlZoom(p, toMapLibreZoom(p, z))).toBeCloseTo(z, 9);
      }
    }
  });

  it('CBMTILE levels land on fractional MapLibre zooms', () => {
    expect(toMapLibreZoom('CBMTILE', 0)).toBeCloseTo(2, 9);
    expect(toMapLibreZoom('CBMTILE', 5)).toBeCloseTo(5.858, 3);
  });

  it('extrapolates past the ends of the CBMTILE table', () => {
    const m0 = toMapLibreZoom('CBMTILE', 0);
    expect(toMapmlZoom('CBMTILE', m0 - 1)).toBeCloseTo(-1, 9);
  });
});

describe('toMapLibreZoomExpression', () => {
  it('is an offset for power-of-two pyramids', () => {
    expect(toMapLibreZoomExpression('OSMTILE', ['get', 'min'])).toEqual(['+', ['get', 'min'], -1]);
  });

  it('interpolates the CBMTILE table, exact at whole levels', () => {
    const e = toMapLibreZoomExpression('CBMTILE', ['get', 'min']) as unknown[];
    expect(e.slice(0, 3)).toEqual(['interpolate', ['linear'], ['get', 'min']]);
    expect(e[3]).toBe(0);
    expect(e[4]).toBeCloseTo(toMapLibreZoom('CBMTILE', 0), 12);
    expect(e).toHaveLength(3 + 2 * 26);
  });
});

describe('wholeMapmlZoom', () => {
  it('floors, tolerating float error just under a level', () => {
    expect(wholeMapmlZoom(1.23)).toBe(1);
    expect(wholeMapmlZoom(2.9999999998)).toBe(3);
  });
});
