import { loadContext, loadUploadContext } from './context.js';
import { firstPartyOption, markFirstParty } from './liquid/first-party.js';
import { ANALYSIS_RULES } from './rules/analysis.js';
import { LIQUID_RULES } from './rules/liquid.js';
import { localeFileParityRule, localeKeyNamingRule } from './rules/locale-strings.js';
import { STATIC_RULES } from './rules/static.js';
import { uploadFilesRule, uploadProblems } from './rules/upload.js';
import type { CheckEnv, Finding, Rule, RuleScope, ThemeContext } from './types.js';
import { bundledVocabularyView, vocabularyViewOf } from './utils/business-vocabulary.js';
import type { BusinessVocabularyData, VocabularySource } from './vocabulary.js';

/** Every rule that runs on a developer's machine, in the order they report. */
export const RULES: Rule[] = [...STATIC_RULES, ...ANALYSIS_RULES, ...LIQUID_RULES];

/**
 * Checks that only Queek can run, when a theme is submitted: they need Queek's
 * other themes, a server render, or Queek's storage. Listed so a clean local
 * run never reads as "nothing else can fail".
 */
export const AT_SUBMISSION: ReadonlyArray<{ id: string; summary: string }> = [
  { id: 'theme/divergence', summary: 'the design is its own, not a copy of an existing Queek theme' },
  { id: 'theme/renders', summary: 'every declared variant renders visible content with sample data' },
  { id: 'theme/price-range-signal', summary: 'a product priced as a range shows "From", not its floor as the price' },
  { id: 'theme/demo-art-hosting', summary: 'demo images are moved onto Queek’s CDN (done for you)' },
  { id: 'theme/template-screenshot', summary: 'template screenshots are uploaded (done for you)' },
];

/** The vocabulary a check runs against: resolved data plus where it came from (for `check --json`). */
export interface CheckVocabulary {
  data: BusinessVocabularyData;
  /** Where the data came from. Defaults to bundled for bundled data, else file. */
  source?: VocabularySource;
}

export interface CheckOptions {
  /** Override how findings name files and where they link (see CheckEnv). */
  env?: Partial<CheckEnv>;
  /** Run only these rule ids. */
  only?: string[];
  /** The vocabulary the rules read from the context. Default: the bundled snapshot, so existing callers keep working. */
  vocabulary?: CheckVocabulary;
  /** Called with each rule's elapsed milliseconds (used for `--verbose` per-rule timing). */
  profile?: (ruleId: string, ms: number) => void;
}

export interface CheckResult {
  context: ThemeContext;
  findings: Finding[];
  vocabulary: { source: VocabularySource; version: string };
}

/**
 * Every finding for the theme in `themeDir`. No `reject` finding means it will pass these checks on submission.
 * This loads the theme's `theme.config.ts` and `manifest.ts` in this process, so it is only for Queek's own repo
 * themes and a developer's own machine: an uploaded theme is checked with `checkUploadedTheme`.
 */
export async function checkTheme(themeDir: string, options: CheckOptions = {}): Promise<CheckResult> {
  // Before any theme code runs: loading the context executes the theme's own TypeScript in this process.
  const firstParty = firstPartyOption(options.env);
  const { firstParty: _option, ...env } = { ...options.env };
  const context = await loadContext(themeDir, env);
  markFirstParty(context, firstParty);
  return runRules(context, RULES, options);
}

/**
 * The rules an uploaded theme is checked against: what it may hold, every `liquid/*` rule, and the locale rules that
 * read only its JSON. None of them imports a module; the React-theme rules (which read `manifest.ts`, `index.ts` or
 * the kit) are not among them.
 */
export const UPLOAD_RULES: Rule[] = [uploadFilesRule, ...LIQUID_RULES, localeKeyNamingRule, localeFileParityRule];

/** The options of an upload check: as `checkTheme`'s, but an upload is never first-party. */
export type UploadCheckOptions = Omit<CheckOptions, 'env'> & { env?: Partial<Omit<CheckEnv, 'firstParty'>> };

/**
 * Every finding for an uploaded theme (G8), checked from its files and its JSON twin (`theme.config.json`) with none
 * of its code executed, so code in the upload cannot patch a built-in a rule relies on. The theme is always an
 * outside theme: a `firstParty` in `env` is ignored. When the tree is unsafe to read (a link, a special file, past
 * the size limits) only `upload/files` runs. Run it in a process of its own with no secrets or network: the check
 * reads untrusted files.
 */
export async function checkUploadedTheme(themeDir: string, options: UploadCheckOptions = {}): Promise<CheckResult> {
  const { context, rules } = uploadCheck(themeDir, options);
  return runRules(context, rules, options);
}

/** The context of an uploaded theme, and the rules it is checked against: only `upload/files` when the tree is unsafe to read. */
export function uploadCheck(themeDir: string, options: UploadCheckOptions): { context: ThemeContext; rules: Rule[] } {
  const { firstParty: _ignored, ...env } = { ...(options.env as Partial<CheckEnv> | undefined) };
  const context = loadUploadContext(themeDir, env);
  markFirstParty(context, false);
  const unsafe = uploadProblems(context).some((problem) => problem.unsafe);
  return { context, rules: unsafe ? [uploadFilesRule] : UPLOAD_RULES };
}

/** The findings of one rule on a context; `runRules` takes another to run some rules differently (the incremental check). */
export type RuleRunner = (rule: Rule, context: ThemeContext) => Finding[] | Promise<Finding[]>;

/** What a rule's findings are a function of. A rule that does not say is `theme`: it runs again on every check. */
export const scopeOf = (rule: Rule): RuleScope => (rule.scope === 'file' && rule.file ? 'file' : 'theme');

export async function runRules(context: ThemeContext, all: Rule[], options: Omit<CheckOptions, 'env'>, runner: RuleRunner = (rule, ctx) => rule.run(ctx)): Promise<CheckResult> {
  const view = options.vocabulary
    ? vocabularyViewOf(options.vocabulary.data)
    : bundledVocabularyView;
  const source: VocabularySource =
    options.vocabulary?.source ?? (options.vocabulary ? 'file' : 'bundled');
  context.vocabulary = view;
  const rules = all.filter((rule) => !options.only || options.only.includes(rule.id));

  const findings: Finding[] = [];
  for (const rule of rules) {
    const started = Date.now();
    try {
      findings.push(...(await runner(rule, context)));
    } catch (error) {
      // A rule that throws is itself a failure signal — a theme whose module
      // graph will not load cannot be published, and silently skipping the
      // rule would report that theme as clean.
      findings.push({
        rule: rule.id,
        severity: 'reject',
        theme: context.slug,
        found: `the check could not run: ${(error as Error).message}`,
        fix: 'Usually a theme module that fails to load. Run `npx tsc --noEmit` and fix the error first.',
      });
    } finally {
      options.profile?.(rule.id, Date.now() - started);
    }
  }

  return { context, findings, vocabulary: { source, version: view.version } };
}

export const rejects = (findings: Finding[]): Finding[] => findings.filter((finding) => finding.severity === 'reject');
