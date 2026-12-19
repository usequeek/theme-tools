import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { packageLiquidTheme, themeInfoVersion, writeLiquidZip } from '../src/lib/liquid-package.js';
import { edit, LIQUID_FIXTURE, miniTheme, scratch } from './liquid-package-helpers.js';

/**
 * The one Liquid packager. Queek's storefront packaged its nine stored themes with its own script until this one replaced
 * it; `liquid-package.golden.json` is the `path → sha256` map that script (storefront fa2a547a, `scripts/liquid-theme-package.ts`)
 * wrote for the mini theme in `fixtures/liquid-package` (its `build.styles` is the CSS import list of the storefront's
 * `liquid.ts`), so this packager has to keep producing the bytes that script produced, except `assets/theme.css`: that sheet is
 * now MINIFIED (deliberately: the storefront's image build served the minified sheet, and a stored version must not be
 * heavier on the render-blocking path), so its golden entry is the sha256 of the minified bytes, changed on purpose.
 */

const GOLDEN = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'liquid-package.golden.json'), 'utf8')) as Record<string, string>;
const pack = (themeDir: string, extra: Record<string, unknown> = {}) => packageLiquidTheme({ themeDir, outDir: join(scratch(), 'out'), ...extra });
const changed = (before: Record<string, string>, after: Record<string, string>): string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).sort();

describe('packageLiquidTheme', () => {
  it('never packages the dev-only demo files, though the theme has them', async () => {
    expect(existsSync(join(LIQUID_FIXTURE, 'demo.json'))).toBe(true);
    const packaged = await pack(LIQUID_FIXTURE);
    expect(Object.keys(packaged.map).filter((path) => /^(demos\/|demo\.json$|theme\.jpg$|screenshots\.json$)/.test(path))).toEqual([]);
  });

  it('writes the same files as the storefront packager it replaces, byte for byte but the sheet, which is minified now', async () => {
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
    expect(css).toContain(`url(${mark}.svg)`);
    expect(css).not.toMatch(/url\([^)]*(?:fonts\/|\.\.\/|\.\/)/);
    expect(css.indexOf('@font-face')).toBeLessThan(css.indexOf('.theme-mini'));
    expect(css.indexOf('.theme-mini')).toBeLessThan(css.indexOf('.mini-home'));
    expect(css.indexOf('.mini-home')).toBeLessThan(css.indexOf('.mini-card'));
    expect(css).not.toContain('generated sheet of the source repo');
    // A stylesheet that is not in build.styles stays a file of its own, for `asset_url`.
    expect(Object.keys(packaged.map)).toContain('assets/overlays.css');
    expect(Object.keys(packaged.map)).not.toContain('assets/liquid.css');
  });

  it('minifies the sheet, and every url() in it still names a file the package ships', async () => {
    const source = { 'styles/home.css': '/* a comment */\n.mini-home {\n  padding: 1rem;\n  background: url( "../assets/mark.svg" ) no-repeat;\n}\n' };
    const packaged = await pack(miniTheme(source));
    const css = readFileSync(join(packaged.dir, 'assets', 'theme.css'), 'utf8');
    expect(css).not.toMatch(/\/\*|\n\s|[{;:,]\s+\S/);
    expect(css).toContain('.mini-home{padding:1rem;background:url(');

    const urls = [...css.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g)].map((match) => match[2]);
    expect(urls.length).toBeGreaterThanOrEqual(3);
    const shipped = new Map(Object.entries(packaged.map).filter(([path]) => /^(?:fonts|assets)\//.test(path)).map(([path, sha]) => [`${sha}${path.slice(path.lastIndexOf('.'))}`, path]));
    for (const url of urls) expect(shipped.has(url), `${url} is a <sha256>.<ext> of a shipped file`).toBe(true);
    expect(urls.filter((url) => url.endsWith('.woff2')).map((url) => shipped.get(url))).toEqual(['fonts/mini-latin.woff2', 'fonts/mini-latin.woff2']);
  });

  it('keeps a /*! hardcoded-colour marker on the minified sheet, right before the rule it marks', async () => {
    const source = { 'styles/home.css': '/* gone */\n/*! hardcoded-colour: intentional - photo backdrop */\n.mini-home {\n  background: #14110F;\n}\n.mini-other { color: #9B6D4A; }\n' };
    const css = readFileSync(join((await pack(miniTheme(source))).dir, 'assets', 'theme.css'), 'utf8');
    expect(css).not.toContain('gone');
    expect(css).toContain('/*! hardcoded-colour: intentional - photo backdrop */.mini-home{background:#14110f}');
  });

  it('keeps every marker when two give the same reason (the minifier keeps one copy of identical legal comments)', async () => {
    const marker = '/*! hardcoded-colour: intentional - photo backdrop */';
    const source = { 'styles/home.css': `${marker}\n.mini-home { background: #14110F; }\n.mini-x { color: red; }\n${marker}\n.mini-other { background: #1A1714; }\n` };
    const css = readFileSync(join((await pack(miniTheme(source))).dir, 'assets', 'theme.css'), 'utf8');
    expect(css).toContain(`${marker}.mini-home{`);
    expect(css).toContain('/*! hardcoded-colour: intentional - photo backdrop (2) */.mini-other{');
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
    expect(css).toBe(`@font-face{font-family:Mini Sans;src:url(${GOLDEN['fonts/mini-latin.woff2']}.woff2) format("woff2");font-display:swap}.sheet{color:red}\n`);
    await expect(pack(miniTheme({ 'theme.config.json': JSON.stringify(twin), 'assets/theme.css': null, 'fonts/fonts.css': null }))).rejects.toThrow('no stylesheet');
  });

  it('takes the twin and the slug from the caller when it passes them (the storefront wrapper)', async () => {
    const packaged = await pack(LIQUID_FIXTURE, { config: { name: 'Other', slug: 'x', author: 'Queek' }, slug: 'other', styles: ['theme.css'] });
    expect(JSON.parse(readFileSync(join(packaged.dir, 'theme.config.json'), 'utf8'))).toEqual({ name: 'Other', slug: 'other', author: 'Queek', version: '1.0.1' });
    expect(readFileSync(join(packaged.dir, 'assets', 'theme.css'), 'utf8')).not.toContain('@font-face');
  });
});

describe('packageLiquidTheme, links', () => {
  it('refuses a linked file, a linked folder, a linked style and a linked script import, and reads nothing through them', async () => {
    const elsewhere = scratch();
    writeFileSync(join(elsewhere, 'secret.liquid'), 'SECRET');
    writeFileSync(join(elsewhere, 'secret.css'), '.secret {}');
    writeFileSync(join(elsewhere, 'secret.js'), 'export const secret = 1;');

    const file = miniTheme({ 'snippets/card.liquid': null });
    symlinkSync(join(elsewhere, 'secret.liquid'), join(file, 'snippets', 'card.liquid'));
    await expect(pack(file)).rejects.toThrow('snippets/card.liquid is a symbolic link');

    const folder = miniTheme();
    rmSync(join(folder, 'locales'), { recursive: true });
    symlinkSync(elsewhere, join(folder, 'locales'));
    await expect(pack(folder)).rejects.toThrow('locales is a symbolic link');

    const style = miniTheme({ 'styles/home.css': null });
    symlinkSync(join(elsewhere, 'secret.css'), join(style, 'styles', 'home.css'));
    await expect(pack(style)).rejects.toThrow('styles/home.css is a symbolic link');

    const script = miniTheme({ 'assets/js/greet.js': null });
    symlinkSync(join(elsewhere, 'secret.js'), join(script, 'assets', 'js', 'greet.js'));
    await expect(pack(script)).rejects.toThrow('assets/js/greet.js is a symbolic link');
  });

  it('refuses a linked folder below the top level: assets/js, config/, a style folder, and a link that stays inside the theme', async () => {
    const elsewhere = scratch();
    mkdirSync(join(elsewhere, 'js'), { recursive: true });
    writeFileSync(join(elsewhere, 'js', 'open.js'), "export const open = () => 'SECRET';\n");
    writeFileSync(join(elsewhere, 'js', 'greet.js'), "export const greet = () => 'SECRET';\n");

    const script = miniTheme();
    rmSync(join(script, 'assets', 'js'), { recursive: true });
    symlinkSync(join(elsewhere, 'js'), join(script, 'assets', 'js'));
    await expect(pack(script)).rejects.toThrow('assets/js is a symbolic link');

    const config = miniTheme();
    mkdirSync(join(elsewhere, 'config'));
    writeFileSync(join(elsewhere, 'config', 'settings_schema.json'), readFileSync(join(config, 'config', 'settings_schema.json')));
    rmSync(join(config, 'config'), { recursive: true });
    symlinkSync(join(elsewhere, 'config'), join(config, 'config'));
    await expect(pack(config)).rejects.toThrow('config is a symbolic link');

    const styles = miniTheme();
    mkdirSync(join(elsewhere, 'styles'));
    writeFileSync(join(elsewhere, 'styles', 'home.css'), '.secret {}\n');
    rmSync(join(styles, 'styles'), { recursive: true });
    symlinkSync(join(elsewhere, 'styles'), join(styles, 'styles'));
    await expect(pack(styles)).rejects.toThrow('styles is a symbolic link');

    // Even a link that stays inside the theme is not followed: the package holds each file where it is.
    const inside = miniTheme();
    rmSync(join(inside, 'assets', 'js', 'greet.js'));
    mkdirSync(join(inside, 'assets', 'shared'));
    writeFileSync(join(inside, 'assets', 'shared', 'greet.js'), "export const greet = () => 'x';\n");
    symlinkSync(join(inside, 'assets', 'shared'), join(inside, 'assets', 'js', 'more'));
    writeFileSync(join(inside, 'assets', 'theme.js'), "import { greet } from './js/more/greet.js';\nconsole.log(greet());\n");
    await expect(pack(inside)).rejects.toThrow('assets/js/more is a symbolic link');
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

  it('rebuilds the script when a new file changes what an import resolves to (x.ts beside x.js)', async () => {
    const theme = miniTheme({ 'assets/theme.js': "import { x } from './js/x';\nconsole.log(x);\n", 'assets/js/x.js': "export const x = 'from js';\n" });
    const outDir = join(scratch(), 'out');
    const first = await packageLiquidTheme({ themeDir: theme, outDir });
    expect(readFileSync(join(outDir, 'assets', 'theme.js'), 'utf8')).toContain('from js');
    edit(theme, { 'assets/js/x.ts': "export const x: string = 'from ts';\n" });
    const second = await packageLiquidTheme({ themeDir: theme, outDir, previous: first.state });
    expect(second.rebuilt.js).toBe(true);
    expect(readFileSync(join(outDir, 'assets', 'theme.js'), 'utf8')).toContain('from ts');
    expect(second.map).toEqual((await packageLiquidTheme({ themeDir: theme, outDir: join(scratch(), 'cold') })).map);
  });

  it('rebuilds the script when x.js is replaced by x/index.js', async () => {
    const theme = miniTheme({ 'assets/theme.js': "import { x } from './js/x';\nconsole.log(x);\n", 'assets/js/x.js': "export const x = 'file';\n" });
    const outDir = join(scratch(), 'out');
    const first = await packageLiquidTheme({ themeDir: theme, outDir });
    edit(theme, { 'assets/js/x/index.js': "export const x = 'folder';\n" });
    const second = await packageLiquidTheme({ themeDir: theme, outDir, previous: first.state });
    expect(second.rebuilt.js).toBe(true);
    // a file wins over a folder in esbuild, and the answer must still equal a cold build
    expect(second.map).toEqual((await packageLiquidTheme({ themeDir: theme, outDir: join(scratch(), 'cold') })).map);
  });

  it('rewrites a file on disk that is not the bytes the last run recorded, instead of trusting the state', async () => {
    const theme = miniTheme();
    const outDir = join(scratch(), 'out');
    const first = await packageLiquidTheme({ themeDir: theme, outDir });
    writeFileSync(join(outDir, 'snippets', 'card.liquid'), 'half written');
    const second = await packageLiquidTheme({ themeDir: theme, outDir, previous: first.state });
    expect(readFileSync(join(outDir, 'snippets', 'card.liquid'), 'utf8')).toBe(readFileSync(join(theme, 'snippets', 'card.liquid'), 'utf8'));
    expect(second.map).toEqual(first.map);
  });

  it('removes a file the theme no longer has, and its empty folder', async () => {
    const { first, second, cold, outDir } = await packagedAndChanged({ 'locales/en.default.json': null });
    expect(changed(first.map, second.map)).toEqual(['locales/en.default.json']);
    expect(second.map).toEqual(cold.map);
    expect(existsSync(join(outDir, 'locales'))).toBe(false);
  });
});

/** What the service's reader (`zip.mjs`) demands of a zip: central directory and local headers agree, regular files, stored or deflated. */
function readZip(bytes: Buffer): Map<string, Buffer> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const total = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < total; i += 1) {
    expect(bytes.readUInt32LE(at)).toBe(0x02014b50);
    const method = bytes.readUInt16LE(at + 10);
    const csize = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const skip = bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    const mode = bytes.readUInt32LE(at + 38) >>> 16;
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString();
    expect(name.endsWith('/'), `${name} is a directory entry`).toBe(false);
    expect(mode & 0o170000, `${name} is a regular file`).toBe(0o100000);
    expect([0, 8]).toContain(method);
    expect(bytes.readUInt32LE(local)).toBe(0x04034b50);
    expect(bytes.subarray(local + 30, local + 30 + bytes.readUInt16LE(local + 26)).toString(), 'local header name').toBe(name);
    const data = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const body = bytes.subarray(data, data + csize);
    entries.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    at += 46 + nameLength + skip;
  }
  return entries;
}

describe('writeLiquidZip', () => {
  it('reads back, entry by entry, as exactly the files of the package', async () => {
    const packaged = await pack(LIQUID_FIXTURE);
    const zip = join(scratch(), 'mini.zip');
    await writeLiquidZip(packaged.contents, zip);
    const entries = readZip(readFileSync(zip));
    expect([...entries.keys()]).toEqual(Object.keys(packaged.map));
    for (const [path, bytes] of entries) expect(bytes.equals(packaged.contents.get(path)!), path).toBe(true);
  });

  it('holds every file at the zip root, with no directory entry', async () => {
    const packaged = await pack(LIQUID_FIXTURE);
    const zip = join(scratch(), 'mini.zip');
    await writeLiquidZip(packaged.contents, zip);
    const bytes = readFileSync(zip);
    // A zip lists each entry's name in clear in its local header and central directory.
    for (const path of Object.keys(packaged.map)) expect(bytes.includes(Buffer.from(path)), path).toBe(true);
    expect(bytes.includes(Buffer.from('assets/js/'))).toBe(false);
    expect(readdirSync(packaged.dir).sort()).toEqual(['assets', 'config', 'fonts', 'layout', 'locales', 'sections', 'snippets', 'templates', 'theme.config.json']);
    const again = join(scratch(), 'again.zip');
    await writeLiquidZip(packaged.contents, again);
    expect(readFileSync(again).equals(bytes)).toBe(true);
  });
});
