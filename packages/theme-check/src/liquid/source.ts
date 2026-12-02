import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { toLiquidHtmlAST } from '@shopify/liquid-html-parser';
import { finding, type Finding, type Severity, type ThemeContext } from '../types.js';
import { isFirstParty, isUpload } from './first-party.js';
import { memoized, parseMemoOf, type ParseMemo } from './memo.js';
import { SCRIPT_EXTENSION, UPLOAD_NAME } from './registry.js';

/** The public description of every `liquid/*` rule; each finding links to its heading. */
export const LIQUID_DOCS = 'https://github.com/usequeek/theme-tools/blob/main/packages/theme-check/README.md';

/** A parser node. The parser's own types are a large union; the rules only read `type` and a few named fields. */
export interface Node {
  type: string;
  [key: string]: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export type LiquidDir = 'layout' | 'sections' | 'snippets' | 'templates';
const LIQUID_DIRS: readonly LiquidDir[] = ['layout', 'sections', 'snippets', 'templates'];

export interface LiquidFile {
  /** Relative to the theme, `/` on every OS: `sections/header--minimal.liquid`. */
  path: string;
  dir: LiquidDir;
  /** File name without `.liquid`. */
  name: string;
  source: string;
  /** Null when the file does not parse (see `error`). */
  ast: Node | null;
  error: { message: string; line: number } | null;
}

export interface AssetFile {
  path: string;
  source: string;
}

export interface LiquidTheme {
  /** True when the folder holds any Liquid. Every `liquid/*` rule is silent on a theme that does not. */
  present: boolean;
  slug: string;
  /** True only when Queek's own pipeline said so (`CheckEnv.firstParty`, read before theme code ran); never read from the theme. */
  firstParty: boolean;
  files: LiquidFile[];
  byPath: Map<string, LiquidFile>;
  /** The theme's own CSS: what its `liquid.ts` entry imports (else `assets/**`), plus every stylesheet a `<link>` loads. */
  css: AssetFile[];
  /** Stylesheets a `<link>` loads that the checker cannot read: a remote URL, a computed name, a missing file. */
  unreadableStylesheets: Array<{ file: string; line: number; href: string }>;
  /** Browser scripts: every script-like file under `assets/` (`.js .mjs .cjs .jsx .ts .tsx .mts .cts`, any case). */
  scripts: AssetFile[];
  /** Absolute path of the theme (for existence checks). */
  dir: string;
  /** The parse results an incremental check keeps between runs; rules that parse a file's CSS or script go through it. */
  memo: ParseMemo | undefined;
}

const SKIP_KEYS = new Set(['position', 'blockStartPosition', 'blockEndPosition', 'source', 'attributePosition', 'markupPosition']);

const cache = new WeakMap<ThemeContext, LiquidTheme>();

/** The entries of a folder, without hidden files (editors and archivers leave `._name` copies behind). */
function list(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => !name.startsWith('.'));
  } catch {
    return [];
  }
}

function listAll(root: string, accept: (name: string) => boolean, base = root): string[] {
  const found: string[] = [];
  for (const name of list(root)) {
    const full = join(root, name);
    try {
      if (statSync(full).isDirectory()) found.push(...listAll(full, accept, base));
      else if (accept(name)) found.push(relative(base, full).replace(/\\/g, '/'));
    } catch {
      // an unreadable entry is not a theme file
    }
  }
  return found.sort();
}

/** Move every position under `node` by `by` characters, so a fragment parsed alone reports offsets in its file. */
function shift(node: unknown, by: number): void {
  if (Array.isArray(node)) {
    for (const item of node) shift(item, by);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [name, value] of Object.entries(node as Record<string, unknown>)) {
    if (value && typeof value === 'object') {
      const range = value as { start?: unknown; end?: unknown };
      if (typeof range.start === 'number' && typeof range.end === 'number') {
        range.start += by;
        range.end += by;
      } else if (name !== 'source') shift(value, by);
    }
  }
}

/**
 * The parser keeps an inline `<svg>`'s content, and the body of a `{% raw %}` block, as one run of text, so the markup
 * inside would be invisible to every rule. Parse that text as a fragment and hang it on the node as `parsed`. A raw
 * block's own braces are literal text, so they are blanked before parsing.
 */
function expandOpaqueMarkup(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) expandOpaqueMarkup(item);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const element = node as Node;
  const svg = element.type === 'HtmlRawNode' && String(element.name).toLowerCase() === 'svg';
  const raw = element.type === 'LiquidRawTag' && element.name === 'raw';
  if ((svg || raw) && typeof element.body?.value === 'string') {
    try {
      const text = raw ? element.body.value.replace(/{{|{%/g, (brace: string) => `(${brace[1] === '{' ? '(' : '%'}`) : element.body.value;
      const fragment = toLiquidHtmlAST(text, { mode: 'tolerant', allowUnclosedDocumentNode: true }) as unknown as Node;
      shift(fragment, element.blockStartPosition?.end ?? element.body.position?.start ?? 0);
      expandOpaqueMarkup(fragment);
      element.parsed = fragment;
    } catch {
      // markup the parser cannot read inside the svg or raw block is left unexpanded
    }
    return;
  }
  for (const [name, value] of Object.entries(element)) if (value && typeof value === 'object' && !SKIP_KEYS.has(name)) expandOpaqueMarkup(value);
}

function parse(source: string, memo?: ParseMemo): Pick<LiquidFile, 'ast' | 'error'> {
  return memoized(memo, 'liquid', source, () => parseFresh(source));
}

function parseFresh(source: string): Pick<LiquidFile, 'ast' | 'error'> {
  try {
    const ast = toLiquidHtmlAST(source, { mode: 'strict', allowUnclosedDocumentNode: false }) as unknown as Node;
    expandOpaqueMarkup(ast);
    return { ast, error: null };
  } catch (caught) {
    const error = caught as Error & { loc?: { start?: { line?: number } } };
    return { ast: null, error: { message: error.message.split('\n')[0] ?? 'the file does not parse', line: error.loc?.start?.line ?? 1 } };
  }
}

/** `theme-<slug>`'s slug: the settings schema's `theme_info`, else what the context derived. */
export function themeSlug(context: ThemeContext): string {
  try {
    const schema = JSON.parse(context.read('config/settings_schema.json') ?? 'null') as Array<{ name?: string; theme_slug?: unknown }> | null;
    const info = Array.isArray(schema) ? schema.find((entry) => entry?.name === 'theme_info') : undefined;
    if (typeof info?.theme_slug === 'string' && info.theme_slug) return info.theme_slug;
  } catch {
    // an unreadable settings schema is reported by liquid/schema-valid
  }
  return context.slug;
}

/**
 * The CSS a Liquid build ships: the files its repo entry imports, or every stylesheet under `assets/` and `fonts/`.
 * An upload's `liquid.ts` is never read (it is rejected as code), so an upload's CSS is always every stylesheet.
 * An import that leaves the theme folder is not followed.
 */
function cssPaths(context: ThemeContext): string[] {
  const entry = isUpload(context) ? null : context.read('liquid.ts');
  if (entry !== null) {
    const imports = [...entry.matchAll(/import\s+(?:[\w$*{}\s,]+\s+from\s+)?['"](\.[^'"?]+\.css)(?:\?[^'"]*)?['"]/g)]
      .map((match) => relative(context.dir, resolve(context.dir, match[1] ?? '')).replace(/\\/g, '/'));
    return imports.filter((path) => !path.startsWith('..') && context.exists(path));
  }
  const css = (folder: string): string[] => listAll(join(context.dir, folder), (name) => name.endsWith('.css')).map((path) => `${folder}/${path}`);
  const files = [...css('assets'), ...css('fonts')];
  return context.exists('theme.css') ? ['theme.css', ...files] : files;
}

/** The Liquid files a theme folder holds, in the order the rules report them: `layout/`, `sections/`, `snippets/`, `templates/`, each by name. */
export function liquidPaths(context: ThemeContext): string[] {
  return LIQUID_DIRS.flatMap((dir) => list(join(context.dir, dir)).filter((name) => name.endsWith('.liquid')).sort().map((entry) => `${dir}/${entry}`));
}

/** One Liquid file, read and parsed; null when the context cannot read it. A parse the context's memo holds is not made again. */
export function liquidFileAt(context: ThemeContext, path: string): LiquidFile | null {
  const source = context.read(path);
  return source === null ? null : liquidFileOf(context, path, source);
}

/** A Liquid file from bytes the caller has read, parsed (or taken from the context's memo). */
export function liquidFileOf(context: ThemeContext, path: string, source: string): LiquidFile {
  const dir = path.slice(0, path.indexOf('/')) as LiquidDir;
  return { path, dir, name: path.slice(dir.length + 1).replace(/\.liquid$/, ''), source, ...parse(source, parseMemoOf(context)) };
}

/** The browser scripts under `assets/`, by path. */
export function scriptPaths(context: ThemeContext): string[] {
  return listAll(join(context.dir, 'assets'), (name) => SCRIPT_EXTENSION.test(name)).map((path) => `assets/${path}`);
}

/** Everything the `liquid/*` rules read, parsed once per check run. */
export function liquidTheme(context: ThemeContext): LiquidTheme {
  const cached = cache.get(context);
  if (cached) return cached;

  const memo = parseMemoOf(context);
  const files = liquidPaths(context).flatMap((path) => liquidFileAt(context, path) ?? []);

  // Every read goes through the context: on an upload that refuses `..`, links in any path part and oversized files.
  const read = (paths: string[]): AssetFile[] => paths.flatMap((path) => {
    const source = context.read(path);
    return source === null ? [] : [{ path, source }];
  });
  const linked = linkedStylesheets(files);
  const cssFiles = files.length > 0 ? [...new Set([...cssPaths(context), ...linked.assets])] : [];
  const theme: LiquidTheme = {
    present: files.length > 0,
    slug: themeSlug(context),
    firstParty: isFirstParty(context),
    files,
    byPath: new Map(files.map((file) => [file.path, file])),
    css: read(cssFiles),
    unreadableStylesheets: linked.unreadable,
    scripts: files.length > 0 ? read(scriptPaths(context)) : [],
    dir: context.dir,
    memo,
  };
  cache.set(context, theme);
  return theme;
}

/** `{{ 'name' | asset_url }}` as the only content of an attribute value: the asset's name. */
function assetNameOf(value: unknown): string | null {
  const parts = value as Node[] | undefined;
  const only = parts?.length === 1 ? parts[0] : undefined;
  const markup = only?.type === 'LiquidVariableOutput' ? only.markup : undefined;
  return markup?.type === 'LiquidVariable' && markup.expression?.type === 'String' && markup.filters?.[0]?.name === 'asset_url' ? String(markup.expression.value) : null;
}

/** The stylesheets Liquid files load with `<link rel="stylesheet">`: the assets (to be checked) and the ones that cannot be read. */
function linkedStylesheets(files: LiquidFile[]): { assets: string[]; unreadable: Array<{ file: string; line: number; href: string }> } {
  const assets = new Set<string>();
  const unreadable: Array<{ file: string; line: number; href: string }> = [];
  for (const file of files) {
    walkFile(file, (node) => {
      if (!isElement(node) || elementName(node) !== 'link') return;
      // A `rel` built with Liquid might be `stylesheet`, so it is read as one.
      const rel = attributesOf(node).find((attribute) => attributeName(attribute) === 'rel');
      const relText = rel ? staticText(rel.value) : '';
      if (!rel || (relText !== null && !/(?:^|\s)stylesheet(?:\s|$)/i.test(relText))) return;
      const href = attributesOf(node).find((attribute) => attributeName(attribute) === 'href');
      const name = href ? assetNameOf(href.value) : null;
      // Only a plain `.css` file name in assets/ is followed: `../x` or `/dev/zero` would read outside the theme, and no other
      // file is read as CSS, so the bytes of an image or a font are never read by a rule.
      if (name !== null && UPLOAD_NAME.test(name) && name.endsWith('.css')) assets.add(`assets/${name}`);
      else if (name !== null) unreadable.push({ file: file.path, line: lineOf(file.source, node.position?.start ?? 0), href: name });
      else unreadable.push({ file: file.path, line: lineOf(file.source, node.position?.start ?? 0), href: href ? (staticText(href.value) ?? 'a computed address') : 'no href' });
    });
  }
  return { assets: [...assets], unreadable };
}

/** 1-based line of a character offset. */
export function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < source.length; index++) if (source.charCodeAt(index) === 10) line++;
  return line;
}

/** A finding in a theme file: `where` names the file and line, `docs` links the rule's heading. */
export function at(
  context: ThemeContext,
  rule: string,
  severity: Severity,
  file: string,
  line: number | null,
  found: string,
  fix: string,
): Finding {
  return finding(context, rule, severity, {
    where: `${context.env.root}${file}${line ? `:${line}` : ''}`,
    found,
    fix,
    docs: `${LIQUID_DOCS}#${rule.replace('/', '')}`,
  });
}

/** A finding in a Liquid file at a node's position (or its nearest enclosing node's, for nodes the parser does not locate). */
export function atNode(
  context: ThemeContext,
  rule: string,
  severity: Severity,
  file: LiquidFile,
  node: Node,
  found: string,
  fix: string,
  ancestors: readonly Node[] = [],
): Finding {
  const located = [node, ...[...ancestors].reverse()].find((candidate) => typeof candidate.position?.start === 'number');
  return at(context, rule, severity, file.path, lineOf(file.source, located?.position?.start ?? 0), found, fix);
}

/**
 * Visit every node under `root`, parents first. `ancestors` runs from the document down to the node's parent; `key` is
 * the property of the parent that holds it (`attributes`, `children`, `value`, `markup`…). A visitor returning `false`
 * skips the node's subtree.
 */
export function walk(root: unknown, visit: (node: Node, ancestors: readonly Node[], key: string) => boolean | void, ancestors: readonly Node[] = [], key = ''): void {
  if (Array.isArray(root)) {
    for (const item of root) walk(item, visit, ancestors, key);
    return;
  }
  if (!root || typeof root !== 'object') return;
  const node = root as Node;
  let below = ancestors;
  if (typeof node.type === 'string') {
    if (visit(node, ancestors, key) === false) return;
    below = [...ancestors, node];
  }
  for (const [name, value] of Object.entries(node)) {
    if (SKIP_KEYS.has(name) || !value || typeof value !== 'object') continue;
    if (name === 'body' && node.parsed) continue; // an expanded inline svg is walked through `parsed`
    walk(value, visit, below, name);
  }
}

/** Every node of the file for which `visit` is called; files that did not parse are skipped. */
export function walkFile(file: LiquidFile, visit: (node: Node, ancestors: readonly Node[], key: string) => boolean | void): void {
  if (file.ast) walk(file.ast, visit);
}

const ELEMENTS = new Set(['HtmlElement', 'HtmlVoidElement', 'HtmlSelfClosingElement', 'HtmlRawNode']);
export const isElement = (node: Node): boolean => ELEMENTS.has(node.type);
export const isAttribute = (node: Node): boolean => node.type.startsWith('Attr');

/** The text of a run of nodes when every one is plain text; null when Liquid is in it. */
export function staticText(nodes: unknown): string | null {
  if (typeof nodes === 'string') return nodes;
  if (!Array.isArray(nodes)) return null;
  let text = '';
  for (const node of nodes as Node[]) {
    if (node.type !== 'TextNode') return null;
    text += node.value;
  }
  return text;
}

/** The leading plain text of a run of nodes (up to the first piece of Liquid). */
export function leadingText(nodes: unknown): string {
  if (!Array.isArray(nodes)) return typeof nodes === 'string' ? nodes : '';
  let text = '';
  for (const node of nodes as Node[]) {
    if (node.type !== 'TextNode') break;
    text += node.value;
  }
  return text;
}

/** An element's lowercase tag name; null when the name holds Liquid. */
export function elementName(node: Node): string | null {
  const text = staticText(node.name);
  return text === null ? null : text.toLowerCase();
}

/** An attribute's lowercase name; null when the name holds Liquid. */
export function attributeName(attribute: Node): string | null {
  const text = staticText(attribute.name);
  return text === null ? null : text.toLowerCase();
}

/** An element's attributes, including those a `{% if %}` inside the tag adds. */
export function attributesOf(element: Node): Node[] {
  const found: Node[] = [];
  const collect = (nodes: unknown): void => {
    for (const node of (Array.isArray(nodes) ? nodes : []) as Node[]) {
      if (isAttribute(node)) found.push(node);
      else if (node.type === 'LiquidTag') collect(node.children);
      else if (node.type === 'LiquidBranch') collect(node.children);
    }
  };
  collect(element.attributes);
  return found;
}

/** An element's own attributes only, not those a `{% if %}` inside the tag adds. */
export function directAttributesOf(element: Node): Node[] {
  return ((element.attributes ?? []) as Node[]).filter(isAttribute);
}

/** The value of a plain-text attribute (`type="application/json"`); null when absent or built with Liquid. */
export function attributeText(element: Node, name: string): string | null {
  const attribute = attributesOf(element).find((candidate) => attributeName(candidate) === name);
  return attribute ? staticText(attribute.value) : null;
}

/** The names of the HTML elements enclosing a node, outermost first. */
export function enclosingElements(ancestors: readonly Node[]): string[] {
  return ancestors.filter(isElement).map((node) => elementName(node) ?? '');
}

/** The `{% render 'name' %}` snippets a file names. */
export function renderedSnippets(file: LiquidFile): string[] {
  const names: string[] = [];
  walkFile(file, (node) => {
    if (node.type === 'LiquidTag' && node.name === 'render' && node.markup?.snippet?.type === 'String') names.push(String(node.markup.snippet.value));
  });
  return names;
}

/** True when `test` holds for the file or any snippet it renders, however deep. */
export function reaches(theme: LiquidTheme, file: LiquidFile, test: (file: LiquidFile) => boolean): boolean {
  const seen = new Set<string>();
  const visit = (current: LiquidFile): boolean => {
    if (seen.has(current.path)) return false;
    seen.add(current.path);
    if (test(current)) return true;
    return renderedSnippets(current).some((name) => {
      const snippet = theme.byPath.get(`snippets/${name}.liquid`);
      return snippet ? visit(snippet) : false;
    });
  };
  return visit(file);
}

/** The file and every snippet it renders, however deep. */
export function closure(theme: LiquidTheme, file: LiquidFile): LiquidFile[] {
  const found: LiquidFile[] = [];
  reaches(theme, file, (current) => {
    found.push(current);
    return false;
  });
  return found;
}
