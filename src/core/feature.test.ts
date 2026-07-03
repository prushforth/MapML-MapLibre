import { describe, expect, it } from 'vitest';

import {
  parseCoordinatesText,
  parseGeometryCS,
  shapesFromGeometry,
  shapesToGeoJson,
  shapesToPcrsBounds
} from './feature';

/**
 * Unit coverage for the `<map-feature>` parsing/CRS helpers.
 *
 * Vitest runs under the Node environment (no `DOMParser`), so
 * `shapesFromGeometry` is exercised via a hand-rolled minimal DOM
 * shape that satisfies the methods the parser touches (`children`,
 * `tagName`, `querySelectorAll('map-coordinates')`, `textContent`,
 * `getAttribute`). This keeps the pure-function suite in `node` mode
 * without pulling in `jsdom`; the full DOM path is exercised by the
 * Playwright e2e specs.
 */

interface MockCoordEl {
  tagName: string;
  textContent: string;
}

interface MockShapeEl {
  tagName: string;
  querySelectorAll(sel: string): MockCoordEl[];
}

interface MockGeometryEl {
  children: MockShapeEl[];
  getAttribute?(name: string): string | null;
}

function coord(text: string): MockCoordEl {
  return { tagName: 'MAP-COORDINATES', textContent: text };
}

function shape(tag: string, coords: string[]): MockShapeEl {
  const els = coords.map(coord);
  return {
    tagName: tag.toUpperCase(),
    querySelectorAll: (sel: string): MockCoordEl[] => (sel === 'map-coordinates' ? els : [])
  };
}

function geometry(shapes: MockShapeEl[]): Element {
  const mock: MockGeometryEl = { children: shapes };
  return mock as unknown as Element;
}

describe('parseCoordinatesText', () => {
  it('splits whitespace-separated pairs', () => {
    expect(parseCoordinatesText('-75 45 -74 46')).toEqual([-75, 45, -74, 46]);
  });

  it('handles inline markup, commas, and mixed whitespace', () => {
    expect(
      parseCoordinatesText(' -75,45\n -74\t46 <map-span>ignored</map-span> -73 47 ')
    ).toEqual([-75, 45, -74, 46, -73, 47]);
  });

  it('filters non-finite values', () => {
    expect(parseCoordinatesText('1 2 foo 3 4')).toEqual([1, 2, 3, 4]);
  });
});

describe('parseGeometryCS', () => {
  it('accepts gcrs and pcrs case-insensitively', () => {
    expect(parseGeometryCS('gcrs')).toBe('gcrs');
    expect(parseGeometryCS(' GCRS ')).toBe('gcrs');
    expect(parseGeometryCS('PCRS')).toBe('pcrs');
  });

  it('returns null for unsupported / unknown values', () => {
    expect(parseGeometryCS('tcrs')).toBeNull();
    expect(parseGeometryCS('tilematrix')).toBeNull();
    expect(parseGeometryCS(null)).toBeNull();
    expect(parseGeometryCS('')).toBeNull();
  });
});

describe('shapesFromGeometry', () => {
  it('parses a single map-point', () => {
    const g = geometry([shape('map-point', ['-75 45'])]);
    expect(shapesFromGeometry(g)).toEqual([
      { kind: 'Point', coordinates: [-75, 45] }
    ]);
  });

  it('parses a map-linestring', () => {
    const g = geometry([shape('map-linestring', ['-75 45 -74 46 -73 47'])]);
    expect(shapesFromGeometry(g)).toEqual([
      {
        kind: 'LineString',
        coordinates: [
          [-75, 45],
          [-74, 46],
          [-73, 47]
        ]
      }
    ]);
  });

  it('parses a map-polygon and closes the ring', () => {
    const g = geometry([shape('map-polygon', ['0 0 10 0 10 10 0 10'])]);
    const shapes = shapesFromGeometry(g);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.kind).toBe('Polygon');
    expect((shapes[0] as { coordinates: [number, number][][] }).coordinates).toEqual([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0]
      ]
    ]);
  });

  it('keeps an already-closed polygon ring unchanged', () => {
    const g = geometry([shape('map-polygon', ['0 0 10 0 10 10 0 10 0 0'])]);
    const shapes = shapesFromGeometry(g);
    expect((shapes[0] as { coordinates: [number, number][][] }).coordinates[0]).toHaveLength(5);
  });

  it('yields multiple shapes when siblings are present', () => {
    const g = geometry([
      shape('map-point', ['0 0']),
      shape('map-linestring', ['1 1 2 2'])
    ]);
    expect(shapesFromGeometry(g)).toEqual([
      { kind: 'Point', coordinates: [0, 0] },
      { kind: 'LineString', coordinates: [[1, 1], [2, 2]] }
    ]);
  });

  it('ignores unsupported geometry element names', () => {
    const g = geometry([shape('map-multipoint', ['0 0 1 1'])]);
    expect(shapesFromGeometry(g)).toEqual([]);
  });

  it('rejects a linestring with fewer than 2 pairs', () => {
    const g = geometry([shape('map-linestring', ['0 0'])]);
    expect(shapesFromGeometry(g)).toEqual([]);
  });
});

describe('shapesToGeoJson', () => {
  it('passes GCRS coordinates through unchanged', () => {
    const features = shapesToGeoJson(
      [{ kind: 'Point', coordinates: [-75, 45] }],
      'gcrs',
      'OSMTILE'
    );
    expect(features).toEqual([
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-75, 45] },
        properties: {}
      }
    ]);
  });

  it('reprojects PCRS to GCRS via osmtile', () => {
    // OSMTILE origin (0, 0) in meters is (0deg, 0deg).
    const features = shapesToGeoJson(
      [{ kind: 'Point', coordinates: [0, 0] }],
      'pcrs',
      'OSMTILE'
    );
    const coords = (features[0]!.geometry as GeoJSON.Point).coordinates;
    expect(coords[0]).toBeCloseTo(0, 6);
    expect(coords[1]).toBeCloseTo(0, 6);
  });

  it('carries author-supplied properties through', () => {
    const features = shapesToGeoJson(
      [{ kind: 'Point', coordinates: [0, 0] }],
      'gcrs',
      'OSMTILE',
      { caption: 'Origin', min: 0, max: 24 }
    );
    expect(features[0]!.properties).toEqual({ caption: 'Origin', min: 0, max: 24 });
  });
});

describe('shapesToPcrsBounds', () => {
  it('returns null for empty input', () => {
    expect(shapesToPcrsBounds([], 'gcrs', 'OSMTILE')).toBeNull();
  });

  it('computes the min/max bbox for a linestring in PCRS input', () => {
    const b = shapesToPcrsBounds(
      [
        {
          kind: 'LineString',
          coordinates: [
            [100, 200],
            [300, 400],
            [-50, 50]
          ]
        }
      ],
      'pcrs',
      'OSMTILE'
    );
    expect(b).toEqual({ min: [-50, 50], max: [300, 400] });
  });

  it('projects GCRS to PCRS before taking min/max', () => {
    // (0,0) lat/lon reprojects to (0,0) meters, so a symmetric box
    // around the origin stays symmetric.
    const b = shapesToPcrsBounds(
      [
        {
          kind: 'Polygon',
          coordinates: [
            [
              [-1, -1],
              [1, -1],
              [1, 1],
              [-1, 1],
              [-1, -1]
            ]
          ]
        }
      ],
      'gcrs',
      'OSMTILE'
    );
    expect(b).not.toBeNull();
    expect(b!.min[0]).toBeCloseTo(-b!.max[0], 6);
    expect(b!.min[1]).toBeCloseTo(-b!.max[1], 6);
  });
});
