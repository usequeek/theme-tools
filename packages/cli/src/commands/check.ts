import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Flags } from '@oclif/core';
import {
  applyProjectConfig,
  checkTheme,
  CONFIG_FILE_NAME,
  formatGithubActions,
  formatJson,
  formatStylish,
  jsonReport,
  levelOf,
  loadProjectConfig,
  renderInitConfig,
  summarize,
  type CheckResult,
} from '@usequeek/theme-check';
import { BaseCommand } from '../lib/base-command.js';
import { liquidProjectDir, packageAndCheck } from '../lib/liquid-check.js';
import { resolveProject, type Project } from '../lib/project.js';
import { resolveCommandVocabulary, vocabularyFlags } from '../lib/vocabulary.js';

interface CheckFlags {
  path: string;
  init: boolean;
  vocabulary?: string;
  offline?: boolean;
}
interface Checked {
  result: CheckResult;
  timings: Array<[string, number]>;
}
interface Initialised {
  initialised: string;
}

export default class Check extends BaseCommand {
  static override summary = 'Check your theme against the Queek theme contract.';

  static override description = `Runs the same rules Queek runs when you submit, except the few that need Queek's side (they are listed at the end of the report). Errors block submission; warnings are advice. A Liquid theme is packaged first and the packaged files are checked with the same rules and the same settings read Queek runs on your upload. A pass here is not a promise: Queek also compares the upload's slug and version with the record it holds for it, runs its own pinned version of the rules, and lifts the browser-script ban for themes Queek itself publishes.

Exit codes: 0 when nothing is at or above the fail level (errors by default, or warnings too with --fail-level warning); 1 when something is; 2 when the check could not run (bad path, bad flag, unreadable config).

With --init, writes a starter ${CONFIG_FILE_NAME} in the project instead of checking.`;

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --format json > report.json',
    '<%= config.bin %> <%= command.id %> --format github-actions   # annotations on a pull request',
    '<%= config.bin %> <%= command.id %> --init   # starter .queek-theme.yml',
  ];

  static override flags = {
    path: Flags.string({ summary: 'The theme project (or its theme folder).', default: '.', env: 'QUEEK_THEME_PATH' }),
    format: Flags.string({ summary: 'Output format.', options: ['stylish', 'json', 'github-actions'], default: 'stylish', env: 'QUEEK_THEME_FORMAT' }),
    'fail-level': Flags.string({ summary: 'Lowest level that makes the command exit 1.', options: ['error', 'warning'], default: 'error' }),
    quiet: Flags.boolean({ summary: 'Report errors only.', default: false }),
    init: Flags.boolean({ summary: `Write a starter ${CONFIG_FILE_NAME} in the project and exit.`, default: false }),
    ...vocabularyFlags,
  };

  async run(): Promise<Record<string, unknown> | void> {
    const { flags } = await this.parse(Check);
    this.setVerbose(flags.verbose as boolean | undefined);

    const liquidDir = liquidProjectDir(flags.path);
    const checked = liquidDir === null ? await this.checkReactTheme(flags) : await this.checkLiquidTheme(liquidDir, flags);
    if ('initialised' in checked) {
      if ((flags as { json?: boolean }).json) return { file: relative(process.cwd(), checked.initialised) };
      this.log(`Wrote ${checked.initialised}`);
      return;
    }
    let result = checked.result;

    if (flags.quiet) result = { ...result, findings: result.findings.filter((finding) => levelOf(finding) === 'error') };

    for (const [rule, ms] of checked.timings) this.debug(`rule ${rule}: ${ms}ms`);

    const { errors, warnings } = summarize(result.findings);
    const failed = errors > 0 || (flags['fail-level'] === 'warning' && warnings > 0);

    if ((flags as { json?: boolean }).json) {
      // `this.exit(1)` throws before oclif prints the return value, so set
      // the code directly and return the report for `--json` to print.
      if (failed) process.exitCode = 1;
      return jsonReport(result) as unknown as Record<string, unknown>;
    }

    const color = process.stdout.isTTY === true && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
    const output = flags.format === 'json' ? formatJson(result) : flags.format === 'github-actions' ? formatGithubActions(result) : formatStylish(result, { color });
    if (output) this.log(output);
    // The command's send-off, not the library's format: the stylish report
    // for people ends with the guides link (never the machine formats).
    if (flags.format === 'stylish') this.log('Guides: https://docs.usequeek.com/docs/themes/checks');

    // process.exitCode, not this.exit(1): oclif's error path calls
    // process.exit without flushing, which truncates piped reports past ~8K
    // (spawnSync callers then JSON.parse a cut string). Returning lets node
    // flush stdout on natural exit — the --json flag above does the same.
    if (failed) process.exitCode = 1;
  }

  /** A React theme: the repo-mode check on its source, `.queek-theme.yml` applied (or `--init` writes it). */
  private async checkReactTheme(flags: CheckFlags): Promise<Checked | Initialised> {
    let project: Project;
    try {
      project = resolveProject(flags.path);
    } catch (error) {
      this.error((error as Error).message, { exit: 2 });
    }
    this.debug(`project root: ${project.root}`);
    this.debug(`theme dir: ${project.themeDir}`);

    if (flags.init) {
      const target = join(project.root, CONFIG_FILE_NAME);
      if (existsSync(target)) {
        this.error(`${CONFIG_FILE_NAME} already exists at ${target}; leaving it unchanged.`, { exit: 2 });
      }
      writeFileSync(target, renderInitConfig());
      return { initialised: target };
    }

    const timings: Array<[string, number]> = [];
    let result: CheckResult;
    try {
      const vocabulary = await resolveCommandVocabulary(flags, (line) => this.logToStderr(line));
      result = await checkTheme(project.themeDir, { vocabulary, profile: (rule, ms) => timings.push([rule, ms]) });
    } catch (error) {
      this.error((error as Error).message, { exit: 2 });
    }

    this.debug(`vocabulary: ${result.vocabulary.source} ${result.vocabulary.version}`);

    try {
      const config = loadProjectConfig(project.root);
      if (config) {
        result = { ...result, findings: applyProjectConfig(result.findings, config) };
        const rules = Object.keys(config.rules).length;
        process.stderr.write(`Using ${CONFIG_FILE_NAME} (${rules} rule${rules === 1 ? '' : 's'} changed, ${config.ignore.length} ignore pattern${config.ignore.length === 1 ? '' : 's'}).\n`);
        this.debug(`config: ${config.path} (${rules} rules, ${config.ignore.length} ignore patterns)`);
      } else {
        this.debug(`config: no ${CONFIG_FILE_NAME}`);
      }
    } catch (error) {
      this.error((error as Error).message, { exit: 2 });
    }

    return { result, timings };
  }

  /**
   * A Liquid theme: package it, then run the check Queek's check service runs on the packaged files
   * (`packageAndCheck` lists where the service still differs). No `.queek-theme.yml`: the service applies none.
   */
  private async checkLiquidTheme(themeDir: string, flags: CheckFlags): Promise<Checked | Initialised> {
    if (flags.init) this.error(`${CONFIG_FILE_NAME} is not read for a Liquid theme: the check is the one Queek runs on your upload, with its own levels.`, { exit: 2 });
    this.debug(`liquid theme: ${themeDir}`);
    const work = mkdtempSync(join(tmpdir(), 'queek-theme-check-'));
    try {
      const { packaged, result } = await packageAndCheck({ themeDir, outDir: join(work, 'package') });
      this.debug(`packaged ${packaged.files} files, ${packaged.bytes} bytes`);
      return { result, timings: [] };
    } catch (error) {
      this.error((error as Error).message, { exit: 2 });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}
