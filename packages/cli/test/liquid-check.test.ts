import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { checkUploadedTheme, rejects } from '@usequeek/theme-check';
import { describe, expect, it } from 'vitest';
import { liquidProjectDir, packageAndCheck, registryFinding } from '../src/lib/liquid-check.js';
import { scratch } from './liquid-package-helpers.js';

/**
 * `queek theme check` on a Liquid theme runs the check Queek's service runs on an upload (`checkUploadedTheme`), on the
 * packaged files. The CLI is run as a user runs it, `pnpm build` first (as in cli.test.ts).
 */

const BIN = resolve(import.meta.dirname, '../bin/run.js');
const CLEAN = resolve(import.meta.dirname, '../../theme-check/test/fixtures/liquid-theme');
const TWIN = { name: 'Demo', slug: 'demo', author: 'Outside Studio', version: '1.0.0' };

/** The theme-check fixture as an outside developer holds it: a JSON twin, and no browser script unless asked. */
function project(script = false): string {
  const dir = join(scratch(), 'demo');
  cpSync(CLEAN, dir, { recursive: true });
  rmSync(join(dir, 'theme.config.ts'));
  if (!script) rmSync(join(dir, 'assets', 'theme.js'));
  writeFileSync(join(dir, 'theme.config.json'), JSON.stringify(TWIN));
  return dir;
}

const filesOf = (dir: string, base = dir): string[] =>
  readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? filesOf(join(dir, name), base) : [relative(base, join(dir, name)).replace(/\\/g, '/')])).sort();

function cli(cwd: string, ...args: string[]) {
  const env = { ...process.env, NO_COLOR: '1', QUEEK_SKIP_NEW_VERSION_CHECK: 'true' };
  return spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env });
}

describe('packageAndCheck', () => {
  it('finds nothing to reject in a clean theme, and its findings are checkUploadedTheme on the files it packaged', async () => {
    const { packaged, result } = await packageAndCheck({ themeDir: project(), outDir: join(scratch(), 'out') });
    expect(rejects(result.findings)).toEqual([]);
    expect(filesOf(packaged.dir)).toEqual(Object.keys(packaged.map));
    // The check service unpacks the zip into an empty folder and runs exactly this call.
    const served = join(scratch(), 'served');
    for (const [path, bytes] of packaged.contents) {
      expect(readFileSync(join(packaged.dir, path)).equals(bytes), path).toBe(true);
      mkdirSync(dirname(join(served, path)), { recursive: true });
      writeFileSync(join(served, path), bytes);
    }
    const server = await checkUploadedTheme(served, { env: { root: '' } });
    expect(result.findings).toEqual(server.findings);
    expect(result.context.slug).toBe('demo');
  });

  it('rejects what the service rejects: an outside theme ships no browser script', async () => {
    const { result } = await packageAndCheck({ themeDir: project(true), outDir: join(scratch(), 'out') });
    const script = rejects(result.findings).filter((finding) => finding.rule === 'liquid/js-boundary');
    expect(script.length).toBeGreaterThan(0);
    expect(script[0].found).toMatch(/ships no browser script/);
  });

  it('checks the packaged files, not the source: a file the package leaves out is not checked', async () => {
    const themeDir = project();
    writeFileSync(join(themeDir, 'notes.liquid'), '{% if %}');
    const { packaged, result } = await packageAndCheck({ themeDir, outDir: join(scratch(), 'out') });
    expect(Object.keys(packaged.map)).not.toContain('notes.liquid');
    expect(rejects(result.findings)).toEqual([]);
  });

  it('reads the registry entry as the service does, after the rules pass: a variant section with no schema is a finding', async () => {
    const themeDir = project();
    const clean = await packageAndCheck({ themeDir, outDir: join(scratch(), 'out') });
    expect(clean.result.findings.filter((finding) => finding.rule === 'upload/registry')).toEqual([]);
    expect(registryFinding(clean.packaged.dir, 'demo')).toBeNull();

    writeFileSync(join(themeDir, 'sections', 'content--plain.liquid'), '<div>no schema</div>\n');
    const broken = await packageAndCheck({ themeDir, outDir: join(scratch(), 'out') });
    const finding = registryFinding(broken.packaged.dir, 'demo');
    expect(finding).toMatchObject({ rule: 'upload/registry', severity: 'reject' });
    expect(finding?.found).toContain("the theme's settings could not be read: demo: sections/content--plain.liquid has no {% schema %}");
    // The read runs once the rules pass (as on the service); when a rule already rejects, that is the answer.
    const others = rejects(broken.result.findings).filter((item) => item.rule !== 'upload/registry');
    if (others.length === 0) expect(broken.result.findings.map((item) => item.rule)).toContain('upload/registry');
  });

  it('keeps a /*! hardcoded-colour marker through packaging: the check on the packaged sheet warns only the unmarked colour', async () => {
    const dir = project();
    writeFileSync(join(dir, 'assets', 'theme.css'), `${readFileSync(join(dir, 'assets', 'theme.css'), 'utf8')}
/*! hardcoded-colour: intentional - backdrop behind a photograph */
.theme-demo .demo-photo {
  background: #14110F;
  border-color: #9B6D4A;
}
.theme-demo .demo-sale { color: #D43F1F; }
`);
    const { result } = await packageAndCheck({ themeDir: dir, outDir: join(scratch(), 'out') });
    const colours = result.findings.filter((finding) => finding.rule === 'liquid/hardcoded-colour');
    // One line, the minifier's spelling: the marked rule's two colours are not reported, the sale red is.
    expect(colours.map((finding) => [finding.where, finding.found])).toEqual([['assets/theme.css:1', '`color: #d43f1f` is a colour the merchant cannot change']]);
  });

  it('tells a Liquid project from a React one, and from a repo theme with a Liquid build beside its manifest.ts', () => {
    expect(liquidProjectDir(project())).not.toBeNull();
    const hybrid = project();
    writeFileSync(join(hybrid, 'manifest.ts'), 'export default {};\n');
    expect(liquidProjectDir(hybrid)).toBeNull();
    expect(liquidProjectDir(resolve(import.meta.dirname, '../../../fixtures/starter'))).toBeNull();
  });
});

describe('queek theme check / package on a Liquid theme', () => {
  it('check exits 0 on a clean theme and prints the JSON report', () => {
    const { status, stdout, stderr } = cli(project(), 'theme', 'check', '--format', 'json');
    expect(stderr).not.toMatch(/Error/);
    expect(status).toBe(0);
    const report = JSON.parse(stdout) as { theme: string; findings: Array<{ level: string }> };
    expect(report.theme).toBe('demo');
    expect(report.findings.filter((finding) => finding.level === 'error')).toEqual([]);
  });

  it('check exits 1 on a theme the service would reject, naming the rule', () => {
    const { status, stdout } = cli(project(true), 'theme', 'check', '--format', 'json');
    expect(status).toBe(1);
    expect(stdout).toContain('liquid/js-boundary');
  });

  it('check exits 2 when the package cannot be made', () => {
    const dir = project();
    writeFileSync(join(dir, 'theme.config.json'), JSON.stringify({ ...TWIN, version: '9.9.9' }));
    const { status, stderr } = cli(dir, 'theme', 'check');
    expect(status).toBe(2);
    expect(stderr).toContain('is not theme_info.theme_version');
  });

  it('package writes <slug>.zip and --json lists the path → sha256 map of its files', () => {
    const dir = project();
    const { status, stdout, stderr } = cli(dir, 'theme', 'package', '--json');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const report = JSON.parse(stdout) as { theme: string; file: string; errors: number; files: Record<string, string> };
    expect(report).toMatchObject({ theme: 'demo', file: 'demo.zip', errors: 0 });
    expect(Object.keys(report.files)).toContain('theme.config.json');
    expect(Object.keys(report.files)).toContain('assets/theme.css');
    expect(statSync(join(dir, 'demo.zip')).size).toBeGreaterThan(0);
  });
});
