import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { BINARY_ASSET, checkUploadedFiles, checkUploadedTheme, createCheckMemo, scopeOf, RULES, UPLOAD_RULES, type CheckMemo, type Finding, type Rule } from '../src/index.js';
import { loadUploadContext } from '../src/context.js';
import { markFirstParty } from '../src/liquid/first-party.js';
import { liquidPaths, scriptPaths } from '../src/liquid/source.js';

/**
 * The rule that makes the fast `theme dev` loop safe: the incremental check (file-scope rules on the changed files,
 * every theme-scope rule, the rest from a memo) returns exactly what the cold check returns, on the same tree.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'liquid-theme');
/** Queek's own Liquid themes live in the storefront repo; CI of this repo has none, so the fixture theme stands in there. */
const THEMES_DIR = process.env.QUEEK_THEMES_DIR ?? resolve(HERE, '../../../../../nextjs/queek_storefront/themes');
const REQUIRED = process.env.QUEEK_THEMES_REQUIRED === '1';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'incremental-'));
  made.push(dir);
  return dir;
};

// `_`-prefixed folders are templates (the starter): a skeleton with nothing to report cannot show incremental == cold is non-trivial.
const queekThemes: string[] = existsSync(THEMES_DIR)
  ? readdirSync(THEMES_DIR).filter((name) => !name.startsWith('_') && existsSync(join(THEMES_DIR, name, 'layout', 'theme.liquid'))).sort()
  : [];

// ---------------------------------------------------------------------------------------------------------------------
// every rule declares its scope

/** The ids of the rules that do not say what their findings are a function of. */
const undeclared = (rules: readonly Rule[]): string[] => rules.filter((rule) => rule.scope !== 'file' && rule.scope !== 'theme').map((rule) => rule.id);

describe('rule scope', () => {
  const registered = [...new Map([...RULES, ...UPLOAD_RULES].map((rule) => [rule.id, rule])).values()];

  it('is declared by every rule a check runs', () => {
    expect(registered.length).toBeGreaterThan(50);
    expect(undeclared(registered)).toEqual([]);
  });

  it('fails a rule that declares none, and runs it as a theme-scope rule', () => {
    const rule = { id: 'x/none', summary: 'no scope', kind: 'static', run: () => [] } as unknown as Rule;
    expect(undeclared([rule])).toEqual(['x/none']);
    expect(scopeOf(rule)).toBe('theme');
  });

  it('runs a file-scope rule that names no files as a theme-scope rule', () => {
    expect(scopeOf({ id: 'x/half', summary: '', kind: 'static', scope: 'file', run: () => [] })).toBe('theme');
  });

  it('gives a file-scope rule what it needs to run on one file, and a theme-scope rule nothing of the kind', () => {
    for (const rule of registered) {
      if (rule.scope === 'file') {
        expect(typeof rule.file?.accepts, rule.id).toBe('function');
        expect(typeof rule.file?.run, rule.id).toBe('function');
      } else {
        expect(rule.file, rule.id).toBeUndefined();
      }
    }
  });

  it('counts the file-scope and theme-scope rules of an upload check', () => {
    const liquid = UPLOAD_RULES.filter((rule) => rule.id.startsWith('liquid/'));
    const scopes = (rules: Rule[]): { file: string[]; theme: string[] } => ({
      file: rules.filter((rule) => rule.scope === 'file').map((rule) => rule.id),
      theme: rules.filter((rule) => rule.scope === 'theme').map((rule) => rule.id),
    });
    // Pinned so a rule that moves from `theme` to `file` (or back) is a decision, reviewed here.
    expect(scopes(liquid).file.sort()).toEqual([
      'liquid/syntax-error', 'liquid/unsupported-tag-filter', 'liquid/reserved-word', 'liquid/json-in-attribute', 'liquid/no-inline-script',
      'liquid/no-raw-text-in-foreign', 'liquid/reserved-attribute', 'liquid/island-known', 'liquid/island-placement', 'liquid/max-file-size',
      'liquid/nesting-depth', 'liquid/complexity', 'liquid/remote-asset', 'liquid/img-width-and-height', 'liquid/img-srcset', 'liquid/full-bleed-image-intent', 'liquid/style-vars',
      'liquid/no-framework-section', 'liquid/reserved-page-templates', 'liquid/page-kind-templates', 'liquid/js-boundary', 'liquid/cart-change-loop',
      'liquid/hardcoded-colour',
    ].sort());
    expect(scopes(liquid).theme.sort()).toEqual([
      'liquid/schema-valid', 'liquid/file-name', 'liquid/alternate-template-name', 'liquid/missing-snippet', 'liquid/missing-asset',
      'liquid/layout-single-root', 'liquid/announcement-class', 'liquid/product-marker', 'liquid/css-scoped', 'liquid/no-core-flow-styles',
      'liquid/logical-properties', 'liquid/asset-size', 'liquid/cart-uses-api',
    ].sort());
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// incremental == cold

/** The edits of a tree, undoable: what `theme dev` sees between two saves. */
class Edits {
  private readonly before = new Map<string, string | null>();

  constructor(readonly dir: string) {}

  private note(path: string): void {
    if (!this.before.has(path)) this.before.set(path, existsSync(join(this.dir, path)) ? readFileSync(join(this.dir, path), 'utf8') : null);
  }

  read(path: string): string {
    return readFileSync(join(this.dir, path), 'utf8');
  }

  write(path: string, text: string): void {
    this.note(path);
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    writeFileSync(join(this.dir, path), text);
  }

  edit(path: string, change: (text: string) => string): void {
    this.write(path, change(this.read(path)));
  }

  remove(path: string): void {
    this.note(path);
    rmSync(join(this.dir, path), { force: true });
  }

  changed(): string[] {
    return [...this.before.keys()];
  }

  revert(): string[] {
    const paths = this.changed();
    for (const [path, text] of this.before) {
      if (text === null) rmSync(join(this.dir, path), { force: true });
      else writeFileSync(join(this.dir, path), text);
    }
    this.before.clear();
    return paths;
  }
}

interface Mutation {
  name: string;
  /** Edits the tree; false when the theme has nothing to edit it with. */
  apply: (edits: Edits) => boolean | void;
  /** At most this many file-scope runs may be made, however many files the theme has (the edited files, times the rules that read them); none given when the edit changes what every file's findings are made under. */
  maxRuns?: number;
}

const firstOf = (dir: string, folder: string, extension: string): string | undefined => {
  try {
    return readdirSync(join(dir, folder)).filter((name) => name.endsWith(extension) && !name.startsWith('.')).sort()[0];
  } catch {
    return undefined;
  }
};
const section = (edits: Edits): string | undefined => {
  const name = firstOf(edits.dir, 'sections', '.liquid');
  return name && `sections/${name}`;
};

/** The file-scope rules that read one Liquid file: an edit to one Liquid file makes at most this many runs. */
const LIQUID_RUNS = UPLOAD_RULES.filter((rule) => scopeOf(rule) === 'file' && rule.file?.accepts('sections/x.liquid')).length;

const MUTATIONS: Mutation[] = [
  { name: 'a section gains an img with no size and an inline script', maxRuns: LIQUID_RUNS, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    edits.edit(path, (text) => `${text}\n<img src="a.png"><script>alert(1)</script>\n`);
  } },
  { name: 'a section stops parsing', maxRuns: LIQUID_RUNS, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    edits.edit(path, (text) => `${text}\n{% if never %}\n`);
  } },
  { name: 'a section renders a snippet that does not exist', maxRuns: LIQUID_RUNS, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    edits.edit(path, (text) => `${text}\n{% render 'zz-missing' %}\n`);
  } },
  { name: 'a section names an asset that does not exist', maxRuns: LIQUID_RUNS, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    edits.edit(path, (text) => `${text}\n<link rel="stylesheet" href="{{ 'zz-missing.css' | asset_url }}">\n`);
  } },
  { name: 'a snippet is deleted', maxRuns: 0, apply(edits) {
    const name = firstOf(edits.dir, 'snippets', '.liquid');
    if (!name) return false;
    edits.remove(`snippets/${name}`);
  } },
  { name: 'a snippet appears', maxRuns: LIQUID_RUNS, apply(edits) {
    edits.write('snippets/zz-new.liquid', '<p>{{ product.title }}</p>\n');
  } },
  { name: 'a blank line shifts every line of a section', maxRuns: LIQUID_RUNS, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    edits.edit(path, (text) => `\n${text}`);
  } },
  { name: 'a section is saved with the same bytes', maxRuns: 0, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    edits.edit(path, (text) => text);
  } },
  { name: 'a script reads cookies', maxRuns: 20, apply(edits) {
    const name = firstOf(edits.dir, 'assets', '.js');
    if (name) edits.edit(`assets/${name}`, (text) => `${text}\nconst c = document.cookie;\n`);
    else edits.write('assets/zz.js', 'const c = document.cookie;\n');
  } },
  // One run: `liquid/hardcoded-colour` reads the edited stylesheet; every other file-scope rule reads Liquid or scripts.
  { name: 'a stylesheet gains a rule outside the theme scope', maxRuns: 1, apply(edits) {
    const name = firstOf(edits.dir, 'assets', '.css');
    if (name) edits.edit(`assets/${name}`, (text) => `${text}\nbody { margin-left: 0; }\n`);
    else edits.write('assets/zz.css', 'body { margin-left: 0; }\n');
  } },
  { name: 'a stylesheet gains a hard-coded colour', maxRuns: 1, apply(edits) {
    const name = firstOf(edits.dir, 'assets', '.css');
    if (name) edits.edit(`assets/${name}`, (text) => `${text}\n.theme-x .zz { color: #C99068; }\n`);
    else edits.write('assets/zz.css', '.theme-x .zz { color: #C99068; }\n');
  } },
  { name: 'a section gains a hard-coded colour in a style attribute', maxRuns: LIQUID_RUNS, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    edits.edit(path, (text) => `${text}\n<p style="color: #C99068">x</p>\n`);
  } },
  { name: 'the theme slug changes', apply(edits) {
    edits.edit('config/settings_schema.json', (text) => text.replace(/("theme_slug"\s*:\s*")[^"]*(")/, '$1renamed-theme$2'));
  } },
  { name: 'the settings schema stops parsing', apply(edits) {
    edits.edit('config/settings_schema.json', (text) => `${text}\n}}`);
  } },
  { name: 'a reserved page template appears', maxRuns: LIQUID_RUNS, apply(edits) {
    edits.write('templates/page.returns.liquid', '<p>x</p>\n');
  } },
  { name: 'a section is renamed to a name no page uses', maxRuns: 2 * LIQUID_RUNS, apply(edits) {
    const path = section(edits);
    if (!path) return false;
    const text = edits.read(path);
    edits.remove(path);
    edits.write('sections/zzz-bad.liquid', text);
  } },
];

const key = (findings: Finding[]): string[] => findings.map((finding) => JSON.stringify(finding));

/** What `theme dev` does, on one theme: a cold check, then single-file edits each checked incrementally, then undone. */
async function parity(source: string, which: (index: number) => boolean): Promise<void> {
  const dir = join(scratch(), 'theme');
  cpSync(source, dir, { recursive: true });
  const edits = new Edits(dir);

  const baseline = await checkUploadedTheme(dir);
  expect(baseline.findings.length).toBeGreaterThan(0);

  // A fresh memo is a cold check, and fills the memo.
  const memo = createCheckMemo();
  const first = await checkUploadedFiles(dir, [], memo);
  expect(key(first.findings)).toEqual(key(baseline.findings));
  expect(first.fileRuns.reused).toBe(0);
  const files = first.fileRuns.made;
  expect(files).toBeGreaterThan(0);

  // Nothing changed: every file-scope result comes from the memo.
  const again = await checkUploadedFiles(dir, [], memo);
  expect(key(again.findings)).toEqual(key(baseline.findings));
  expect(again.fileRuns).toEqual({ made: 0, reused: files });

  for (const [index, mutation] of MUTATIONS.entries()) {
    if (!which(index)) continue;
    if (mutation.apply(edits) === false) continue;
    const changed = edits.changed();
    const cold = await checkUploadedTheme(dir);
    const incremental = await checkUploadedFiles(dir, changed, memo);
    expect(key(incremental.findings), `${mutation.name}: incremental == cold`).toEqual(key(cold.findings));
    expect(incremental.fileRuns.made, `${mutation.name}: file-scope runs made`).toBeLessThanOrEqual(mutation.maxRuns ?? Infinity);
    expect(incremental.fileRuns.made + incremental.fileRuns.reused, `${mutation.name}: every file-scope run accounted for`).toBeGreaterThan(0);

    // Undone, the memo gives the first check's findings back.
    const reverted = edits.revert();
    const back = await checkUploadedFiles(dir, reverted, memo);
    expect(key(back.findings), `${mutation.name}: undone`).toEqual(key(baseline.findings));
  }

  // A memo that went through JSON (a service that stores it between processes) holds no parse trees and still agrees.
  const stored = JSON.parse(JSON.stringify({ ...memo, parsed: undefined })) as CheckMemo;
  const path = section(edits);
  if (path) {
    edits.edit(path, (text) => `${text}\n<img src="b.png">\n`);
    const cold = await checkUploadedTheme(dir);
    const incremental = await checkUploadedFiles(dir, edits.changed(), stored);
    expect(key(incremental.findings), 'a stored memo: incremental == cold').toEqual(key(cold.findings));
    expect(incremental.fileRuns.made).toBeLessThanOrEqual(LIQUID_RUNS);
    edits.revert();
  }
}

describe('incremental == cold', () => {
  it('on the fixture theme, with every edit', async () => {
    await parity(FIXTURE, () => true);
  }, 120_000);

  if (queekThemes.length === 0) {
    it.runIf(REQUIRED)('finds the Queek themes', () => {
      throw new Error(`QUEEK_THEMES_REQUIRED=1 but no Liquid theme is under ${THEMES_DIR} (set QUEEK_THEMES_DIR)`);
    });
  }
  // Every theme takes half of the edits, alternating, so each edit is tried on half of the themes.
  queekThemes.forEach((name, index) => {
    it(`on Queek's ${name} theme`, async () => {
      await parity(join(THEMES_DIR, name), (edit) => (edit + index) % 2 === 0);
    }, 180_000);
  });
});

describe('the changed list is a hint', () => {
  const footer = 'sections/footer--minimal.liquid';

  it('is never what the findings depend on: an edit that is not listed is found, as in a cold check', async () => {
    const dir = join(scratch(), 'theme');
    cpSync(FIXTURE, dir, { recursive: true });
    const memo = createCheckMemo();
    await checkUploadedFiles(dir, [], memo);
    const edits = new Edits(dir);
    edits.edit(footer, (text) => `${text}\n<script>1</script>\n`);
    const cold = await checkUploadedTheme(dir);
    const unlisted = await checkUploadedFiles(dir, [], memo);
    expect(key(unlisted.findings)).toEqual(key(cold.findings));
    expect(unlisted.findings.some((finding) => finding.rule === 'liquid/no-inline-script')).toBe(true);
  });

  it('survives two runs sharing one memo with a wrong list each time', async () => {
    const dir = join(scratch(), 'theme');
    cpSync(FIXTURE, dir, { recursive: true });
    const memo = createCheckMemo();
    const baseline = await checkUploadedTheme(dir);
    await checkUploadedFiles(dir, [], memo);
    const edits = new Edits(dir);

    edits.edit(footer, (text) => `${text}\n<script>1</script>\n`);
    expect(key((await checkUploadedFiles(dir, ['snippets/card.liquid'], memo)).findings)).toEqual(key((await checkUploadedTheme(dir)).findings));

    edits.edit('snippets/card.liquid', (text) => `${text}\n<img src="z.png">\n`);
    edits.edit('assets/theme.js', (text) => `${text}\ndocument.cookie;\n`);
    expect(key((await checkUploadedFiles(dir, [footer], memo)).findings)).toEqual(key((await checkUploadedTheme(dir)).findings));

    edits.revert();
    expect(key((await checkUploadedFiles(dir, ['does/not/exist.liquid'], memo)).findings)).toEqual(key(baseline.findings));
  });
});

describe('a memo', () => {
  const version = (JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')) as { version: string }).version;

  it('made by another version of the package is discarded: its findings are not returned', async () => {
    const dir = join(scratch(), 'theme');
    cpSync(FIXTURE, dir, { recursive: true });
    const memo = createCheckMemo();
    await checkUploadedFiles(dir, [], memo);
    expect(memo.inputs).toContain(version);
    // As if an older release filled it with findings the current rules would not give.
    memo.inputs = memo.inputs.replace(version, '0.0.0');
    for (const kept of Object.values(memo.files)) for (const entry of Object.values(kept)) entry.findings = [{ rule: 'x/stale', severity: 'reject', theme: 'x', found: 'stale', fix: 'stale' }];
    const cold = await checkUploadedTheme(dir);
    const result = await checkUploadedFiles(dir, [], memo);
    expect(key(result.findings)).toEqual(key(cold.findings));
    expect(result.fileRuns.reused).toBe(0);
  });

  it('made for another rule set is discarded the same way', async () => {
    const dir = join(scratch(), 'theme');
    cpSync(FIXTURE, dir, { recursive: true });
    const memo = createCheckMemo();
    await checkUploadedFiles(dir, [], memo);
    const parts = memo.inputs.split('\0');
    parts[1] = 'another-rule-set';
    memo.inputs = parts.join('\0');
    expect((await checkUploadedFiles(dir, [], memo)).fileRuns.reused).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// the claims the incremental check rests on

/** One theme of each kind to prove the claims on: the fixture, and every Queek theme there is. */
const subjects: Array<[string, string]> = [['the fixture theme', FIXTURE], ...queekThemes.map((name): [string, string] => [`${name}`, join(THEMES_DIR, name)])];

describe('a file-scope rule reads one file', () => {
  it.each(subjects)('%s: each file checked alone, in a tree of its own, gets the findings it gets in its theme', async (_name, source_) => {
    const source = source_;
    const full = loadUploadContext(source);
    markFirstParty(full, false);
    const alone = join(scratch(), 'theme');
    mkdirSync(join(alone, 'config'), { recursive: true });
    cpSync(join(source, 'config', 'settings_schema.json'), join(alone, 'config', 'settings_schema.json'));
    const aloneContext = loadUploadContext(alone, { root: full.env.root });
    markFirstParty(aloneContext, false);
    // The slug is an input of the check (the memo is keyed by it), so the two trees name the same theme.
    aloneContext.slug = full.slug;

    const fileRules = UPLOAD_RULES.filter((rule) => scopeOf(rule) === 'file');
    const paths = [...liquidPaths(full), ...(liquidPaths(full).length > 0 ? scriptPaths(full) : [])];
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      mkdirSync(dirname(join(alone, path)), { recursive: true });
      cpSync(join(source, path), join(alone, path));
      for (const rule of fileRules) {
        if (!rule.file?.accepts(path)) continue;
        const text = readFileSync(join(source_, path), 'utf8');
        expect(key(rule.file.run(aloneContext, path, text)), `${rule.id} on ${path}`).toEqual(key(rule.file.run(full, path, text)));
      }
      rmSync(join(alone, path), { force: true });
    }
  }, 120_000);
});

describe('binary assets', () => {
  it.each(subjects)('%s: a tree whose images and fonts hold zeros of the same size checks the same', async (_name, source) => {
    const copy = join(scratch(), basename(source));
    cpSync(source, copy, { recursive: true });
    let blanked = 0;
    const visit = (folder: string): void => {
      for (const entry of readdirSync(folder)) {
        const path = join(folder, entry);
        if (statSync(path).isDirectory()) visit(path);
        else if (BINARY_ASSET.test(entry)) {
          writeFileSync(path, Buffer.alloc(statSync(path).size));
          blanked += 1;
        }
      }
    };
    visit(copy);
    const env = { root: 'theme/' };
    const real = await checkUploadedTheme(source, { env });
    const blank = await checkUploadedTheme(copy, { env });
    expect(key(blank.findings)).toEqual(key(real.findings));
    if (source !== FIXTURE) expect(blanked).toBeGreaterThan(0);
  }, 120_000);
});

describe('a stylesheet link to a file that is not CSS', () => {
  const LINK = `<link rel="stylesheet" href="{{ 'x.png' | asset_url }}">\n`;
  const UNSCOPED = 'body { color: red; }\n';

  async function tree(png: Buffer | string): Promise<string> {
    const dir = join(scratch(), 'theme');
    cpSync(FIXTURE, dir, { recursive: true });
    writeFileSync(join(dir, 'assets', 'x.png'), png);
    writeFileSync(join(dir, 'sections', 'header--minimal.liquid'), `${readFileSync(join(dir, 'sections', 'header--minimal.liquid'), 'utf8')}\n${LINK}`);
    return dir;
  }

  it('is reported as unreadable, whatever its bytes, so skipping the bytes of images changes nothing', async () => {
    const real = await tree(UNSCOPED);
    const blank = await tree(Buffer.alloc(UNSCOPED.length));
    const env = { root: 'theme/' };
    const cold = await checkUploadedTheme(real, { env });
    expect(cold.findings.some((finding) => finding.rule === 'liquid/css-scoped' && finding.found.includes('x.png'))).toBe(true);
    expect(cold.findings.some((finding) => finding.found.includes('not under'))).toBe(false);
    expect(key((await checkUploadedTheme(blank, { env })).findings)).toEqual(key(cold.findings));
    expect(key((await checkUploadedFiles(blank, [], createCheckMemo(), { env })).findings)).toEqual(key(cold.findings));
    expect(key((await checkUploadedFiles(real, [], createCheckMemo(), { env })).findings)).toEqual(key(cold.findings));
  });
});
