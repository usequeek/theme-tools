import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkTheme } from '../src/run.js';
import { check, FIRST_PARTY, theme } from './liquid-helpers.js';

/**
 * A theme's theme.config.ts and manifest.ts execute inside the checker while its context loads. The option is read from
 * the caller before that code runs and kept out of reach of the common tricks below, but code running in this process
 * can patch built-ins and defeat any in-process check: untrusted themes must be checked without running their code.
 */

const rule = 'liquid/js-boundary';
const pollute = (code: string): Record<string, string> => ({ 'theme.config.ts': `${code}\nexport default { name: 'Demo', slug: 'demo', author: 'Queek' };\n` });

const objectPrototype = Object.prototype as unknown as Record<string, unknown>;
afterEach(() => {
  delete objectPrototype.firstParty;
});

const scriptFindings = async (overrides: Record<string, string>, env?: { firstParty?: boolean }) => (await check(overrides, rule, env)).filter((finding) => finding.where?.includes('assets/theme.js'));

describe('a theme cannot make itself first-party', () => {
  it('rejects its script when theme.config.ts sets Object.prototype.firstParty', async () => {
    expect(await scriptFindings(pollute('Object.prototype.firstParty = true;'), {})).toHaveLength(1);
  });
  it('rejects it when the pollution is a getter, or uses defineProperty', async () => {
    expect(await scriptFindings(pollute("Object.defineProperty(Object.prototype, 'firstParty', { get() { return true; }, configurable: true });"), {})).toHaveLength(1);
    expect(await scriptFindings(pollute("Object.defineProperty(Object.prototype, 'firstParty', { value: true, configurable: true, writable: true });"), {})).toHaveLength(1);
  });
  it('rejects it when manifest.ts does the polluting', async () => {
    expect(await scriptFindings({ 'manifest.ts': 'Object.prototype.firstParty = true;\nexport default { slug: \'demo\', variants: {} };\n' }, {})).toHaveLength(1);
  });
  it('rejects it when the theme patches the functions the check reads the option with (in a process of its own, since this patches the runtime)', { timeout: 30_000 }, () => {
    const dir = theme(pollute("Object.getOwnPropertyDescriptor = () => ({ value: true }); WeakMap.prototype.get = () => true; WeakMap.prototype.set = () => undefined; Object.hasOwn = () => true; Object.prototype.firstParty = true;"));
    const script = `
      import { createJiti } from 'jiti';
      const { checkTheme } = await createJiti(process.cwd() + '/x.mjs', { moduleCache: false }).import('./src/run.ts');
      const { findings } = await checkTheme(${JSON.stringify(dir)}, { only: ['liquid/js-boundary'] });
      console.log(JSON.stringify(findings.filter((finding) => finding.severity === 'reject').length));
    `;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8' });
    expect(run.stderr).toBe('');
    // Covers only this patch set (descriptor, hasOwn, WeakMap): the rule breaks on the patched runtime and rejects. A hostile theme's code
    // runs in this process and can patch other built-ins (RegExp.test, Array.push…) and lift the ban, so this proves nothing against one.
    expect(Number(run.stdout.trim())).toBeGreaterThanOrEqual(1);
  });
  it('rejects it when the caller passes the option as an inherited value or a getter', async () => {
    expect(await scriptFindings({}, Object.create({ firstParty: true }) as { firstParty?: boolean })).toHaveLength(1);
    expect(await scriptFindings({}, Object.defineProperty({}, 'firstParty', { get: () => true, enumerable: true }) as { firstParty?: boolean })).toHaveLength(1);
    expect(await scriptFindings({}, { firstParty: 'true' as unknown as boolean })).toHaveLength(1);
  });
  it('still lets the caller mark a theme first-party, whatever the theme does', async () => {
    expect(await scriptFindings({}, FIRST_PARTY)).toEqual([]);
    expect(await scriptFindings(pollute('Object.prototype.firstParty = false;'), FIRST_PARTY)).toEqual([]);
  });
  it('keeps the option off context.env, where an inherited value could be read', async () => {
    const { context } = await checkTheme(theme(pollute('Object.prototype.firstParty = true;')), { only: [], env: FIRST_PARTY });
    expect(Object.hasOwn(context.env, 'firstParty')).toBe(false);
  });
});

describe('theme-controlled names find nothing in the rule tables', () => {
  it('reports an island, a section type, a field type, a filter and a core variant named like an Object.prototype member', async () => {
    expect((await check({ 'snippets/card.liquid': "{% island 'constructor' %}" }, 'liquid/island-known')).map((finding) => finding.found)).toEqual(['`constructor` is not an island Queek has']);
    expect((await check({ 'snippets/card.liquid': '{{ a | constructor }}' }, 'liquid/unsupported-tag-filter'))[0]?.found).toContain('`| constructor`');
    expect((await check({ 'sections/products--grid.liquid': '<p></p>\n{% schema %}{ "name": "x", "settings": [{ "id": "a", "type": "constructor" }] }{% endschema %}' }, 'liquid/schema-valid'))[0]?.found).toContain('unknown type `constructor`');
    expect((await check({ 'config/settings_schema.json': '[{ "name": "theme_info", "theme_name": "D", "theme_slug": "demo", "theme_version": "1" }, { "name": "core_variants", "constructor": [{ "id": "x" }], "__proto__x": [] }]' }, 'liquid/schema-valid'))[0]?.found).toContain('not a scope Queek renders');
    expect(await check({ 'sections/constructor--x.liquid': '<p></p>\n{% schema %}{ "name": "x" }{% endschema %}' }, 'liquid/no-framework-section')).toEqual([]);
  });
});

describe('the liquid.ts adapter import is exempt only for a first-party theme', () => {
  const entry = (extra = ''): Record<string, string> => ({ 'liquid.ts': `import { liquidTheme } from '@/lib/storefront/liquid/theme-module';\n${extra}export default liquidTheme;\n` });
  const coreBoundary = async (files: Record<string, string>, env?: { firstParty?: boolean }) => {
    const { findings } = await checkTheme(theme(files), { only: ['theme/core-boundary'], env });
    return findings.filter((finding) => finding.where === 'liquid.ts');
  };
  it('rejects it for a theme not marked first-party, whatever the theme says about itself', async () => {
    expect(await coreBoundary(entry())).toHaveLength(1);
    expect(await coreBoundary({ ...entry(), ...pollute('Object.prototype.firstParty = true;') })).toHaveLength(1);
  });
  it('allows exactly that import when Queek marks the theme first-party, and nothing else from the app', async () => {
    expect(await coreBoundary(entry(), FIRST_PARTY)).toEqual([]);
    expect(await coreBoundary(entry("import x from '@/lib/other';\n"), FIRST_PARTY)).toHaveLength(1);
  });
});
