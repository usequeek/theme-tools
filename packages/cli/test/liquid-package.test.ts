import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageLiquidTheme, themeInfoVersion, writeLiquidZip } from '../src/lib/liquid-package.js';
import { edit, LIQUID_FIXTURE, miniTheme, scratch } from './liquid-package-helpers.js';

/**
 * The one Liquid packager. Queek's storefront packaged its nine stored themes with its own script until this one replaced
 * it; `liquid-package.golden.json` is the `path → sha256` map that script (storefront fa2a547a, `scripts/liquid-theme-package.ts`)
 * wrote for the mini theme in `fixtures/liquid-package` (its `build.styles` is the CSS import list of the storefront's
 * `liquid.ts`), so this packager has to keep producing the bytes that script produced.
 */

const GOLDEN = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'liquid-package.golden.json'), 'utf8')) as Record<string, string>;
const pack = (themeDir: string, extra: Record<string, unknown> = {}) => packageLiquidTheme({ themeDir, outDir: join(scratch(), 'out'), ...extra });
const changed = (before: Record<string, string>, after: Record<string, string>): string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).sort();

describe('packageLiquidTheme', () => {
  it('writes the same files, byte for byte, as the storefront packager it replaces', async () => {
    const packaged = await pack(LIQUID_FIXTURE);
    expect(packaged.map).toEqual(GOLDEN);
    expect(packaged.files).toBe(Object.keys(GOLDEN).length);
    for (const path of Object.keys(packaged.map)) expect(existsSync(join(packaged.dir, path)), path).toBe(true);
  });

  it('names every font and asset the sheet uses by its sha256, and keeps the sheet in build.styles order', async () => {
    const packaged = await pack(LIQUID_FIXTURE);
    const css = readFileSync(join(packaged.dir, 'assets', 'theme.css'), 'utf8');
    const font = packaged.map['fonts/mini-latin.woff2'];
    const mark = packaged.map['assets/mark.svg'];
    expect(css).toContain(`url(${font}.woff2)`);
    expect(css).toContain(`url("${font}.woff2")`);
    expect(css).toContain(`url(${mark}.svg)`);
    expect(css).not.toMatch(/url\([^)]*(?:fonts\/|\.\.\/|\.\/)/);
    expect(css.indexOf('@font-face')).toBeLessThan(css.indexOf('.theme-mini'));
    expect(css.indexOf('.theme-mini')).toBeLessThan(css.indexOf('.mini-home'));
    expect(css.indexOf('.mini-home')).toBeLessThan(css.indexOf('.mini-card'));
    expect(css).not.toContain('generated sheet of the source repo');
    expect(css.endsWith('\n')).toBe(true);
    // A stylesheet that is not in build.styles stays a file of its own, for `asset_url`.
    expect(Object.keys(packaged.map)).toContain('assets/overlays.css');
    expect(Object.keys(packaged.map)).not.toContain('assets/liquid.css');
  });

  it('bundles theme.js to one module with its imports inlined', async () => {
    const packaged = await pack(LIQUID_FIXTURE);
    const js = readFileSync(join(packaged.dir, 'assets', 'theme.js'), 'utf8');
    expect(js).toContain('hello ');
    expect(js).not.toMatch(/\bimport\s*[\s{*"'(]|\bimport\(/);
    expect(Object.keys(packaged.map).filter((path) => path.startsWith('assets/js/'))).toEqual([]);
  });

  it('fails a theme.js that imports outside assets/, or a package', async () => {
    const outside = miniTheme({ 'secret.js': 'export const secret = 1;', 'assets/theme.js': "import { secret } from '../secret.js';\nconsole.log(secret);\n" });
    await expect(pack(outside)).rejects.toThrow('leaves assets/');
    const bare = miniTheme({ 'assets/theme.js': "import React from 'react';\nconsole.log(React);\n" });
    await expect(pack(bare)).rejects.toThrow('theme.js imports "react", which is not a file of the theme');
  });

  it('has no build in the twin, and sets slug and version from the theme', async () => {
    const packaged = await pack(LIQUID_FIXTURE);
    const twin = JSON.parse(readFileSync(join(packaged.dir, 'theme.config.json'), 'utf8')) as Record<string, unknown>;
    expect(twin).not.toHaveProperty('build');
    expect(twin).toMatchObject({ name: 'Mini', slug: 'mini', version: '1.0.1' });
    expect(packaged).toMatchObject({ slug: 'mini', version: '1.0.1' });
    expect(themeInfoVersion(LIQUID_FIXTURE)).toBe('1.0.1');
  });

  it('fails when the twin version is not theme_info.theme_version', async () => {
    const twin = JSON.parse(readFileSync(join(LIQUID_FIXTURE, 'theme.config.json'), 'utf8')) as Record<string, unknown>;
    const stale = miniTheme({ 'theme.config.json': JSON.stringify({ ...twin, version: '9.9.9' }) });
    await expect(pack(stale)).rejects.toThrow('version "9.9.9" is not theme_info.theme_version "1.0.1"');
  });

  it('fails a style that names a file the package does not ship, one that is missing and an @import', async () => {
    await expect(pack(miniTheme({ 'styles/home.css': '.a { background: url(../assets/nope.svg); }\n' }))).rejects.toThrow('names assets/nope.svg, which the package does not ship');
    await expect(pack(miniTheme({ 'styles/home.css': null }))).rejects.toThrow('style styles/home.css does not exist');
    await expect(pack(miniTheme({ 'styles/home.css': '@import "x.css";\n.a {}\n' }))).rejects.toThrow('@import cannot be concatenated');
  });

  it('takes the default styles (fonts/fonts.css, assets/theme.css) that exist when build.styles is absent', async () => {
    const twin = { name: 'Mini', slug: 'mini', version: '1.0.1' };
    const theme = miniTheme({ 'theme.config.json': JSON.stringify(twin), 'assets/theme.css': '.sheet { color: red; }' });
    const css = readFileSync(join((await pack(theme)).dir, 'assets', 'theme.css'), 'utf8');
    expect(css).toBe(`@font-face { font-family: "Mini Sans"; src: url(${GOLDEN['fonts/mini-latin.woff2']}.woff2) format("woff2"); font-display: swap; }\n.sheet { color: red; }\n`);
    await expect(pack(miniTheme({ 'theme.config.json': JSON.stringify(twin), 'assets/theme.css': null, 'fonts/fonts.css': null }))).rejects.toThrow('no stylesheet');
  });

  it('takes the twin and the slug from the caller when it passes them (the storefront wrapper)', async () => {
    const packaged = await pack(LIQUID_FIXTURE, { config: { name: 'Other', slug: 'x', author: 'Queek' }, slug: 'other', styles: ['theme.css'] });
    expect(JSON.parse(readFileSync(join(packaged.dir, 'theme.config.json'), 'utf8'))).toEqual({ name: 'Other', slug: 'other', author: 'Queek', version: '1.0.1' });
    expect(readFileSync(join(packaged.dir, 'assets', 'theme.css'), 'utf8')).not.toContain('@font-face');
  });
});

describe('packageLiquidTheme, the next run', () => {
  async function packagedAndChanged(overrides: Record<string, string | null>) {
    const theme = miniTheme();
    const outDir = join(scratch(), 'out');
    const first = await packageLiquidTheme({ themeDir: theme, outDir });
    edit(theme, overrides);
    const second = await packageLiquidTheme({ themeDir: theme, outDir, previous: first.state });
    const cold = await packageLiquidTheme({ themeDir: theme, outDir: join(scratch(), 'cold') });
    return { first, second, cold, outDir };
  }

  it('changes exactly one map entry for one changed section, and rebuilds neither bundle', async () => {
    const { first, second, cold, outDir } = await packagedAndChanged({ 'sections/header--minimal.liquid': '<header class="mini-header">changed</header>\n{% schema %}\n{ "name": "Minimal header", "settings": [] }\n{% endschema %}\n' });
    expect(changed(first.map, second.map)).toEqual(['sections/header--minimal.liquid']);
    expect(second.rebuilt).toEqual({ css: false, js: false });
    expect(second.map).toEqual(cold.map);
    expect(readFileSync(join(outDir, 'sections', 'header--minimal.liquid'), 'utf8')).toContain('changed');
  });

  it('rebuilds only the script when a file it bundled changed', async () => {
    const { first, second, cold } = await packagedAndChanged({ 'assets/js/greet.js': "export const greet = (name) => 'hi ' + name;\n" });
    expect(changed(first.map, second.map)).toEqual(['assets/theme.js']);
    expect(second.rebuilt).toEqual({ css: false, js: true });
    expect(second.map).toEqual(cold.map);
  });

  it('rebuilds only the sheet when a style changed', async () => {
    const { first, second, cold } = await packagedAndChanged({ 'styles/home.css': '.mini-home { padding: 2rem; }\n' });
    expect(changed(first.map, second.map)).toEqual(['assets/theme.css']);
    expect(second.rebuilt).toEqual({ css: true, js: false });
    expect(second.map).toEqual(cold.map);
  });

  it('rebuilds the sheet when a font it names changed (the url() changes with the sha)', async () => {
    const { first, second } = await packagedAndChanged({ 'fonts/mini-latin.woff2': 'another font\n' });
    expect(changed(first.map, second.map)).toEqual(['assets/theme.css', 'fonts/mini-latin.woff2']);
    expect(second.rebuilt.css).toBe(true);
  });

  it('removes a file the theme no longer has, and its empty folder', async () => {
    const { first, second, cold, outDir } = await packagedAndChanged({ 'demos/foods.json': null });
    expect(changed(first.map, second.map)).toEqual(['demos/foods.json']);
    expect(second.map).toEqual(cold.map);
    expect(existsSync(join(outDir, 'demos'))).toBe(false);
  });
});

describe('writeLiquidZip', () => {
  it('holds every file at the zip root, with no directory entry', async () => {
    const packaged = await pack(LIQUID_FIXTURE);
    const zip = join(scratch(), 'mini.zip');
    await writeLiquidZip(packaged.contents, zip);
    const bytes = readFileSync(zip);
    // A zip lists each entry's name in clear in its local header and central directory.
    for (const path of Object.keys(packaged.map)) expect(bytes.includes(Buffer.from(path)), path).toBe(true);
    expect(bytes.includes(Buffer.from('assets/js/'))).toBe(false);
    expect(readdirSync(packaged.dir).sort()).toEqual(['assets', 'config', 'demo.json', 'demos', 'fonts', 'layout', 'locales', 'screenshots.json', 'sections', 'snippets', 'templates', 'theme.config.json']);
    const again = join(scratch(), 'again.zip');
    await writeLiquidZip(packaged.contents, again);
    expect(readFileSync(again).equals(bytes)).toBe(true);
  });
});
