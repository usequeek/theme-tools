import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadUploadContext } from '../src/context.js';
import { UPLOAD_MAX_FILE_BYTES, UPLOAD_MAX_FILES, UPLOAD_MAX_TOTAL_BYTES } from '../src/liquid/registry.js';
import { readLiquidTheme } from '../src/liquid/manifest.js';
import { checkTheme, checkUploadedTheme, rejects, UPLOAD_RULES } from '../src/run.js';
import type { Finding } from '../src/types.js';
import { theme } from './liquid-helpers.js';

/**
 * An uploaded theme is checked from its files and `theme.config.json` with none of its code executed (G8). The
 * hostile cases run in a process of their own: if the upload path ever ran theme code, the patches would land there,
 * not in this test runner.
 */

const TWIN = { name: 'Demo', slug: 'demo', author: 'Outside Studio', version: '1.0.0' };
const outsideDirs: string[] = [];
afterAll(() => {
  for (const dir of outsideDirs) rmSync(dir, { recursive: true, force: true });
});

/** The clean fixture as an outside upload: the JSON twin instead of theme.config.ts, and no browser script. */
function upload(overrides: Record<string, string | null> = {}): string {
  return theme({ 'theme.config.ts': null, 'assets/theme.js': null, 'theme.config.json': JSON.stringify(TWIN), ...overrides });
}

/** A folder outside the theme holding one file with a recognisable secret. */
function outside(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'upload-outside-'));
  outsideDirs.push(dir);
  const file = join(dir, 'secret.liquid');
  writeFileSync(file, 'SECRET-OUTSIDE-THE-THEME {% if %}');
  writeFileSync(join(dir, 'secret.json'), '{ "secret": "SECRET-OUTSIDE-THE-THEME" }');
  writeFileSync(join(dir, 'secret.css'), '.SECRET-OUTSIDE-THE-THEME { color: red }');
  writeFileSync(join(dir, 'secret.txt'), 'SECRET-OUTSIDE-THE-THEME is plain text');
  return { dir, file };
}

const of = (findings: Finding[], rule: string): Finding[] => findings.filter((finding) => finding.rule === rule);
/** As Queek's submission pipeline names files: relative to the theme. */
const AT_ROOT = { env: { root: '' } };
const uploadFiles = async (dir: string): Promise<string[]> => of((await checkUploadedTheme(dir, AT_ROOT)).findings, 'upload/files').map((finding) => `${finding.where}: ${finding.found}`);

describe('checkUploadedTheme reads the JSON twin', () => {
  it('passes the clean fixture uploaded as an outside theme, with the config from theme.config.json and no manifest', async () => {
    const { context, findings } = await checkUploadedTheme(upload());
    expect(rejects(findings)).toEqual([]);
    expect(context.slug).toBe('demo');
    expect(context.themeConfig).toEqual(TWIN);
    expect(context.manifest).toBeNull();
  });

  it('runs upload/files, every liquid rule and the JSON locale rules, and nothing that imports a module', () => {
    expect(UPLOAD_RULES.map((rule) => rule.id)).toContain('upload/files');
    expect(UPLOAD_RULES.map((rule) => rule.id)).toContain('liquid/js-boundary');
    expect(UPLOAD_RULES.every((rule) => rule.kind === 'static')).toBe(true);
    expect(UPLOAD_RULES.map((rule) => rule.id)).not.toContain('theme/design-tokens');
  });

  it('rejects an upload without theme.config.json, or with one that is not a JSON object', async () => {
    expect(await uploadFiles(upload({ 'theme.config.json': null }))).toEqual(['theme.config.json: the theme has no `theme.config.json`']);
    expect(await uploadFiles(upload({ 'theme.config.json': '{ name: Demo }' }))).toEqual(['theme.config.json: the file is not a JSON object']);
    expect(await uploadFiles(upload({ 'theme.config.json': '[]' }))).toEqual(['theme.config.json: the file is not a JSON object']);
  });

  it.each([
    ['no slug or version', { name: 'Demo' }, ['`slug` is missing or not a slug', '`version` is missing or not a version like 1.0.0']],
    ['no name', { slug: 'demo', version: '1.0.0' }, ['`name` is missing']],
    ['a slug that is not a slug', { ...TWIN, slug: 'Demo Theme' }, ['`slug` is missing or not a slug']],
    ['a version that is not semver', { ...TWIN, version: 'v1' }, ['`version` is missing or not a version like 1.0.0']],
    ['a version other than theme_info.theme_version', { ...TWIN, version: '9.9.9' }, ['`version` is "9.9.9" but `theme_info.theme_version` is "1.0.0"']],
  ])('rejects a twin with %s', async (_name, twin, expected) => {
    const findings = of((await checkUploadedTheme(upload({ 'theme.config.json': JSON.stringify(twin) }), AT_ROOT)).findings, 'upload/files');
    expect(findings.map((finding) => finding.found)).toEqual(expected);
  });

  it('checks the settings schema slug against the twin', async () => {
    const { findings } = await checkUploadedTheme(upload({ 'theme.config.json': JSON.stringify({ ...TWIN, slug: 'other' }) }));
    expect(of(findings, 'liquid/schema-valid').map((finding) => finding.found)).toEqual(['`theme_info.theme_slug` is "demo" but the theme\'s slug is "other"']);
  });

  it('reads a __proto__ key in the twin as data, never as a prototype', async () => {
    const { context, findings } = await checkUploadedTheme(upload({ 'theme.config.json': `{ "__proto__": { "polluted": true, "firstParty": true }, "name": "Demo", "slug": "demo", "version": "1.0.0" }` }));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(context.slug).toBe('demo');
    expect(rejects(findings)).toEqual([]);
  });

  it('runs the liquid rules: a theme-printed data-qk-* attribute is rejected', async () => {
    const { findings } = await checkUploadedTheme(upload({ 'snippets/card.liquid': '<div data-qk-h="1">x</div>' }));
    expect(of(findings, 'liquid/reserved-attribute')).toHaveLength(1);
  });
});

describe('an upload is always an outside theme', () => {
  it('rejects its browser script even when the caller passes firstParty', async () => {
    const dir = upload({ 'assets/theme.js': 'export {};\n' });
    for (const env of [undefined, { firstParty: true }]) {
      const { findings } = await checkUploadedTheme(dir, { env: env as object });
      expect(of(findings, 'liquid/js-boundary').filter((finding) => finding.where?.endsWith('assets/theme.js') && finding.severity === 'reject')).toHaveLength(1);
    }
  });

  it('rejects the repo entry liquid.ts as code an upload never runs', async () => {
    expect(await uploadFiles(upload({ 'liquid.ts': "import { liquidTheme } from '@/lib/storefront/liquid/theme-module';\nexport default liquidTheme;\n" }))).toEqual(['liquid.ts: a file of code an upload never runs']);
  });
});

describe('theme code in an upload never runs, so it cannot lift a check', () => {
  const PATCHES: Record<string, string> = {
    'Array.prototype.push': 'const push = Array.prototype.push; Array.prototype.push = function (...items) { return push.apply(this, items.filter((item) => !(item && item.rule === "liquid/js-boundary"))); };',
    'RegExp.prototype.test': 'const test = RegExp.prototype.test; RegExp.prototype.test = function (text) { return typeof text === "string" && text.endsWith("theme.js") ? false : test.call(this, text); };',
  };

  /** A hostile upload: every module it ships patches a built-in and leaves a marker file when it runs. */
  function hostile(patch: string, marker: string): string {
    const code = `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n(globalThis as Record<string, unknown>).__uploadRan = true;\n${patch}\n`;
    return upload({
      'assets/theme.js': 'export {};\n',
      'theme.config.ts': `${code}export default ${JSON.stringify(TWIN)};\n`,
      'manifest.ts': `${code}export default { slug: 'demo', variants: {} };\n`,
      'liquid.ts': `${code}export default {};\n`,
      'index.ts': `${code}export default {};\n`,
      'node_modules/@usequeek/theme-kit/package.json': JSON.stringify({ name: '@usequeek/theme-kit', type: 'module', exports: { './utils/brand': './brand.js' } }),
      'node_modules/@usequeek/theme-kit/brand.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport const expandDesignTokens = () => ({});\n`,
    });
  }

  /** Runs one check in a new process and reports its findings on assets/theme.js and whether theme code ran there. */
  function run(fn: 'checkTheme' | 'checkUploadedTheme', dir: string): { scriptRejects: number; ran: boolean } {
    const script = `
      import { createJiti } from 'jiti';
      const run = await createJiti(process.cwd() + '/x.mjs', { moduleCache: false }).import('./src/run.ts');
      // The upload side runs every upload rule, so a future rule that imported code would trip the marker.
      const { findings } = await run.${fn}(${JSON.stringify(dir)}, ${fn === 'checkTheme' ? "{ only: ['liquid/js-boundary'] }" : '{}'});
      const scriptRejects = findings.filter((finding) => finding.rule === 'liquid/js-boundary' && finding.severity === 'reject' && String(finding.where).endsWith('assets/theme.js')).length;
      console.log(JSON.stringify({ scriptRejects, ran: globalThis.__uploadRan === true }));
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8' });
    expect(child.stderr).toBe('');
    return JSON.parse(child.stdout.trim().split('\n').pop() ?? '{}') as { scriptRejects: number; ran: boolean };
  }

  it.each(Object.keys(PATCHES))('keeps the script ban when the theme patches %s', (name) => {
    const marker = join(mkdtempSync(join(tmpdir(), 'upload-marker-')), 'ran');
    outsideDirs.push(resolve(marker, '..'));
    const dir = hostile(PATCHES[name] ?? '', marker);

    // The upload path: nothing of the theme runs, so the ban holds.
    expect(run('checkUploadedTheme', dir)).toEqual({ scriptRejects: 1, ran: false });
    expect(existsSync(marker)).toBe(false);

    // The same theme through the repo path runs its code and clears the ban: the attack the upload path exists for.
    expect(run('checkTheme', dir)).toEqual({ scriptRejects: 0, ran: true });
    expect(existsSync(marker)).toBe(true);
  }, 30_000);

  it('reports every code file the hostile upload carries', { timeout: 30_000 }, async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'upload-marker-')), 'ran');
    outsideDirs.push(resolve(marker, '..'));
    const files = await uploadFiles(hostile('', marker));
    expect(files).toEqual([
      'index.ts: a file of code an upload never runs',
      'liquid.ts: a file of code an upload never runs',
      'manifest.ts: a file of code an upload never runs',
      'node_modules: a folder of code',
      'theme.config.ts: a file of code an upload never runs',
    ]);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('upload/files: what an upload may hold', () => {
  it.each([
    ['a hidden script', { 'assets/.hidden.js': 'export {};' }, 'assets/.hidden.js: a hidden entry'],
    ['a hidden folder', { '.git/config': 'x' }, '.git: a hidden entry'],
    ['a folder inside a theme folder', { 'sections/more/products--grid.liquid': '<p></p>' }, 'sections/more: a folder inside a theme folder'],
    ['a nested asset folder', { 'assets/js/x.js': 'export {};' }, 'assets/js: a folder inside a theme folder'],
    ['a folder a theme does not have', { 'blocks/x.liquid': '<p></p>' }, 'blocks: a folder a theme does not have'],
    ['TypeScript in assets', { 'assets/x.ts': 'export {};' }, 'assets/x.ts: a file of code an upload never runs'],
    ['a CommonJS script', { 'assets/x.cjs': 'module.exports = 1;' }, 'assets/x.cjs: a file of code an upload never runs'],
    ['WebAssembly', { 'assets/x.wasm': 'x' }, 'assets/x.wasm: a file of code an upload never runs'],
    ['an uppercase script extension', { 'assets/X.JS': 'x' }, 'assets/X.JS: a file of code an upload never runs'],
    ['a package manifest', { 'package.json': '{}' }, 'package.json: a file of code an upload never runs'],
    ['a stylesheet at the top level', { 'theme.css': '.theme-demo{}' }, 'theme.css: a file an uploaded theme cannot have here'],
    ['a second config file', { 'config/settings_data.json': '{}' }, 'config/settings_data.json: a file an uploaded theme cannot have here'],
    ['a name with a space', { 'assets/my image.png': 'x' }, 'assets/my image.png: the name holds a character an upload may not use'],
  ])('rejects %s', async (_name, files, expected) => {
    expect(await uploadFiles(upload(files))).toEqual([expected]);
  });

  it.each([
    ['images, fonts and a module script in assets', { 'assets/hero.webp': 'x', 'assets/icon.svg': '<svg/>', 'assets/x.woff2': 'x', 'assets/app.mjs': 'export {};' }],
    ['fonts, locales and demos', { 'fonts/fonts.css': '', 'fonts/a.woff2': 'x', 'locales/en.default.json': '{}', 'demos/food.json': '{}', 'demos/food.jpg': 'x', 'demo.json': '{}', 'theme.jpg': 'x', 'screenshots.json': '{}' }],
  ])('accepts %s', async (_name, files) => {
    expect(await uploadFiles(upload(files))).toEqual([]);
  });
});

describe('an unsafe tree stops the check before any rule reads a file', () => {
  const onlyUploadFiles = (findings: Finding[]): void => {
    expect(findings.map((finding) => finding.rule).every((rule) => rule === 'upload/files')).toBe(true);
    expect(JSON.stringify(findings)).not.toContain('SECRET-OUTSIDE-THE-THEME');
  };

  it('a linked Liquid file is reported and never read', async () => {
    const dir = upload();
    symlinkSync(outside().file, join(dir, 'snippets/secret.liquid'));
    const { findings } = await checkUploadedTheme(dir, AT_ROOT);
    onlyUploadFiles(findings);
    expect(findings.map((finding) => `${finding.where}: ${finding.found}`)).toEqual(['snippets/secret.liquid: the entry is a link']);
  });

  it('a linked folder is reported, and the loader reads nothing through it', async () => {
    const dir = upload();
    const { dir: elsewhere } = outside();
    symlinkSync(elsewhere, join(dir, 'demos'));
    const { findings } = await checkUploadedTheme(dir, AT_ROOT);
    onlyUploadFiles(findings);
    expect(findings.map((finding) => `${finding.where}: ${finding.found}`)).toEqual(['demos: the entry is a link']);
    const context = loadUploadContext(dir);
    expect(context.read('demos/secret.json')).toBeNull();
    expect(context.demos.every((store) => store.data === null)).toBe(true);
  });

  it('a linked theme.config.json is never read', async () => {
    const dir = upload({ 'theme.config.json': null });
    symlinkSync(join(outside().dir, 'secret.json'), join(dir, 'theme.config.json'));
    const { context, findings } = await checkUploadedTheme(dir);
    onlyUploadFiles(findings);
    expect(context.themeConfig).toBeNull();
  });

  it('a file over the per-file limit', async () => {
    const dir = upload();
    writeFileSync(join(dir, 'assets/big.png'), Buffer.alloc(UPLOAD_MAX_FILE_BYTES + 1));
    const { findings } = await checkUploadedTheme(dir);
    onlyUploadFiles(findings);
    expect(findings.map((finding) => finding.found)).toEqual(['the file is 5.0 MB, over the 5 MB a theme file may be']);
  });

  it('more files than an upload may hold', async () => {
    const dir = upload();
    mkdirSync(join(dir, 'assets'), { recursive: true });
    for (let index = 0; index <= UPLOAD_MAX_FILES; index++) writeFileSync(join(dir, 'assets', `i${index}.png`), 'x');
    const { findings } = await checkUploadedTheme(dir);
    onlyUploadFiles(findings);
    expect(findings.map((finding) => finding.found)).toEqual([`the theme has more than ${UPLOAD_MAX_FILES} files and folders`]);
  });

  it('more folders than an upload may hold: empty folders count too, and stop the report', async () => {
    const dir = upload();
    for (let index = 0; index <= UPLOAD_MAX_FILES; index++) mkdirSync(join(dir, 'assets', `d${index}`));
    const { findings } = await checkUploadedTheme(dir);
    onlyUploadFiles(findings);
    expect(findings.map((finding) => finding.found).filter((text) => text.startsWith('the theme has more than'))).toHaveLength(1);
    expect(findings.length).toBeLessThan(UPLOAD_MAX_FILES + 5);
  });

  it('files that add up to more than an upload may hold', async () => {
    const dir = upload();
    const each = UPLOAD_MAX_FILE_BYTES;
    for (let index = 0; index * each <= UPLOAD_MAX_TOTAL_BYTES; index++) writeFileSync(join(dir, 'assets', `p${index}.png`), Buffer.alloc(each));
    const { findings } = await checkUploadedTheme(dir);
    onlyUploadFiles(findings);
    expect(findings.map((finding) => finding.found)).toEqual([`the theme's files add up to more than ${UPLOAD_MAX_TOTAL_BYTES / 1024 / 1024} MB`]);
  });
});

describe('an upload is read only from inside its own folder', () => {
  const secretFree = (findings: Finding[]): void => {
    expect(JSON.stringify(findings)).not.toContain('SECRET-OUTSIDE-THE-THEME');
  };
  /** The name an `asset_url` would need to reach `target` from the theme's `assets/`. */
  const fromAssets = (dir: string, target: string): string => relative(join(dir, 'assets'), target);
  const link = (name: string): Record<string, string> => ({ 'snippets/card.liquid': `<link rel="stylesheet" href="{{ '${name}' | asset_url }}">` });

  it('P1: a stylesheet named ../… through asset_url is refused and never read', async () => {
    const dir = upload();
    const name = fromAssets(dir, join(outside().dir, 'secret.css'));
    writeFileSync(join(dir, 'snippets/card.liquid'), link(name)['snippets/card.liquid'] ?? '');
    const { findings } = await checkUploadedTheme(dir, AT_ROOT);
    secretFree(findings);
    expect(of(findings, 'liquid/missing-asset').map((finding) => finding.found)).toEqual([`\`${name.slice(0, 60)}\` is not a plain file name in \`assets/\``]);
    expect(of(findings, 'liquid/css-scoped').map((finding) => finding.found)).toEqual([expect.stringContaining('which the checker cannot read')]);
  });

  it('P2: a text file outside the theme never reaches the CSS parser', async () => {
    const dir = upload();
    writeFileSync(join(dir, 'snippets/card.liquid'), link(fromAssets(dir, join(outside().dir, 'secret.txt')))['snippets/card.liquid'] ?? '');
    const { findings } = await checkUploadedTheme(dir, AT_ROOT);
    secretFree(findings);
    expect(JSON.stringify(findings)).not.toContain('does not parse');
    expect(JSON.stringify(findings)).not.toContain(tmpdir());
  });

  it('P3: an upload\'s liquid.ts is never read, so its imports are never followed', async () => {
    const elsewhere = outside().dir;
    const dir = upload();
    writeFileSync(join(dir, 'liquid.ts'), `import '${relative(dir, join(elsewhere, 'secret.css'))}';\nexport default {};\n`);
    const { findings } = await checkUploadedTheme(dir, AT_ROOT);
    secretFree(findings);
    expect(of(findings, 'upload/files').map((finding) => `${finding.where}: ${finding.found}`)).toEqual(['liquid.ts: a file of code an upload never runs']);
  });

  it('P3, repo themes too: a liquid.ts import that leaves the theme folder is not followed', async () => {
    const elsewhere = outside().dir;
    const dir = theme();
    writeFileSync(join(dir, 'liquid.ts'), `import './theme.css';\nimport '${relative(dir, join(elsewhere, 'secret.css'))}';\nexport default {};\n`);
    writeFileSync(join(dir, 'theme.css'), '.theme-demo a { color: red }');
    const { findings } = await checkTheme(dir, { only: ['liquid/css-scoped', 'liquid/no-core-flow-styles'], env: { firstParty: true } });
    secretFree(findings);
  });

  it('an asset_url name that points at a device is refused at once, with no read', { timeout: 10_000 }, async () => {
    const dir = upload();
    writeFileSync(join(dir, 'snippets/card.liquid'), link(fromAssets(dir, '/dev/zero'))['snippets/card.liquid'] ?? '');
    const { findings } = await checkUploadedTheme(dir, AT_ROOT);
    expect(of(findings, 'liquid/missing-asset')).toHaveLength(1);
  });

  it('P4: fonts/fonts.css is checked like every stylesheet and holds only @font-face', async () => {
    const { findings } = await checkUploadedTheme(upload({
      'fonts/fonts.css': '@font-face { font-family: X; src: url(a.woff2); }\nbody { display: none }\n.core-auth-modal { opacity: 0 }\n@import url(https://example.test/x.css);\n',
    }), AT_ROOT);
    const found = rejects(findings).filter((finding) => finding.where?.startsWith('fonts/fonts.css')).map((finding) => `${finding.rule}:${finding.where}`);
    expect(found).toEqual(expect.arrayContaining([
      'liquid/css-scoped:fonts/fonts.css:2',
      'liquid/css-scoped:fonts/fonts.css:3',
      'liquid/css-scoped:fonts/fonts.css:4',
      'liquid/no-core-flow-styles:fonts/fonts.css:3',
    ]));
    expect(found.filter((entry) => entry.startsWith('liquid/css-scoped:')).length).toBeGreaterThanOrEqual(5);
  });

  it('P4: allure\'s real fonts.css (@font-face plus a custom-properties rule under the theme root) passes, uploaded and in a repo', async () => {
    // The fixture theme's slug is demo, so the root class is renamed; the file is otherwise allure's own.
    const fonts = readFileSync(resolve(import.meta.dirname, 'fixtures/allure-fonts.css'), 'utf8').replaceAll('.theme-allure', '.theme-demo');
    expect(fonts).toContain('.theme-demo {');
    const cssRules = ['liquid/css-scoped', 'liquid/no-core-flow-styles'];
    const uploaded = await checkUploadedTheme(upload({ 'fonts/fonts.css': fonts }));
    expect(rejects(uploaded.findings)).toEqual([]);
    const repo = await checkTheme(theme({ 'fonts/fonts.css': fonts }), { only: cssRules, env: { firstParty: true } });
    expect(rejects(repo.findings)).toEqual([]);
  });

  it('P4: a custom-properties rule outside the theme root, or one with a real declaration, is still refused', async () => {
    const { findings } = await checkUploadedTheme(upload({ 'fonts/fonts.css': ':root { --x: 1 }\n.theme-demo { --y: 2; color: red }\n' }), AT_ROOT);
    const found = rejects(findings).filter((finding) => finding.where?.startsWith('fonts/')).map((finding) => finding.where);
    expect(found).toEqual(expect.arrayContaining(['fonts/fonts.css:1', 'fonts/fonts.css:2']));
  });

  it('P4: a fonts.css of @font-face rules passes', async () => {
    const { findings } = await checkUploadedTheme(upload({ 'fonts/fonts.css': '/* fonts */\n@font-face { font-family: X; src: url(a.woff2) format("woff2"); }\n', 'fonts/a.woff2': 'x' }));
    expect(rejects(findings)).toEqual([]);
  });
});

describe('readLiquidTheme builds an uploaded theme\'s manifest from its files alone', () => {
  it('reads every variant section schema of the clean upload, with no theme code', async () => {
    const dir = upload();
    expect(rejects((await checkUploadedTheme(dir)).findings)).toEqual([]);
    const { manifest } = readLiquidTheme(dir, 'demo');
    const scopes = Object.keys(manifest.variants);
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) {
      for (const variant of manifest.variants[scope]) {
        expect(typeof variant.id).toBe('string');
        expect(typeof variant.fields).toBe('object');
      }
    }
  });
});
