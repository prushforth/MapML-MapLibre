import { describe, expect, it, vi } from 'vitest';
import {
  isMapMetaName,
  parseExtentMeta,
  parseMetaContent,
  parseZoomMeta
} from './mapMeta';

describe('isMapMetaName', () => {
  it('accepts the four MapML-defined names', () => {
    expect(isMapMetaName('projection')).toBe(true);
    expect(isMapMetaName('extent')).toBe(true);
    expect(isMapMetaName('cs')).toBe(true);
    expect(isMapMetaName('zoom')).toBe(true);
  });
  it('rejects unknown names', () => {
    expect(isMapMetaName('viewport')).toBe(false);
    expect(isMapMetaName('')).toBe(false);
  });
});

describe('parseMetaContent', () => {
  it('returns an empty object for null', () => {
    expect(parseMetaContent(null)).toEqual({});
  });

  it('splits comma-separated key=value pairs and trims whitespace', () => {
    expect(parseMetaContent(' a=1, b = 2 ,c=three ')).toEqual({
      a: '1',
      b: '2',
      c: 'three'
    });
  });

  it('preserves "=" within the value', () => {
    expect(parseMetaContent('foo=a=b=c')).toEqual({ foo: 'a=b=c' });
  });

  it('skips items without an "=" or with an empty key', () => {
    expect(parseMetaContent('foo,bar=baz,=ignored')).toEqual({ bar: 'baz' });
  });

  it('lets the last duplicate key win', () => {
    expect(parseMetaContent('a=1,a=2')).toEqual({ a: '2' });
  });
});

describe('parseExtentMeta', () => {
  it('parses a full GCRS extent into SW/NE corners', () => {
    expect(
      parseExtentMeta(
        'top-left-longitude=-100,top-left-latitude=50,' +
          'bottom-right-longitude=-50,bottom-right-latitude=20'
      )
    ).toEqual({
      southWest: [-100, 20],
      northEast: [-50, 50]
    });
  });

  it('captures an optional zoom', () => {
    const out = parseExtentMeta(
      'top-left-longitude=-100,top-left-latitude=50,' +
        'bottom-right-longitude=-50,bottom-right-latitude=20,zoom=4'
    );
    expect(out).toEqual({
      southWest: [-100, 20],
      northEast: [-50, 50],
      zoom: 4
    });
  });

  it('returns null when any required GCRS key is missing', () => {
    expect(
      parseExtentMeta('top-left-longitude=-100,top-left-latitude=50')
    ).toBeNull();
  });

  it('returns null and warns when only PCRS keys are supplied', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(
        parseExtentMeta(
          'top-left-easting=-7786477,top-left-northing=-927808,' +
            'bottom-right-easting=7148753,bottom-right-northing=7928344'
        )
      ).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(/PCRS-flavoured/);
    } finally {
      warn.mockRestore();
    }
  });

  it('returns null when any coordinate fails to parse as a number', () => {
    expect(
      parseExtentMeta(
        'top-left-longitude=-100,top-left-latitude=fifty,' +
          'bottom-right-longitude=-50,bottom-right-latitude=20'
      )
    ).toBeNull();
  });
});

describe('parseZoomMeta', () => {
  it('parses "min=N,max=M"', () => {
    expect(parseZoomMeta('min=3,max=8')).toEqual({ min: 3, max: 8 });
  });
  it('tolerates whitespace', () => {
    expect(parseZoomMeta(' min = 0 , max = 19 ')).toEqual({ min: 0, max: 19 });
  });
  it('returns null when either key is missing', () => {
    expect(parseZoomMeta('min=3')).toBeNull();
    expect(parseZoomMeta('max=8')).toBeNull();
  });
  it('returns null on non-numeric values', () => {
    expect(parseZoomMeta('min=foo,max=8')).toBeNull();
  });
});
