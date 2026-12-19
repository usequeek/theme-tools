import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkUploadedTheme, readLiquidTheme, rejects } from '@usequeek/theme-check';
import { LIQUID_THEME_PATHS } from '../src/setup-liquid.js';
import { STARTING_VERSION, isLiquidStarter, runCreate } from '../src/index.js';
import type { Flags } from '../src/options.js';
import { liquidStarterProject } from './helpers.js';

/**
 * `npm create @usequeek/theme` scaffolds the Liquid starter: the theme is the project's root, `theme.config.json` carries
 * the answers, and what comes out passes the check an upload gets with nothing to report.
 */

const flags = (dir: string, overrides: Partial<Flags> = {}): Flags => ({
  dir, template: liquidStarterProject(), templates: 'laundry,foods', tags: 'minimal',
  install: false, git: false, yes: true, dryRun: false, force: false, offline: true, ...overrides,
});
const target = (): string => join(mkdtempSync(join(tmpdir(), 'create-liquid-')), 'my-theme');
const json = (dir: string, path: string): Record<string, any> => JSON.parse(readFileSync(join(dir, path), 'utf8')); // eslint-disable-line @typescript-eslint/no-explicit-any
const files = (dir: string, root = dir): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name), root) : [relative(root, join(dir, name)).replace(/\\/g, '/')])).sort();

async function scaffold(overrides: Partial<Flags> = {}): Promise<{ dir: string; lines: string[] }> {
  const dir = target();
  const lines: string[] = [];
  await runCreate(flags(dir, overrides), null, (line) => lines.push(line));
  return { dir, lines };
}

describe('the Liquid starter', () => {
  it('is recognised by its JSON twin beside a Liquid layout, never by a theme/ folder', () => {
    expect(isLiquidStarter(liquidStarterProject())).toBe(true);
    expect(isLiquidStarter(mkdtempSync(join(tmpdir(), 'not-a-starter-')))).toBe(false);
  });
});

describe('a Liquid starter that ships no demo files (they are optional)', () => {
  it('creates the theme, with each template\'s demo store seeded from the bundled skeleton store and renamed', async () => {
    const template = liquidStarterProject();
    for (const path of ['demo.json', 'demos']) rmSync(join(template, path), { recursive: true, force: true });
    const { dir } = await scaffold({ template, name: 'Mọ́ Laundry', primary: 'laundry' });
    expect(json(dir, 'demo.json').profile.id).toBe('demo-mo-laundry');
    expect(json(dir, 'demos/foods.json').profile.id).toBe('demo-mo-laundry-foods');
    expect(readFileSync(join(dir, 'demo.json'), 'utf8')).not.toMatch(/\bbare\b/);
  });
});

describe('flags to tree', () => {
  it('writes the theme at the project root, with theme.config.json from the answers', async () => {
    const { dir } = await scaffold({ name: 'Mọ́ Laundry', primary: 'laundry', tags: 'minimal,warm' });
    const config = json(dir, 'theme.config.json');
    expect(config).toMatchObject({ name: 'Mọ́ Laundry', slug: 'mo-laundry', author: '', version: STARTING_VERSION, tags: ['minimal', 'warm'], rank: 0 });
    expect(config.description).toMatch(/^Replace before publishing\./);
    expect(config.default_demo).toMatchObject({ template: 'laundry', label: 'Laundry', for: ['laundry'] });
    expect(config.demos).toEqual([expect.objectContaining({ id: 'foods', template: 'foods', label: 'Foods', for: ['foods'] })]);
    expect(config.demos[0].description).toMatch(/^Replace before publishing\./);
    expect(existsSync(join(dir, 'theme'))).toBe(false);
    for (const path of ['layout/theme.liquid', 'templates/product.liquid', 'sections/header--default.liquid', 'assets/theme.css', 'locales/en.default.json', 'demo.json', 'demos/foods.json', 'AGENTS.md']) expect(existsSync(join(dir, path)), path).toBe(true);
  });

  it('names the theme everywhere: the root class, the CSS prefix, the demo stores and the schema', async () => {
    const { dir } = await scaffold({ name: 'Mọ́ Laundry' });
    expect(readFileSync(join(dir, 'layout/theme.liquid'), 'utf8')).toContain('class="theme-mo-laundry"');
    expect(readFileSync(join(dir, 'assets/theme.css'), 'utf8')).toMatch(/\.theme-mo-laundry \.ml-wrap/);
    expect(readFileSync(join(dir, 'sections/header--default.liquid'), 'utf8')).toContain('class="ml-header"');
    const info = json(dir, 'config/settings_schema.json').find((entry: { name: string }) => entry.name === 'theme_info');
    expect(info).toMatchObject({ theme_name: 'Mọ́ Laundry', theme_slug: 'mo-laundry' });
    expect(json(dir, 'demo.json').profile).toMatchObject({ id: 'demo-mo-laundry', slug: 'mo-laundry' });
    expect(json(dir, 'demos/foods.json').profile.id).toBe('demo-mo-laundry-foods');
    expect(json(dir, 'package.json').name).toBe('mo-laundry');
    // Everything of the theme is renamed: no skeleton token is left in its folders.
    for (const file of files(dir).filter((path) => /^(?:layout|templates|sections|snippets|assets|config|locales)\//.test(path))) {
      expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/(?<![\w-])bare(?![\w])/i);
    }
  });

  it("leaves the files that are not the theme's alone: the README and the contract keep the starter's own words", async () => {
    const { dir } = await scaffold();
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toContain('called bare here');
    expect(readFileSync(join(dir, 'docs/THEME.md'), 'utf8')).toContain('A theme called bare.');
    // The starter repository's own security policy is about the starter, so it is not copied into a theme.
    expect(existsSync(join(dir, 'SECURITY.md'))).toBe(false);
  });

  it("writes the version to both files, and removes the skeleton's screenshot and its upload record", async () => {
    const { dir } = await scaffold();
    expect(json(dir, 'theme.config.json').version).toBe(STARTING_VERSION);
    expect(json(dir, 'config/settings_schema.json').find((entry: { name: string }) => entry.name === 'theme_info').theme_version).toBe(STARTING_VERSION);
    expect(existsSync(join(dir, 'theme.jpg'))).toBe(false);
    expect(existsSync(join(dir, 'screenshots.json'))).toBe(false);
  });

  it('keeps the required pages and exactly the chosen optional ones in every demo store', async () => {
    const { dir } = await scaffold({ pages: 'contact' });
    for (const path of ['demo.json', 'demos/foods.json']) expect(Object.keys(json(dir, path).pages).sort(), path).toEqual(['about', 'contact', 'home', 'landing', 'sales', 'shop']);
  });

  it('keeps the chosen assistants only', async () => {
    const { dir } = await scaffold({ ai: 'gemini' });
    expect(existsSync(join(dir, 'GEMINI.md'))).toBe(true);
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
    expect(existsSync(join(dir, '.claude'))).toBe(false);
  });
});

describe('what comes out', () => {
  it('passes the check an upload gets with nothing to report, and reads as a registry entry', async () => {
    const project = (await scaffold({ name: 'Mọ́ Laundry' })).dir;
    // What `queek theme package` takes from the project: the theme's own paths, never the README, docs/ or the AI files.
    const dir = join(mkdtempSync(join(tmpdir(), 'create-liquid-upload-')), 'mo-laundry');
    for (const path of LIQUID_THEME_PATHS) if (existsSync(join(project, path))) cpSync(join(project, path), join(dir, path), { recursive: true });
    const { findings } = await checkUploadedTheme(dir);
    expect(findings.map((finding) => `${finding.severity} ${finding.rule} ${finding.where ?? ''}: ${finding.found}`)).toEqual([]);
    expect(rejects(findings)).toEqual([]);
    const { manifest } = readLiquidTheme(dir, 'mo-laundry');
    expect(manifest).toMatchObject({ slug: 'mo-laundry', name: 'Mọ́ Laundry', version: STARTING_VERSION, tags: ['minimal'], categories: ['laundry', 'foods'], rank: 0 });
  });

  it('tells the developer the two commands that exist for a Liquid theme, and no preview command', async () => {
    const { lines } = await scaffold({ pm: 'pnpm' });
    const out = lines.join('\n');
    expect(out).toContain('pnpm run check');
    expect(out).toContain('pnpm run package');
    expect(out).not.toMatch(/run dev/);
  });
});

describe('--dry-run', () => {
  it('lists the files of the theme at the root and writes nothing', async () => {
    const dir = target();
    const lines: string[] = [];
    await runCreate(flags(dir, { dryRun: true }), null, (line) => lines.push(line));
    expect(existsSync(dir)).toBe(false);
    const out = lines.join('\n');
    for (const path of ['theme.config.json', 'layout/theme.liquid', 'sections/cart-drawer.liquid', 'demos/foods.json']) expect(out, path).toContain(`  ${path}`);
    expect(out).not.toContain('  theme/');
    expect(out).not.toContain('theme.jpg');
  });
});
