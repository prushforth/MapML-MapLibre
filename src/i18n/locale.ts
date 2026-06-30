/**
 * MapML locale strings.
 *
 * The JSON files under `_locales/{lang}/messages.json` are vendored from the
 * `mapml-extension` project (https://github.com/Maps4HTML/mapml-extension)
 * so MapML-MapLibre presents the same UI text as MapML.js and the
 * Firefox MapML extension across all five shipped languages.
 *
 * Format: WebExtension messages.json — each entry is
 *   `{ "key": { "message": "...", "description": "..." } }`.
 * We flatten to `{ key: "..." }` at module load.
 *
 * Shortcut hints (e.g. `(Alt+Left Arrow)`) are *not* localized in
 * MapML.js — they stay in English so users see the same key in the
 * label and the keyboard. We follow the same policy.
 */

import enRaw from './_locales/en/messages.json';
import frRaw from './_locales/fr/messages.json';
import jaRaw from './_locales/ja/messages.json';
import svRaw from './_locales/sv/messages.json';
import ukRaw from './_locales/uk/messages.json';

type RawLocale = Record<string, { message: string; description?: string }>;

/** Subset of locale keys consumed by MapML-MapLibre. Extend as porting progresses. */
export interface Locale {
  // Context-menu items
  cmBack: string;
  cmForward: string;
  cmReload: string;
  cmToggleControls: string;
  cmToggleDebug: string;
  cmCopyCoords: string;
  cmCopyMapML: string;
  cmCopyExtent: string;
  cmCopyLocation: string;
  cmPasteLayer: string;
  cmViewSource: string;
  // Button labels reused in the menu
  btnFullScreen: string;
  btnExitFullScreen: string;
  // Layer/extent submenus
  lmZoomToLayer: string;
  lmCopyLayer: string;
  lmZoomToExtent: string;
  lmCopyExtent: string;
}

const LOCALE_KEYS: ReadonlyArray<keyof Locale> = [
  'cmBack',
  'cmForward',
  'cmReload',
  'cmToggleControls',
  'cmToggleDebug',
  'cmCopyCoords',
  'cmCopyMapML',
  'cmCopyExtent',
  'cmCopyLocation',
  'cmPasteLayer',
  'cmViewSource',
  'btnFullScreen',
  'btnExitFullScreen',
  'lmZoomToLayer',
  'lmCopyLayer',
  'lmZoomToExtent',
  'lmCopyExtent'
];

function flatten(raw: RawLocale, fallback?: Locale): Locale {
  const out = {} as Locale;
  for (const k of LOCALE_KEYS) {
    out[k] = raw[k]?.message ?? fallback?.[k] ?? k;
  }
  return out;
}

const en: Locale = flatten(enRaw as RawLocale);
const fr: Locale = flatten(frRaw as RawLocale, en);
const ja: Locale = flatten(jaRaw as RawLocale, en);
const sv: Locale = flatten(svRaw as RawLocale, en);
const uk: Locale = flatten(ukRaw as RawLocale, en);

const LOCALES: Record<string, Locale> = { en, fr, ja, sv, uk };

/** Default locale, used as a fallback when nothing better matches. */
export const defaultLocale: Locale = en;

/**
 * Pick a locale by BCP-47 tag, matching only the primary subtag
 * (e.g. `fr-CA` → `fr`). Falls back to English when nothing matches.
 *
 * Pass `navigator.language` (or any string) to get the matching locale.
 */
export function pickLocale(lang: string | undefined | null): Locale {
  if (!lang) return defaultLocale;
  const primary = lang.toLowerCase().split('-')[0]!;
  return LOCALES[primary] ?? defaultLocale;
}
