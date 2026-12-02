import type { VocabularyView } from './utils/business-vocabulary.js';

/**
 * One definition of "is this theme valid", shared by every consumer: the
 * author's `queek theme check`, CI, and Queek's own submission check. The
 * moment validity has two implementations they drift, and an author gets a
 * green locally and a rejection on submit.
 *
 * Rules therefore live in this library and the tests assert over it.
 */

/**
 * The parts of a theme's manifest (and of @usequeek/theme-kit's ThemeManifest)
 * the rules read. Structural, so this package does not compile the kit's
 * source — the kit ships TypeScript, not declarations.
 */
export interface ThemeManifest {
  slug?: string;
  variants?: Record<string, unknown[]>;
  tokens?: DesignTokens;
  [key: string]: unknown;
}

/** The design-token dimensions the design-tokens rule requires (the kit's DesignTokens). */
export interface DesignTokens {
  color?: Record<string, unknown>;
  type?: { heading_font?: string; body_font?: string; scale_ratio?: number; [key: string]: unknown };
  space?: { density?: string; [key: string]: unknown };
  shape?: { radius?: string; [key: string]: unknown };
  elevation?: string;
  motion?: string;
  [key: string]: unknown;
}

/** `reject` blocks publication. `warn` is advice a theme can ship with. */

export type Severity = 'reject' | 'warn';

export interface Finding {
  /** Stable id — an agent keys its fix loop on this, so never rename casually. */
  rule: string;
  severity: Severity;
  theme: string;
  /** `path/in/theme.tsx:line` where known. */
  where?: string;
  /** What is actually there. */
  found: string;
  /** What to do about it, concretely enough to act on without reading docs. */
  fix: string;
  /** True when `--fix` can resolve it without a human decision. */
  fixable?: boolean;
  docs?: string;
}

/** One demo store on disk: `demo.json` (id `default`) or `demos/<id>.json`. */
export interface DemoStore {
  id: string;
  /** Relative to the theme directory. */
  file: string;
  /** Null when the file is missing or not valid JSON. */
  data: Record<string, unknown> | null;
}

/**
 * A `demos[]` entry in theme.config.ts: one design. A theme is
 * the look, a template is a business it is dressed as, and a design is one
 * concrete store of a template — one demo file.
 */
export interface DeclaredDemo {
  /** The design id: demos/<id>.json. Never renamed once shipped. */
  id: string;
  /** The key of the template this design belongs to: `food`. Explicit on every design. */
  template?: string;
  /** The template's label, the business as a merchant sees it. Declared on the template's design 1; a later design inherits it. */
  label?: string;
  /** What tells this design from its template's others: `Neighbourhood buka`. Required when a template has 2+ designs. */
  design_label?: string;
  /** The template's business slugs (the vendor's service_slug/service_type vocabulary). Declared on design 1; a later design inherits them. */
  for?: string[];
  /** What an AI reads to choose this design for a merchant (≤ 300 chars). */
  description?: string;
}

/**
 * Where the rules are running, so every finding names things the reader can
 * act on. A developer's repo and Queek's submission pipeline see the same
 * theme through different paths and commands; the rules are the same.
 */
export interface CheckEnv {
  /** How a file of the theme is written in a finding, e.g. `theme/` — always ends with `/`. */
  root: string;
  /** The contract, as a URL (findings link `<docs>#<section>`). */
  docs: string;
  /** Where the business vocabulary is, as the reader would find it. */
  vocabulary: string;
  /** The command that scaffolds a complete theme. */
  scaffold: string;
  /** Where a template previews, by template id (`default` is the primary). */
  preview: (templateId: string) => string;
  /** The command that captures a design's screenshot (`default` is the primary). */
  capture: (designId: string) => string;
  /**
   * True when Queek is checking a submission. Two checks only mean anything
   * then: demo art on Queek's CDN, and screenshots uploaded — both done by the
   * submission pipeline itself, never by the developer.
   */
  submission: boolean;
  /**
   * True only when Queek's own pipeline is checking its own theme. The rules that hold outside themes to a stricter
   * contract (`liquid/js-boundary`'s interim script ban) read this and nothing a theme says about itself. Default
   * false. `checkTheme` reads it from its own options before any theme code runs, so it is not on `context.env`.
   */
  firstParty?: boolean;
}

export interface ThemeContext {
  env: CheckEnv;
  /** The vocabulary the rules check `for` against. Set by checkTheme (bundled unless a vocabulary is passed); hand-built contexts fall back to bundled. */
  vocabulary?: VocabularyView;
  slug: string;
  dir: string;
  /** `active: false` in theme.config.ts — retired, exempt from publish gates. */
  retired: boolean;
  /** The primary store — `demos[0].data`. Kept for rules that only ever read it. */
  demo: Record<string, unknown> | null;
  /** Every store on disk, the primary first. */
  demos: DemoStore[];
  /**
   * theme.config.ts's default export, as loaded; null when it could not be
   * loaded. The template and design rules read it through the design resolver
   * (`designsOf`), so they group designs exactly as the registry does.
   */
  themeConfig: unknown;
  /** `demos` from theme.config.ts; null when the config could not be loaded. */
  declaredDemos: DeclaredDemo[] | null;
  /** `default_demo.description` from theme.config.ts — the primary template's description. */
  defaultDescription: string | null;
  /** `default_demo.for` from theme.config.ts, unvalidated — the primary template's business. */
  defaultFor: unknown;
  /** `description` from theme.config.ts — the theme's own, not a template's. */
  themeDescription: string | null;
  manifest: ThemeManifest | null;
  /** Declares page-block variants, so the page-based structure applies. */
  pageBased: boolean;
  file: (relative: string) => string;
  exists: (relative: string) => boolean;
  read: (relative: string) => string | null;
}

/**
 * What a rule's findings are a function of. `file`: one file's bytes (and its path), so the findings of an unchanged
 * file are reused by the incremental check. `theme`: the whole tree (a name that must exist, a count, a render graph),
 * so the rule runs again on every check. A rule says which; one that is not sure says `theme`.
 */
export type RuleScope = 'file' | 'theme';

/** What a `file`-scope rule reads and how it checks one file; `run` of such a rule is this applied to every file it accepts. */
export interface FileScope {
  /** The paths of an upload tree this rule reads (`sections/hero--a.liquid`, `assets/theme.js`). */
  accepts: (path: string) => boolean;
  /**
   * The findings for one accepted file, as a function of `source` (its bytes, read once by the caller), its path and the
   * check's inputs (slug, root, first-party). It never reads the file again, so a caller that keys the findings by the
   * sha of `source` has the sha and the findings of one snapshot.
   */
  run: (context: ThemeContext, path: string, source: string) => Finding[];
}

export interface Rule {
  id: string;
  /** One line, shown by `--list`. */
  summary: string;
  /** Render rules import theme modules and are slow — `--static` skips them. */
  kind: 'static' | 'render';
  /** Declared by every rule (a test fails one that is not); an undeclared rule is run as `theme`. */
  scope?: RuleScope;
  /** Present exactly on `file`-scope rules. */
  file?: FileScope;
  run: (context: ThemeContext) => Finding[] | Promise<Finding[]>;
}

export function finding(
  context: ThemeContext,
  rule: string,
  severity: Severity,
  parts: Omit<Finding, 'rule' | 'severity' | 'theme'>,
): Finding {
  return { rule, severity, theme: context.slug, ...parts };
}
