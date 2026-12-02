import { createHash } from 'node:crypto';
import { createWriteStream, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { Flags } from '@oclif/core';
import {
  applyProjectConfig,
  checkTheme,
  CONFIG_FILE_NAME,
  loadProjectConfig,
  summarize,
  type CheckResult,
} from '@usequeek/theme-check';
import yazl from 'yazl';
import { BaseCommand } from '../lib/base-command.js';
import { liquidProjectDir, packageAndCheck } from '../lib/liquid-check.js';
import { writeLiquidZip } from '../lib/liquid-package.js';
import { resolveProject, type Project } from '../lib/project.js';
import { resolveCommandVocabulary, vocabularyFlags } from '../lib/vocabulary.js';

const SKIP = new Set(['node_modules', '.queek', '.next', '.git', '.DS_Store']);

function filesOf(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name) || entry.name.endsWith('.zip')) return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? filesOf(full) : [full];
  });
}

/** What `package --json` prints: the zip and the check counts. */
export interface PackageReport {
  theme: string;
  /** The zip, relative to where the command ran. */
  file: string;
  bytes: number;
  sha256: string;
  errors: number;
  warnings: number;
  /** A Liquid theme only: `path → sha256` of every file in the zip. */
  files?: Record<string, string>;
}

export default class Package extends BaseCommand {
  static override summary = 'Zip your theme for submission.';

  static override description = 'Writes <slug>.zip, the upload Queek checks and stores. A Liquid theme is packaged by the one Queek packager (its stylesheet and script bundled, fonts named by sha256) and checked on the packaged files; a React theme zips its theme folder (never node_modules, .queek or .git). It tells you if errors would block the submission.';

  static override examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --output dist/my-theme.zip'];

  static override flags = {
    path: Flags.string({ summary: 'The theme project (or its theme folder).', default: '.', env: 'QUEEK_THEME_PATH' }),
    output: Flags.string({ summary: 'Where to write the zip. Defaults to <slug>.zip in the project.' }),
    ...vocabularyFlags,
  };

  async run(): Promise<PackageReport | void> {
    const { flags } = await this.parse(Package);
    this.setVerbose(flags.verbose as boolean | undefined);

    const liquidDir = liquidProjectDir(flags.path);
    if (liquidDir !== null) return this.packageLiquid(liquidDir, flags);

    let project: Project;
    let result: CheckResult;
    try {
      project = resolveProject(flags.path);
      const vocabulary = await resolveCommandVocabulary(flags, (line) => this.logToStderr(line));
      result = await checkTheme(project.themeDir, { vocabulary });
    } catch (error) {
      this.error((error as Error).message, { exit: 2 });
    }
    this.debug(`project root: ${project.root}`);
    this.debug(`theme dir: ${project.themeDir}`);
    this.debug(`vocabulary: ${result.vocabulary.source} ${result.vocabulary.version}`);

    try {
      const config = loadProjectConfig(project.root);
      if (config) {
        result = { ...result, findings: applyProjectConfig(result.findings, config) };
        this.debug(`config: ${config.path} (${Object.keys(config.rules).length} rules, ${config.ignore.length} ignore patterns)`);
      } else {
        this.debug(`config: no ${CONFIG_FILE_NAME}`);
      }
    } catch (error) {
      this.error((error as Error).message, { exit: 2 });
    }

    const out = resolve(flags.output ?? join(project.root, `${result.context.slug}.zip`));
    const files = filesOf(project.themeDir);
    const zip = new yazl.ZipFile();
    for (const file of files) zip.addFile(file, `theme/${relative(project.themeDir, file).replace(/\\/g, '/')}`);
    zip.end();
    await new Promise<void>((done, fail) => {
      zip.outputStream.pipe(createWriteStream(out)).on('close', done).on('error', fail);
    });
    this.debug(`zip entries: ${files.length}`);

    const report: PackageReport = {
      theme: result.context.slug,
      file: relative(process.cwd(), out) || out,
      bytes: statSync(out).size,
      sha256: createHash('sha256').update(readFileSync(out)).digest('hex'),
      ...summarize(result.findings),
    };

    if ((flags as { json?: boolean }).json) return report;

    this.log(`Packaged ${result.context.slug} → ${report.file}`);
    if (report.errors > 0) this.warn(`${report.errors} error(s) will block this submission — run \`queek theme check\` to see them.`);
  }

  /** A Liquid theme: the packaged tree is checked, then zipped from the same bytes (no directory entries, one fixed timestamp). */
  private async packageLiquid(themeDir: string, flags: { output?: string; json?: boolean }): Promise<PackageReport | void> {
    const work = mkdtempSync(join(tmpdir(), 'queek-theme-package-'));
    try {
      const { packaged, result } = await packageAndCheck({ themeDir, outDir: join(work, 'package') });
      const out = resolve(flags.output ?? join(themeDir, `${packaged.slug}.zip`));
      await writeLiquidZip(packaged.contents, out);
      this.debug(`zip entries: ${packaged.files} (${packaged.rebuilt.css ? 'css built' : 'css reused'}, ${packaged.rebuilt.js ? 'js built' : 'js reused'})`);

      const report: PackageReport = {
        theme: packaged.slug,
        file: relative(process.cwd(), out) || out,
        bytes: statSync(out).size,
        sha256: createHash('sha256').update(readFileSync(out)).digest('hex'),
        ...summarize(result.findings),
        files: packaged.map,
      };
      if (flags.json) return report;

      this.log(`Packaged ${packaged.slug} ${packaged.version} → ${report.file}`);
      if (report.errors > 0) this.warn(`${report.errors} error(s) will block this submission — run \`queek theme check\` to see them.`);
    } catch (error) {
      this.error((error as Error).message, { exit: 2 });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}
