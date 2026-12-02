import { gzipSync } from 'node:zlib';
import postcss, { type ChildNode, type Rule as CssRule } from 'postcss';
import selectorParser from 'postcss-selector-parser';
import * as ts from 'typescript';
import { isFirstParty } from '../liquid/first-party.js';
import { memoized, parseMemoOf, type ParseMemo } from '../liquid/memo.js';
import type { Finding, Rule, ThemeContext } from '../types.js';
import {
  CORE_FLOW_CLASSES, FLOW_PATH, OUTSIDE_THEME_SCRIPTS_ALLOWED, SCRIPT_EXTENSION, SENSITIVE_API, SERVER_ONLY_MODULES, TOKEN_KEY,
  WARN_CSS_GZIP_BYTES, WARN_JS_GZIP_BYTES,
} from '../liquid/registry.js';
import {
  at, attributeName, attributeText, attributesOf, closure, elementName, isElement, leadingText, lineOf, liquidTheme,
  walkFile, type AssetFile, type LiquidTheme,
} from '../liquid/source.js';

// ---------------------------------------------------------------------------------------------------------------------
// CSS

const NO_SELECTOR_AT_RULES = /^(?:-\w+-)?keyframes$|^font-face$|^page$|^property$|^counter-style$|^font-palette-values$/i;
const TRANSPARENT_PSEUDOS = new Set([':where', ':is', ':matches', ':-webkit-any', ':-moz-any']);

interface CssParent {
  type: string;
  name?: string;
  params?: string;
  selectors?: string[];
  parent?: CssParent;
}

const insideKeyframes = (rule: CssRule): boolean => {
  for (let parent = rule.parent as CssParent | undefined; parent; parent = parent.parent) {
    if (parent.type === 'atrule' && NO_SELECTOR_AT_RULES.test(parent.name ?? '')) return true;
  }
  return false;
};

/**
 * The selectors a rule really has: a nested rule is read as the browser reads it (`.a { .b {} }` is `:is(.a) .b`,
 * `body:has(&)` is `body:has(:is(.a))`), and a rule inside `@scope (.a)` is under `.a`.
 */
function resolvedSelectors(rule: CssRule): string[] {
  const own = rule.selectors;
  let parent = rule.parent as CssParent | undefined;
  while (parent && parent.type === 'atrule' && (parent.name ?? '').toLowerCase() !== 'scope') parent = parent.parent;
  if (!parent || parent.type === 'root' || parent.type === 'document') return own;
  if (parent.type === 'atrule') {
    const root = /^\s*\(([^)]*)\)/.exec(parent.params ?? '')?.[1];
    return root ? own.map((selector) => `:is(${root}) ${selector.replace(/:scope/g, `:is(${root})`)}`) : own;
  }
  const parents = resolvedSelectors(parent as unknown as CssRule);
  return own.flatMap((child) => parents.map((outer) => (child.includes('&') ? child.replace(/&/g, `:is(${outer})`) : `:is(${outer}) ${child}`)));
}

/** True when the selector can only match inside `.theme-<slug>`: the class (or an `:is()`/`:where()` of it) is in the chain, and nothing after it reaches a sibling of the root. */
function scoped(selector: selectorParser.Selector, className: string): boolean {
  let found = false;
  let inScopeCompound = false;
  for (const node of selector.nodes) {
    if (node.type === 'combinator') {
      if (inScopeCompound && ['+', '~'].includes(node.value.trim())) return false;
      inScopeCompound = false;
      continue;
    }
    if ((node.type === 'class' && node.value === className)
      || (node.type === 'pseudo' && TRANSPARENT_PSEUDOS.has(node.value.toLowerCase()) && node.nodes.length > 0 && node.nodes.every((inner) => scoped(inner, className)))) {
      found = true;
      inScopeCompound = true;
    }
  }
  return found;
}

/** True when the selector can match markup Queek draws on the checkout, sign-in or account flows (an escaped class name, or a class attribute pattern). */
function namesCoreFlow(selector: selectorParser.Selector): boolean {
  let hit = false;
  selector.walk((node) => {
    if (node.type === 'class' && CORE_FLOW_CLASSES.some((name) => node.value.toLowerCase().startsWith(name))) hit = true;
    if (node.type === 'attribute' && node.attribute.trim().toLowerCase() === 'class' && node.value !== undefined) {
      const value = node.value.replace(/^['"]|['"]$/g, '').toLowerCase();
      if (value.length >= 4 && node.operator !== '$=' && CORE_FLOW_CLASSES.some((name) => name.includes(value) || value.includes(name))) hit = true;
    }
  });
  return hit;
}

/** A stylesheet, or the text of a `<style>` element, as the CSS rules read it. */
interface CssSource {
  path: string;
  source: string;
  /** Lines before the CSS starts in its file (a `<style>` element sits somewhere in a Liquid file). */
  lineOffset: number;
}

interface ParsedCss {
  file: CssSource;
  rules: Array<{ selectors: string[]; line: number }>;
  imports: number[];
  /** In a `fonts/` stylesheet: the lines of anything that is not `@font-face`, a custom-properties-only rule or a comment. */
  notFontFace: number[];
  physical: number[];
  error: string | null;
}

const PHYSICAL = /^(?:margin|padding|border)-(?:left|right)(?:-[a-z]+)?$|^(?:left|right)$|^(?:border-(?:top|bottom)-(?:left|right)-radius)$/;

/** `parseCssFresh`, kept by the stylesheet's bytes (and what else it reads: a `fonts/` path, the lines before it). */
function parseCss(file: CssSource, memo?: ParseMemo): ParsedCss {
  const parsed = memoized(memo, `css:${file.path.startsWith('fonts/') ? 'fonts' : 'sheet'}:${file.lineOffset}`, file.source, () => parseCssFresh(file));
  return parsed.file === file ? parsed : { ...parsed, file };
}

function parseCssFresh(file: CssSource): ParsedCss {
  const parsed: ParsedCss = { file, rules: [], imports: [], notFontFace: [], physical: [], error: null };
  const line = (node: { source?: { start?: { line: number } } }): number => (node.source?.start?.line ?? 1) + file.lineOffset;
  try {
    // No `from` and no previous map: the parser reads nothing from disk, and its messages name no path of the checker's.
    const root = postcss.parse(file.source, { map: { prev: false } });
    if (file.path.startsWith('fonts/')) {
      // `@font-face`, and rules that only set custom properties (the theme's font stacks); css-scoped still holds every
      // such rule under `.theme-<slug>`.
      const customPropertiesOnly = (node: ChildNode): boolean => node.type === 'rule'
        && node.nodes.every((child) => child.type === 'comment' || (child.type === 'decl' && child.prop.startsWith('--')));
      for (const node of root.nodes) {
        if (node.type === 'comment' || (node.type === 'atrule' && node.name.toLowerCase() === 'font-face') || customPropertiesOnly(node)) continue;
        parsed.notFontFace.push(line(node));
      }
    }
    root.walk((node) => {
      if (node.type === 'atrule' && node.name.toLowerCase() === 'import') parsed.imports.push(line(node));
      if (node.type === 'rule' && !insideKeyframes(node)) parsed.rules.push({ selectors: resolvedSelectors(node), line: line(node) });
      if (node.type === 'decl') {
        const { prop, value } = node;
        if (PHYSICAL.test(prop) || (/^(?:text-align|float|clear)$/.test(prop) && /^(?:left|right)$/.test(value.trim()))) parsed.physical.push(line(node));
      }
    });
  } catch (error) {
    const syntax = error as Error & { reason?: string; line?: number };
    parsed.error = syntax.reason ? `${syntax.reason}${syntax.line ? ` at line ${syntax.line + file.lineOffset}` : ''}` : 'the stylesheet does not parse';
  }
  return parsed;
}

/** Liquid inside a `<style>` element is blanked (same length, same lines) so the CSS parser sees plain CSS: a value for an output, nothing for a tag. */
const blankLiquid = (text: string): string => text.replace(/{{[\s\S]*?}}|{%[\s\S]*?%}/g, (liquid) => liquid.replace(/[^\n]/g, liquid.startsWith('{{') ? '_' : ' '));

function cssSources(theme: LiquidTheme): CssSource[] {
  const sources: CssSource[] = theme.css.map((css) => ({ path: css.path, source: css.source, lineOffset: 0 }));
  for (const file of theme.files) {
    walkFile(file, (node) => {
      if (node.type === 'HtmlRawNode' && String(node.name).toLowerCase() === 'style' && typeof node.body?.value === 'string') {
        sources.push({ path: file.path, source: blankLiquid(node.body.value), lineOffset: lineOf(file.source, node.blockStartPosition?.end ?? 0) - 1 });
      }
    });
  }
  return sources;
}

const cssCache = new WeakMap<object, ParsedCss[]>();
function cssOf(theme: LiquidTheme): ParsedCss[] {
  let parsed = cssCache.get(theme);
  if (!parsed) {
    parsed = theme.files.length > 0 ? cssSources(theme).map((source) => parseCss(source, theme.memo)) : [];
    cssCache.set(theme, parsed);
  }
  return parsed;
}

const parseSelector = (text: string): selectorParser.Selector[] | null => {
  try {
    return selectorParser().astSync(text).nodes;
  } catch {
    return null;
  }
};

const shown = (selector: string): string => selector.trim().replace(/\s+/g, ' ').slice(0, 80);

export const cssScopedRule: Rule = {
  id: 'liquid/css-scoped',
  summary: 'every selector in the theme\'s CSS (files, <style> elements, linked stylesheets) sits under .theme-<slug>, so it cannot style checkout, sign-in or account pages',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    const className = `theme-${theme.slug}`;
    const findings: Finding[] = [];
    for (const link of theme.unreadableStylesheets) {
      findings.push(at(context, 'liquid/css-scoped', 'reject', link.file, link.line, `a stylesheet is loaded from ${link.href === 'no href' ? 'no address' : `\`${link.href.slice(0, 60)}\``}, which the checker cannot read, so its selectors are unchecked`,
        'Put the CSS in a file under `assets/` and load it with `<link rel="stylesheet" href="{{ \'file.css\' | asset_url }}">`.'));
    }
    for (const css of cssOf(theme)) {
      const where = css.file.path;
      if (css.error) {
        findings.push(at(context, 'liquid/css-scoped', 'reject', where, null, `the stylesheet does not parse: ${css.error}`, 'Fix the CSS syntax.'));
        continue;
      }
      for (const line of css.notFontFace) {
        findings.push(at(context, 'liquid/css-scoped', 'reject', where, line, 'a stylesheet under `fonts/` holds something other than `@font-face` rules and custom properties', 'Keep only `@font-face` rules, and rules under `.theme-<slug>` that set custom properties (`--font-stack: …`), in `fonts/`; put every other rule in a stylesheet under `assets/`.'));
      }
      for (const line of css.imports) {
        findings.push(at(context, 'liquid/css-scoped', 'reject', where, line, '`@import` loads CSS the checker cannot see, so its selectors are unchecked', 'Put those rules in this file, or list the file as its own stylesheet.'));
      }
      for (const rule of css.rules) {
        for (const text of rule.selectors) {
          const selectors = parseSelector(text);
          if (!selectors) {
            findings.push(at(context, 'liquid/css-scoped', 'reject', where, rule.line, `the selector \`${shown(text)}\` does not parse`, 'Fix the selector.'));
            continue;
          }
          const loose = selectors.find((selector) => !scoped(selector, className));
          if (loose) {
            findings.push(at(context, 'liquid/css-scoped', 'reject', where, rule.line, `\`${shown(String(loose))}\` is not under \`.${className}\`, so it styles outside the theme: every page, checkout and sign-in included`,
              `Start the selector with \`.${className}\` (or \`:where(.${className})\`); a sibling combinator (\`~\`, \`+\`) after it reaches outside the theme's root.`));
            break;
          }
        }
      }
    }
    return findings;
  },
};

export const noCoreFlowStylesRule: Rule = {
  id: 'liquid/no-core-flow-styles',
  summary: 'no selector for the checkout, sign-in or account markup Queek draws itself (escaped names and class patterns included)',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const findings: Finding[] = [];
    for (const css of cssOf(liquidTheme(context))) {
      for (const rule of css.rules) {
        for (const text of rule.selectors) {
          if (parseSelector(text)?.some(namesCoreFlow)) {
            findings.push(at(context, 'liquid/no-core-flow-styles', 'reject', css.file.path, rule.line, `\`${shown(text)}\` styles markup Queek owns on the checkout, sign-in and account flows`,
              'Remove the rule. Those pages take the store\'s brand colours and fonts from Queek; a theme does not restyle them.'));
            break;
          }
        }
      }
    }
    return findings;
  },
};

export const logicalPropertiesRule: Rule = {
  id: 'liquid/logical-properties',
  summary: 'CSS uses logical properties (margin-inline-start, inset-inline-end…) so right-to-left languages mirror without extra rules',
  kind: 'static',
  scope: 'theme',
  run(context) {
    return cssOf(liquidTheme(context))
      .filter((css) => css.physical.length > 0)
      .map((css) => at(context, 'liquid/logical-properties', 'warn', css.file.path, css.physical[0] ?? null,
        `${css.physical.length} physical left/right ${css.physical.length === 1 ? 'declaration' : 'declarations'} (first at line ${css.physical[0]}), which stay on the same side in a right-to-left language`,
        'Use `margin-inline-start`, `padding-inline-end`, `inset-inline-start`, `text-align: start`… where the layout should mirror.'));
  },
};

const gzip = (source: string): number => gzipSync(source).length;

export const assetSizeRule: Rule = {
  id: 'liquid/asset-size',
  summary: 'the theme\'s script stays small enough not to slow every page (10 KB gzip) and its CSS under 100 KB gzip',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    const findings: Finding[] = [];
    for (const script of theme.scripts) {
      const size = gzip(script.source);
      if (size > WARN_JS_GZIP_BYTES) findings.push(at(context, 'liquid/asset-size', 'warn', script.path, null, `the script is ${(size / 1024).toFixed(1)} KB gzip, over the ${(WARN_JS_GZIP_BYTES / 1000).toFixed(0)} KB that keeps a page fast`, 'Load heavy parts on interaction with a dynamic `import()`, or split them by page.'));
    }
    const cssTotal = theme.css.reduce((sum, css) => sum + gzip(css.source), 0);
    if (cssTotal > WARN_CSS_GZIP_BYTES) findings.push(at(context, 'liquid/asset-size', 'warn', theme.css[0]?.path ?? 'assets/theme.css', null, `the theme's CSS is ${(cssTotal / 1024).toFixed(1)} KB gzip in total, over ${(WARN_CSS_GZIP_BYTES / 1000).toFixed(0)} KB`, 'Remove rules no section uses.'));
    return findings;
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// browser scripts

const CALLS_THAT_TAKE_A_URL = new Set(['fetch', 'window.fetch', 'self.fetch', 'globalThis.fetch', 'navigator.sendBeacon']);
const CONSTRUCTORS_THAT_TAKE_A_URL = new Set(['Request', 'EventSource', 'WebSocket']);
const STORAGE = /(?:^|\.)(?:localStorage|sessionStorage)$/;

function stringValue(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  return null;
}

interface ScriptFacts {
  file: AssetFile;
  source: ts.SourceFile;
  line: (node: ts.Node) => number;
}

function scriptOf(file: AssetFile, memo?: ParseMemo): ScriptFacts {
  const kind = /\.[cm]?tsx$/i.test(file.path) ? ts.ScriptKind.TSX : /\.[cm]?ts$/i.test(file.path) ? ts.ScriptKind.TS : /\.jsx$/i.test(file.path) ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
  const source = memoized(memo, `script:${kind}`, file.source, () => ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, kind));
  return { file, source, line: (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 };
}

const scriptCache = new WeakMap<object, ScriptFacts[]>();
function scriptsOf(theme: ReturnType<typeof liquidTheme>): ScriptFacts[] {
  let parsed = scriptCache.get(theme);
  if (!parsed) {
    parsed = theme.scripts.map((script) => scriptOf(script, theme.memo));
    scriptCache.set(theme, parsed);
  }
  return parsed;
}

/**
 * A `file`-scope rule over the theme's browser scripts: `check` sees one parsed script, so its findings are a function
 * of that script's bytes and path, and the check's first-party flag.
 */
function scriptRule(id: string, summary: string, check: (context: ThemeContext, script: ScriptFacts) => Finding[]): Rule {
  return {
    id,
    summary,
    kind: 'static',
    scope: 'file',
    file: {
      accepts: (path) => path.startsWith('assets/') && SCRIPT_EXTENSION.test(path),
      run(context, path) {
        const source = context.read(path);
        return source === null ? [] : check(context, scriptOf({ path, source }, parseMemoOf(context)));
      },
    },
    run: (context) => scriptsOf(liquidTheme(context)).flatMap((script) => check(context, script)),
  };
}

function visit(node: ts.Node, each: (node: ts.Node) => void): void {
  each(node);
  ts.forEachChild(node, (child) => visit(child, each));
}

/** The module a statement imports: `import … from 'x'`, `require('x')` or `import('x')`. */
function importedModule(node: ts.Node): string | null {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier ? stringValue(node.moduleSpecifier) : null;
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) return stringValue(node.arguments[0]);
  return null;
}

/** The URL a call or constructor reaches for, when it is written out. */
function requestedUrl(node: ts.Node, source: ts.SourceFile): string | null {
  if (ts.isCallExpression(node)) {
    const callee = node.expression.getText(source);
    if (CALLS_THAT_TAKE_A_URL.has(callee)) return stringValue(node.arguments[0]);
    if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'open' && node.arguments.length >= 2) return stringValue(node.arguments[1]);
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && CONSTRUCTORS_THAT_TAKE_A_URL.has(node.expression.text)) return stringValue(node.arguments?.[0]);
  return null;
}

export const jsBoundaryRule = scriptRule(
  'liquid/js-boundary',
  'theme scripts never read sign-in tokens or cookies, never call checkout or account APIs, and import no server modules',
  (context, script) => {
    const findings: Finding[] = [];
    const report = (node: ts.Node, severity: 'reject' | 'warn', found: string, fix: string): void => {
      findings.push(at(context, 'liquid/js-boundary', severity, script.file.path, script.line(node), found, fix));
    };

    if (!isFirstParty(context) && !OUTSIDE_THEME_SCRIPTS_ALLOWED) {
      findings.push(at(context, 'liquid/js-boundary', 'reject', script.file.path, null, 'a theme Queek has not marked first-party ships no browser script yet: scripts open to outside themes once Queek serves them from their own host, under a strict policy',
        'Build the behaviour from `data-queek-action` bindings and CSS for now, and remove the file.'));
    }

    visit(script.source, (node) => {
      if ((ts.isPropertyAccessExpression(node) && node.name.text === 'cookie' && /(?:^|\.)document$/.test(node.expression.getText(script.source)))
        || (ts.isElementAccessExpression(node) && stringValue(node.argumentExpression) === 'cookie' && /(?:^|\.)document$/.test(node.expression.getText(script.source)))) {
        report(node, 'reject', '`document.cookie` is read or written; cookies hold the shopper\'s session', 'Remove it. A theme stores nothing about the shopper; use `Queek.cart` for the cart.');
      }
      const text = stringValue(node);
      // A literal that is the address of a request is reported once, by the request check below.
      const isRequestAddress = node.parent !== undefined && requestedUrl(node.parent, script.source) === text;
      if (text !== null && ts.isStringLiteralLike(node) && !isRequestAddress) {
        if (/queek_client_/i.test(text)) report(node, 'reject', `\`${text}\` is the key the shopper's sign-in token is stored under`, 'A theme never reads or writes sign-in tokens.');
        else if (SENSITIVE_API.test(text)) report(node, 'reject', `\`${text}\` is a checkout, sign-in or account API path, which themes may not call`, 'Link to the page instead (`/account`), or use `Queek.cart` for the cart.');
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const target = node.expression.expression.getText(script.source);
        const method = node.expression.name.text;
        if (STORAGE.test(target) && ['getItem', 'setItem', 'removeItem'].includes(method)) {
          const key = stringValue(node.arguments[0]);
          if (key !== null && TOKEN_KEY.test(key)) report(node, 'reject', `\`${target}.${method}('${key}')\` reaches a sign-in or session token`, 'A theme never reads or writes tokens.');
        }
        if (STORAGE.test(target) && method === 'key') report(node, 'reject', `\`${target}.key()\` walks everything in storage, tokens included`, 'Read only the keys your theme wrote itself.');
        if (target === 'Object' && ['keys', 'entries', 'values', 'assign'].includes(method) && node.arguments[0] && STORAGE.test(node.arguments[0].getText(script.source))) {
          report(node, 'reject', `\`Object.${method}(${node.arguments[0].getText(script.source)})\` walks everything in storage, tokens included`, 'Read only the keys your theme wrote itself.');
        }
      }
      if (ts.isForInStatement(node) && STORAGE.test(node.expression.getText(script.source))) report(node, 'reject', 'a `for…in` over browser storage walks tokens too', 'Read only the keys your theme wrote itself.');

      const url = requestedUrl(node, script.source);
      if (url !== null) {
        if (FLOW_PATH.test(url) || SENSITIVE_API.test(url)) report(node, 'reject', `a request to \`${url}\` reaches checkout, sign-in or account, which theme scripts may not`, 'Link to the page instead; the cart is `Queek.cart`.');
        else if (/^(?:https?:)?\/\//i.test(url)) report(node, 'warn', `a request to another host (\`${url.slice(0, 60)}\`) sends the shopper's IP and page to a third party`, 'Fetch from the store (`/api/...`), or load the data at build time.');
      }

      const specifier = importedModule(node);
      if (specifier !== null && (SERVER_ONLY_MODULES.has(specifier) || specifier.startsWith('node:'))) {
        report(node, 'reject', `\`${specifier}\` is a server-only module and cannot run in the browser`, 'Remove the import; theme scripts run in the browser only.');
      }
    });
    return findings;
  },
);

const CART_URL = /(?:^|\/)cart(?:\/|\.js|\?|$)|store\/cart/i;
const CART_STORE_IMPORT = /(?:^|\/)(?:cart-store|use-shop-cart|use-cart-sync)(?:\.|$)|@usequeek\/theme-kit\/(?:stores|hooks)\//;
const SAFE_METHODS = new Set(['GET', 'HEAD']);

function writesToCart(node: ts.Node, source: ts.SourceFile): boolean {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression.getText(source);
  const url = requestedUrl(node, source);
  if (url !== null && CART_URL.test(url)) {
    if (callee.endsWith('.open')) return !SAFE_METHODS.has((stringValue(node.arguments[0]) ?? 'GET').toUpperCase());
    const options = node.arguments[1];
    if (options && ts.isObjectLiteralExpression(options)) {
      return options.properties.some((property) => {
        if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) return false;
        return property.name.text === 'body' || (property.name.text === 'method' && !SAFE_METHODS.has((stringValue(property.initializer) ?? '').toUpperCase()));
      });
    }
    return callee === 'navigator.sendBeacon';
  }
  if (ts.isPropertyAccessExpression(node.expression) && STORAGE.test(node.expression.expression.getText(source))) {
    const method = node.expression.name.text;
    if (method === 'clear') return true;
    return (method === 'setItem' || method === 'removeItem') && /cart/i.test(stringValue(node.arguments[0]) ?? '');
  }
  return false;
}

export const cartUsesApiRule: Rule = {
  id: 'liquid/cart-uses-api',
  summary: 'the cart changes only through Queek.cart or data-queek-action, never by posting to cart URLs, writing the cart store or storage',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    const findings: Finding[] = [];
    const fix = 'Use `Queek.cart.add/change/update/clear`, or a `data-queek-action` binding, so the cart, its prices and checkout stay in step.';

    for (const script of scriptsOf(theme)) {
      visit(script.source, (node) => {
        const specifier = importedModule(node);
        if (specifier !== null && CART_STORE_IMPORT.test(specifier)) {
          findings.push(at(context, 'liquid/cart-uses-api', 'reject', script.file.path, script.line(node), `\`${specifier}\` is the cart's own store; writing to it skips the server's prices and the checkout hand-off`, fix));
        } else if (writesToCart(node, script.source)) {
          findings.push(at(context, 'liquid/cart-uses-api', 'reject', script.file.path, script.line(node), 'the script changes the cart with a request or a browser-storage write instead of `Queek.cart`', fix));
        }
      });
    }

    const cartFiles = ['templates/cart.liquid', 'sections/cart-drawer.liquid', 'sections/cart-items.liquid']
      .map((path) => theme.byPath.get(path))
      .filter((file): file is NonNullable<typeof file> => Boolean(file?.ast));
    const seen = new Set<string>();
    for (const root of cartFiles) {
      for (const file of closure(theme, root)) {
        if (seen.has(file.path)) continue;
        seen.add(file.path);
        walkFile(file, (node) => {
          if (!isElement(node)) return;
          const name = elementName(node);
          if (name === 'form') {
            const method = (attributeText(node, 'method') ?? 'get').trim().toLowerCase();
            const action = attributeText(node, 'action') ?? '';
            if ((method !== 'get' && method !== 'dialog') || CART_URL.test(action)) {
              findings.push(at(context, 'liquid/cart-uses-api', 'reject', file.path, null, 'a cart form posts to the server, which changes the cart behind Queek\'s back', fix));
            }
          }
          for (const attribute of attributesOf(node)) {
            if (attributeName(attribute) === 'href' && /^\/?cart\/(?:add|change|update|clear)\b/i.test(leadingText(attribute.value))) {
              findings.push(at(context, 'liquid/cart-uses-api', 'reject', file.path, null, 'a link changes the cart through a URL', fix));
            }
          }
        });
      }
    }
    return findings;
  },
};

export const cartChangeLoopRule = scriptRule(
  'liquid/cart-change-loop',
  'a cart:change handler does not call Queek.cart.get(): get() fires cart:change again and the page freezes',
  (context, script) => {
    const findings: Finding[] = [];
    visit(script.source, (node) => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || !['on', 'addEventListener'].includes(node.expression.name.text)) return;
      if (stringValue(node.arguments[0]) !== 'cart:change') return;
      const handler = node.arguments.find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
      if (!handler) return;
      visit(handler, (inner) => {
        if (ts.isCallExpression(inner) && /(?:^|\.)cart\.get$/.test(inner.expression.getText(script.source))) {
          findings.push(at(context, 'liquid/cart-change-loop', 'warn', script.file.path, script.line(inner), '`cart.get()` inside a `cart:change` handler fires `cart:change` again, which loops forever', 'Use the cart the event carries, or read it once outside the handler.'));
        }
      });
    });
    return findings;
  },
);

export const LIQUID_ASSET_RULES: Rule[] = [
  cssScopedRule, noCoreFlowStylesRule, logicalPropertiesRule, assetSizeRule, jsBoundaryRule, cartUsesApiRule, cartChangeLoopRule,
];
