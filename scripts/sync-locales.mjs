// Regenerates the vendored locale files under `src/i18n/_locales/` from the
// `mapml-extension` devDependency, which is the single upstream source of
// truth for all MapML UI strings (see src/i18n/locale.ts).
//
// Run via `npm run sync:locales`. The generated files are committed so
// `tsc` / vitest / offline builds keep working without a network fetch.
//
// Fail-safe: if the installed upstream is missing any key this project
// consumes (`LOCALE_KEYS` in locale.ts), the script aborts WITHOUT writing,
// so a stale upstream can never silently drop strings from the vendored copy.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const LANGS = ['en', 'fr', 'ja', 'sv', 'uk'];
const upstreamDir = resolve(repoRoot, 'node_modules/mapml-extension/src/_locales');
const vendoredDir = resolve(repoRoot, 'src/i18n/_locales');

function fail(msg) {
  console.error(`sync:locales — ${msg}`);
  process.exit(1);
}

if (!existsSync(upstreamDir)) {
  fail(
    `mapml-extension not found at ${upstreamDir}.\n` +
      `Install it first (it is a devDependency): npm install`
  );
}

// Extract the LOCALE_KEYS array from locale.ts so the coverage check stays
// in lockstep with what the code actually reads.
const localeTs = readFileSync(resolve(repoRoot, 'src/i18n/locale.ts'), 'utf8');
const keysBlock = localeTs.match(/LOCALE_KEYS[^[]*\[([\s\S]*?)\]/);
if (!keysBlock) fail('could not locate LOCALE_KEYS in src/i18n/locale.ts');
const requiredKeys = [...keysBlock[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

// Guard: upstream `en` must cover every required key before we touch disk.
const upstreamEn = JSON.parse(
  readFileSync(resolve(upstreamDir, 'en/messages.json'), 'utf8')
);
const missing = requiredKeys.filter((k) => !(k in upstreamEn));
if (missing.length > 0) {
  fail(
    `upstream en/messages.json is missing ${missing.length} key(s) this project uses:\n` +
      `  ${missing.join(', ')}\n` +
      `Add them to mapml-extension upstream, then re-run. Nothing was written.`
  );
}

for (const lang of LANGS) {
  const src = resolve(upstreamDir, lang, 'messages.json');
  if (!existsSync(src)) {
    console.warn(`sync:locales — upstream has no '${lang}' bundle, skipping.`);
    continue;
  }
  // Round-trip through JSON.parse to validate and normalize formatting.
  const raw = JSON.parse(readFileSync(src, 'utf8'));
  const destDir = resolve(vendoredDir, lang);
  if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true });
  writeFileSync(
    resolve(destDir, 'messages.json'),
    JSON.stringify(raw, null, 2) + '\n'
  );
  console.log(`sync:locales — ${lang}: ${Object.keys(raw).length} keys`);
}

console.log('sync:locales — done.');
