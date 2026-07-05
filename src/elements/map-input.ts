import type { MapInputDef } from '../core/template';

/**
 * `<map-input>` — declarative variable referenced by a sibling `<map-link>`'s `tref`.
 *
 * This element carries metadata only; it has no rendering of its own. The URL
 * template engine reads the `name`, `type`, `axis`, `units`, `min`, `max` and
 * `value` attributes via {@link toDefinition}.
 *
 * v1 of the MapLibre renderer evaluates only the subset needed for OSMTILE
 * raster tile templates (`type="zoom"`, `type="location" axis="column|row"
 * units="tilematrix"`). Unsupported inputs are still parsed; the template
 * engine reports them as errors when referenced.
 */
export class MapInput extends HTMLElement {
  static readonly observedAttributes = [
    'name',
    'type',
    'axis',
    'units',
    'position',
    'min',
    'max',
    'value'
  ] as const;

  get name(): string {
    return this.getAttribute('name') ?? '';
  }

  get type(): string {
    return this.getAttribute('type') ?? '';
  }

  toDefinition(): MapInputDef {
    const def: MapInputDef = {
      name: this.name,
      type: (this.getAttribute('type') ?? '') as MapInputDef['type']
    };
    const axis = this.getAttribute('axis');
    if (axis !== null) def.axis = axis as NonNullable<MapInputDef['axis']>;
    const units = this.getAttribute('units');
    if (units !== null) def.units = units as NonNullable<MapInputDef['units']>;
    const position = this.getAttribute('position');
    if (position !== null) def.position = position;
    const min = numAttr(this, 'min');
    if (min !== undefined) def.min = min;
    const max = numAttr(this, 'max');
    if (max !== undefined) def.max = max;
    const value = this.getAttribute('value');
    if (value !== null) def.value = value;
    return def;
  }
}

function numAttr(el: HTMLElement, name: string): number | undefined {
  const raw = el.getAttribute(name);
  if (raw === null) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}
