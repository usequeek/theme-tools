import type { Finding, Rule, ThemeContext } from '../types.js';
import { liquidFileAt, liquidTheme, type LiquidFile } from './source.js';

/** `layout/`, `sections/`, `snippets/` and `templates/` files: what `liquidPaths` lists. */
export const LIQUID_PATH = /^(?:layout|sections|snippets|templates)\/[^/.][^/]*\.liquid$/;

/**
 * A `file`-scope rule over the Liquid files: `check` sees one parsed file and the context, so its findings for a file
 * are a function of that file's bytes, its path and the check's inputs (slug, root, first-party), and an incremental
 * check reuses them for a file that did not change. `parsedOnly` (the default) skips a file that does not parse, which
 * `liquid/syntax-error` reports. A theme with no Liquid has no files, so every one of these is silent on it.
 */
export function liquidFileRule(id: string, summary: string, check: (context: ThemeContext, file: LiquidFile) => Finding[], parsedOnly = true): Rule {
  const checked = (context: ThemeContext, file: LiquidFile): Finding[] => (parsedOnly && !file.ast ? [] : check(context, file));
  return {
    id,
    summary,
    kind: 'static',
    scope: 'file',
    file: {
      accepts: (path) => LIQUID_PATH.test(path),
      run(context, path) {
        const file = liquidFileAt(context, path);
        return file ? checked(context, file) : [];
      },
    },
    run: (context) => liquidTheme(context).files.flatMap((file) => checked(context, file)),
  };
}
