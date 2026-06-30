import { describe, expect, it } from 'vitest';

import { evaluateTileTemplate, type MapInputDef } from './template';

const OSMTILE = 'OSMTILE' as const;

const zoom: MapInputDef = { name: 'z', type: 'zoom', min: 0, max: 19 };
const col: MapInputDef = {
  name: 'x',
  type: 'location',
  axis: 'column',
  units: 'tilematrix'
};
const row: MapInputDef = {
  name: 'y',
  type: 'location',
  axis: 'row',
  units: 'tilematrix'
};

describe('evaluateTileTemplate', () => {
  it('rewrites z/x/y inputs to MapLibre-native tokens for an OSM-style tref', () => {
    const result = evaluateTileTemplate(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      [zoom, col, row],
      OSMTILE
    );
    expect(result).toEqual({
      kind: 'maplibre-tile',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
    });
  });

  it('rewrites author-chosen variable names to MapLibre tokens', () => {
    const result = evaluateTileTemplate(
      'https://example.com/tiles/{level}/{col}/{row}.png',
      [
        { name: 'level', type: 'zoom', min: 0, max: 19 },
        { name: 'col', type: 'location', axis: 'column', units: 'tilematrix' },
        { name: 'row', type: 'location', axis: 'row', units: 'tilematrix' }
      ],
      OSMTILE
    );
    expect(result).toEqual({
      kind: 'maplibre-tile',
      url: 'https://example.com/tiles/{z}/{x}/{y}.png'
    });
  });

  it('errors when a referenced {token} has no matching <map-input>', () => {
    const result = evaluateTileTemplate(
      'https://example.com/{z}/{x}/{y}.png',
      [zoom, col], // no row input
      OSMTILE
    );
    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.reason).toMatch(/\{y\}/);
      expect(result.reason).toMatch(/no <map-input/);
    }
  });

  it('errors for inputs with unsupported axis/units (e.g. gcrs)', () => {
    const result = evaluateTileTemplate(
      'https://example.com/{z}/{lon}/{lat}.png',
      [
        zoom,
        { name: 'lon', type: 'location', axis: 'longitude', units: 'gcrs' },
        { name: 'lat', type: 'location', axis: 'latitude', units: 'gcrs' }
      ],
      OSMTILE
    );
    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.reason).toMatch(/not yet supported/i);
    }
  });

  it('errors for non-OSMTILE extents and mentions rel="alternate"', () => {
    const result = evaluateTileTemplate(
      'https://example.com/{z}/{x}/{y}.png',
      [zoom, col, row],
      'GLOBE'
    );
    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.reason).toMatch(/GLOBE/);
      expect(result.reason).toMatch(/alternate/);
    }
  });

  it('errors when the tref has no variable tokens at all', () => {
    const result = evaluateTileTemplate(
      'https://example.com/single.png',
      [zoom, col, row],
      OSMTILE
    );
    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.reason).toMatch(/no `\{name\}` variables/i);
    }
  });
});
