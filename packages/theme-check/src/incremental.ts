import { sha256, ParseMemo, useParseMemo } from './liquid/memo.js';
import { liquidPaths, scriptPaths, themeSlug } from './liquid/source.js';
import { runRules, scopeOf, uploadCheck, type CheckResult, type UploadCheckOptions } from './run.js';
import type { Finding, Rule, ThemeContext } from './types.js';

/**
 * What an incremental check keeps between runs. Plain data except `parsed`, which is in memory only: persist `inputs`,
 * `shas` and `files` if the memo must outlive the process, and leave `parsed` out (it is rebuilt). A memo is valid
 * only for the version of this package that filled it.
 */
export interface CheckMemo {
  /** What the findings below were made under (slug, how a file is named in a finding). Another value empties the memo. */
  inputs: string;
  /** Path → sha256 of the bytes the findings below were made from. */
  shas: Record<string, string>;
  /** Rule id → path → that `file`-scope rule's findings for the file with that sha. */
  files: Record<string, Record<string, { sha: string; findings: Finding[] }>>;
  /** Parse trees by the sha of their source; `theme`-scope rules read them, so a run parses only what changed. */
  parsed?: ParseMemo;
}

export const createCheckMemo = (): CheckMemo => ({ inputs: '', shas: {}, files: {} });

export interface IncrementalResult extends CheckResult {
  /** Runs of a `file`-scope rule on a file: made now, and taken from the memo. */
  fileRuns: { made: number; reused: number };
}

/**
 * The bytes of these files are read by no rule, only their names and sizes (`upload/files`, `liquid/missing-asset`):
 * an images-and-fonts-free copy of the tree, with each of them as a file of the same size, checks the same. The one
 * exception is a file a `<link rel="stylesheet">` names, which `liquid/css-scoped` reads as CSS. SVG is not listed: it
 * is text, and `assets/` may hold it as a stylesheet link's target too.
 */
export const BINARY_ASSET = /\.(?:png|jpe?g|gif|webp|avif|ico|woff2?)$/i;

/** The tree an upload check reads, as the rules that look at one file see it: the Liquid files, then the scripts, each by path. */
function readableTree(context: ThemeContext, shaOf: (path: string) => string | null): { paths: string[]; shas: Map<string, string> } {
  const shas = new Map<string, string>();
  const liquid = liquidPaths(context).filter((path) => {
    const sha = shaOf(path);
    if (sha !== null) shas.set(path, sha);
    return sha !== null;
  });
  const scripts = liquid.length > 0 ? scriptPaths(context).filter((path) => {
    const sha = shaOf(path);
    if (sha !== null) shas.set(path, sha);
    return sha !== null;
  }) : [];
  return { paths: [...liquid, ...scripts], shas };
}

/**
 * The same findings as `checkUploadedTheme`, in the same order, from less work. The `file`-scope rules run on the
 * files in `changed` (and on any file the memo has no findings for); the findings of every other file come from
 * `memo`. Every `theme`-scope rule runs again, over the whole tree, reading parse trees from `memo.parsed`.
 *
 * `changed`: the paths (relative to the theme, `/` separated) added, edited or deleted since the run that last filled
 * `memo`. A file not listed is trusted to be what it was, so a caller that cannot say passes every path, or a fresh
 * memo (`createCheckMemo()`), which is a cold check that fills the memo.
 */
export async function checkUploadedFiles(themeDir: string, changed: readonly string[], memo: CheckMemo, options: UploadCheckOptions = {}): Promise<IncrementalResult> {
  const { context, rules } = uploadCheck(themeDir, options);
  const parsed = (memo.parsed ??= new ParseMemo());
  useParseMemo(context, parsed);

  const inputs = [themeSlug(context), context.slug, context.env.root].join('\0');
  if (memo.inputs !== inputs) Object.assign(memo, { inputs, shas: {}, files: {} });

  const dirty = new Set(changed);
  const shaOf = (path: string): string | null => {
    const known = memo.shas[path];
    if (known !== undefined && !dirty.has(path)) return known;
    const source = context.read(path);
    return source === null ? null : sha256(source);
  };
  // An unsafe tree runs `upload/files` alone: no file is read, and the memo is left as it was.
  const usesFiles = rules.some((rule) => scopeOf(rule) === 'file');
  const tree = usesFiles ? readableTree(context, shaOf) : { paths: [], shas: new Map<string, string>() };

  const fileRuns = { made: 0, reused: 0 };
  const runner = (rule: Rule, ctx: ThemeContext): Finding[] | Promise<Finding[]> => {
    const file = scopeOf(rule) === 'file' ? rule.file : undefined;
    if (!file) return rule.run(ctx);
    const kept = (memo.files[rule.id] ??= {});
    return tree.paths.filter((path) => file.accepts(path)).flatMap((path) => {
      const sha = tree.shas.get(path) ?? '';
      const entry = kept[path];
      if (entry?.sha === sha) {
        fileRuns.reused += 1;
        return entry.findings.map((finding) => ({ ...finding }));
      }
      fileRuns.made += 1;
      const findings = file.run(ctx, path);
      kept[path] = { sha, findings: findings.map((finding) => ({ ...finding })) };
      return findings;
    });
  };

  const result = await runRules(context, rules, options, runner);

  if (usesFiles) {
    memo.shas = Object.fromEntries(tree.shas);
    for (const kept of Object.values(memo.files)) for (const path of Object.keys(kept)) if (!tree.shas.has(path)) delete kept[path];
  }
  parsed.sweep();
  return { ...result, fileRuns };
}
