import { readFileSync } from 'node:fs';
import { sha256, ParseMemo, useParseMemo } from './liquid/memo.js';
import { liquidTheme, themeSlug } from './liquid/source.js';
import { runRules, scopeOf, uploadCheck, UPLOAD_RULES, type CheckResult, type UploadCheckOptions } from './run.js';
import type { Finding, Rule, ThemeContext } from './types.js';

/**
 * What an incremental check keeps between runs. Plain data except `parsed`, which is in memory only: persist `inputs`
 * and `files` if the memo must outlive the process, and leave `parsed` out (it is rebuilt). The findings in a memo are
 * returned as they are, so a memo is trusted data: never build one from anything a client sent.
 */
export interface CheckMemo {
  /** What the findings below were made under: this package's version and rule set, the theme's slug, how a file is named in a finding. Another value empties the memo. */
  inputs: string;
  /** Rule id → path → that `file`-scope rule's findings for the file whose bytes have that sha256. */
  files: Record<string, Record<string, { sha: string; findings: Finding[] }>>;
  /** Parse trees by the sha of their source; `theme`-scope rules read them, so a run parses only what changed. */
  parsed?: ParseMemo;
}

export const createCheckMemo = (): CheckMemo => ({ inputs: '', files: Object.create(null) as CheckMemo['files'] });

export interface IncrementalResult extends CheckResult {
  /** Runs of a `file`-scope rule on a file: made now, and taken from the memo. */
  fileRuns: { made: number; reused: number };
}

/** The version of this package: a memo made by another version holds findings made by other rules. */
const PACKAGE_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** What the rules of an upload check are, so a rule added, removed or moved between scopes empties a memo made before it. */
const RULE_SET = sha256(UPLOAD_RULES.map((rule) => `${rule.id}:${scopeOf(rule)}`).join('\n'));

/**
 * The bytes of these files are read by no rule, only their names and sizes (`upload/files`, `liquid/missing-asset`):
 * an images-and-fonts-free copy of the tree, with each of them as a file of the same size, checks the same. A rule
 * reads a stylesheet only if its name ends in `.css` (`liquid/css-scoped` reports a `<link rel="stylesheet">` to any
 * other file as one it cannot read), a script only if it is script-like, and JSON and Liquid only by those
 * extensions; none of these extensions is one of them. SVG is not listed: it is text.
 */
export const BINARY_ASSET = /\.(?:png|jpe?g|gif|webp|avif|ico|woff2?)$/i;

const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/**
 * The same findings as `checkUploadedTheme`, in the same order, from less work. Every file is read once, in this run,
 * and its sha256 and the findings for it come from those bytes. A `file`-scope rule runs only on a file whose bytes
 * `memo` holds no findings for; every other file's findings come from `memo`. Every `theme`-scope rule runs again over
 * the whole tree, reading parse trees from `memo.parsed`.
 *
 * `changed` (the paths added, edited or deleted since the last run) is a hint the result never depends on: a caller
 * that lists the wrong paths, or none, gets the same findings as a cold check. A fresh memo (`createCheckMemo()`) is a
 * cold check that fills the memo. One memo serves one run at a time: two runs that overlap would write the same
 * entries, so a caller that runs checks concurrently gives each its own memo or queues them.
 */
export async function checkUploadedFiles(themeDir: string, _changed: readonly string[], memo: CheckMemo, options: UploadCheckOptions = {}): Promise<IncrementalResult> {
  const { context, rules } = uploadCheck(themeDir, options);
  const parsed = (memo.parsed ??= new ParseMemo());
  useParseMemo(context, parsed);

  const inputs = [PACKAGE_VERSION, RULE_SET, themeSlug(context), context.slug, context.env.root].join('\0');
  if (memo.inputs !== inputs) Object.assign(memo, { inputs, files: Object.create(null) });

  // An unsafe tree runs `upload/files` alone: no file is read, and the memo is left as it was.
  const usesFiles = rules.some((rule) => scopeOf(rule) === 'file');
  // The files as this run reads them: the theme rules read the same snapshot, and so do the file rules below.
  const theme = usesFiles ? liquidTheme(context) : null;
  const tree = theme ? [...theme.files, ...theme.css, ...theme.scripts].map(({ path, source }) => ({ path, source, sha: sha256(source) })) : [];

  const fileRuns = { made: 0, reused: 0 };
  const runner = (rule: Rule, ctx: ThemeContext): Finding[] | Promise<Finding[]> => {
    const file = scopeOf(rule) === 'file' ? rule.file : undefined;
    if (!file) return rule.run(ctx);
    const kept = own(memo.files, rule.id) ?? (memo.files[rule.id] = Object.create(null) as Record<string, { sha: string; findings: Finding[] }>);
    return tree.filter(({ path }) => file.accepts(path)).flatMap(({ path, source, sha }) => {
      const entry = own(kept, path);
      if (entry?.sha === sha) {
        fileRuns.reused += 1;
        return entry.findings.map((finding) => ({ ...finding }));
      }
      fileRuns.made += 1;
      const findings = file.run(ctx, path, source);
      kept[path] = { sha, findings: findings.map((finding) => ({ ...finding })) };
      return findings;
    });
  };

  const result = await runRules(context, rules, options, runner);

  if (usesFiles) {
    const present = new Set(tree.map(({ path }) => path));
    for (const kept of Object.values(memo.files)) for (const path of Object.keys(kept)) if (!present.has(path)) delete kept[path];
  }
  parsed.sweep();
  return { ...result, fileRuns };
}
