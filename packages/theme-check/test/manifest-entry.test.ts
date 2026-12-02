import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as entry from '../src/liquid/manifest.js';
import * as pkg from '../src/index.js';

/**
 * `@usequeek/theme-check/manifest` is the theme reader alone: the storefront's server reads every stored theme with it,
 * so it must not drag the checker (the TypeScript compiler, the Liquid parser, postcss) into that process.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

/** Every module the file imports at run time, transitively: bare package names and relative files. Type-only imports are erased and do not count. */
function runtimeImports(file: string, seen = new Set<string>(), packages = new Set<string>()): Set<string> {
  if (seen.has(file)) return packages;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^']+)'/gm)) {
    const specifier = match[1] ?? '';
    if (specifier.startsWith('node:')) continue;
    if (!specifier.startsWith('.')) {
      packages.add(specifier);
      continue;
    }
    const path = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
    if (existsSync(path)) runtimeImports(path, seen, packages);
    else packages.add(specifier);
  }
  return packages;
}

describe('@usequeek/theme-check/manifest', () => {
  it('exports the reader the package root exports, the same functions', () => {
    for (const name of ['readLiquidTheme', 'isLiquidTheme', 'liquidClientMeta', 'readSectionSchema', 'fieldsOf', 'variantOf', 'classifyRef', 'collectImageRefs', 'collectRefs', 'collectUnknownRefs', 'demoPages', 'foreignImageRefs', 'isOwnedImageRef', 'variantImagesOf'] as const) {
      expect(entry[name], name).toBe(pkg[name]);
    }
  });

  it('is declared as a package export', () => {
    const manifest = JSON.parse(readFileSync(resolve(SRC, '../package.json'), 'utf8')) as { exports: Record<string, { default: string }> };
    expect(manifest.exports['./manifest']?.default).toBe('./dist/liquid/manifest.js');
  });

  it('imports no package at run time (the JSON vocabulary is the one data file it reads)', () => {
    const packages = runtimeImports(resolve(SRC, 'liquid/manifest.ts'));
    expect([...packages].filter((name) => !name.endsWith('.json'))).toEqual([]);
  });
});
