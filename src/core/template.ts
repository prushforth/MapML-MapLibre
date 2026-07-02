import type { MapmlProjection } from './projection';

/**
 * Declarative description of a `<map-input>` element.
 *
 * Mirrors (a subset of) the MapML `<map-input>` attribute set so that
 * the URL template engine can resolve `{name}` tokens in a `<map-link>`'s
 * `tref` without depending on the DOM element class.
 */
export interface MapInputDef {
  name: string;
  type: 'zoom' | 'location' | 'width' | 'height' | 'hidden' | 'bool';
  axis?: 'easting' | 'northing' | 'column' | 'row' | 'longitude' | 'latitude' | 'i' | 'j' | 'x' | 'y';
  units?: 'tilematrix' | 'pcrs' | 'gcrs' | 'tcrs' | 'map' | 'tile';
  min?: number;
  max?: number;
  value?: string;
}

export type TemplateEvaluationResult =
  | { kind: 'maplibre-tile'; url: string }
  | { kind: 'error'; reason: string };

const TOKEN_RE = /\{([A-Za-z_][\w-]*)\}/g;

/**
 * Return the ordered, unique set of `{name}` tokens referenced by a
 * URL template. Empty when the template has no tokens.
 *
 * Used by `<map-link>.extent` to filter the enclosing `<map-extent>`'s
 * `<map-input>` list down to just the ones this link's `tref` uses \u2014
 * so a link's bounds/zoom can be more specific than the enclosing
 * extent's, mirroring MapML.js's `<map-link>._templateVars.values`.
 */
export function trefTokens(tref: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of tref.matchAll(TOKEN_RE)) {
    const name = m[1]!;
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/**
 * Evaluate a `<map-link rel="tile">` tref against the `<map-input>` declarations
 * in its owning `<map-extent>`, producing a URL template that MapLibre can
 * interpolate natively (i.e. containing `{x}`, `{y}`, `{z}` after rewriting
 * the author-chosen variable names).
 *
 * v1 supports only the OSMTILE / Web Mercator tile pyramid with `units="tilematrix"`
 * column/row inputs and a `type="zoom"` input. All other axis/unit combinations
 * are reported as errors so the caller can warn and skip rather than render
 * an incorrect layer.
 */
export function evaluateTileTemplate(
  tref: string,
  inputs: readonly MapInputDef[],
  extentUnits: MapmlProjection
): TemplateEvaluationResult {
  if (extentUnits !== 'OSMTILE') {
    return {
      kind: 'error',
      reason: `<map-extent units="${extentUnits}"> is not yet supported by the MapLibre renderer; provide a rel="alternate" link in OSMTILE.`
    };
  }

  const inputByName = new Map<string, MapInputDef>();
  for (const i of inputs) inputByName.set(i.name, i);

  const tokens = [...tref.matchAll(TOKEN_RE)].map((m) => m[1]!);
  if (tokens.length === 0) {
    return { kind: 'error', reason: 'tref contains no `{name}` variables.' };
  }

  let url = tref;
  for (const token of tokens) {
    const input = inputByName.get(token);
    if (!input) {
      return {
        kind: 'error',
        reason: `tref references {${token}} but no <map-input name="${token}"> was found in the enclosing <map-extent>.`
      };
    }
    const replacement = maplibreTokenFor(input);
    if (replacement === null) {
      return {
        kind: 'error',
        reason: describeUnsupportedInput(input)
      };
    }
    // Replace this specific token (all occurrences of {token}).
    url = url.split(`{${token}}`).join(replacement);
  }

  return { kind: 'maplibre-tile', url };
}

function maplibreTokenFor(input: MapInputDef): string | null {
  if (input.type === 'zoom') return '{z}';
  if (input.type === 'location' && input.units === 'tilematrix') {
    if (input.axis === 'column') return '{x}';
    if (input.axis === 'row') return '{y}';
  }
  return null;
}

function describeUnsupportedInput(input: MapInputDef): string {
  const attrs = [
    `name="${input.name}"`,
    `type="${input.type}"`,
    input.axis ? `axis="${input.axis}"` : null,
    input.units ? `units="${input.units}"` : null
  ]
    .filter(Boolean)
    .join(' ');
  return `<map-input ${attrs}> is not yet supported. v1 of the MapLibre renderer only handles type="zoom" and type="location" with axis="column|row" units="tilematrix".`;
}
