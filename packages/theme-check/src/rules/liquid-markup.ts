import { closestRuleId } from '../utils/closest-id.js';
import { liquidFileRule } from '../liquid/file-rule.js';
import type { Finding, Rule, ThemeContext } from '../types.js';
import {
  FILTERS, table, ISLAND_ARG, ISLAND_NAME, ISLANDS, REPARENTING_ELEMENTS, RESERVED_WORDS, TAGS, UNSUPPORTED_FILTER_PREFIXES,
  UNSUPPORTED_FILTER_REASONS, UNSUPPORTED_TAG_REASONS, MAX_COMPLEXITY, MAX_LIQUID_FILE_BYTES, MAX_NESTING_DEPTH, UPLOAD_NAME,
} from '../liquid/registry.js';
import {
  at, atNode, attributeName, attributesOf, attributeText, directAttributesOf, elementName, enclosingElements, isAttribute, isElement, leadingText,
  closure, liquidTheme, reaches, staticText, themeSlug, walk, walkFile, type LiquidFile, type LiquidTheme, type Node,
} from '../liquid/source.js';

/** A `theme`-scope rule that checks each parsed Liquid file against the rest of the tree (a snippet or an asset it names must exist). */
function perFileInTheme(id: string, summary: string, check: (context: ThemeContext, file: LiquidFile, theme: LiquidTheme) => Finding[]): Rule {
  return {
    id,
    summary,
    kind: 'static',
    scope: 'theme',
    run(context) {
      const theme = liquidTheme(context);
      return theme.files.flatMap((file) => (file.ast ? check(context, file, theme) : []));
    },
  };
}

const quoted = (text: string): string => `\`${text.replace(/\s+/g, ' ').slice(0, 80)}\``;

// ---------------------------------------------------------------------------------------------------------------------
// syntax

/** Tags whose arguments the parser reads; when it cannot, the renderer's strict mode fails the file the same way. */
const GRAMMAR_TAGS = new Set(['assign', 'capture', 'case', 'cycle', 'decrement', 'echo', 'for', 'if', 'increment', 'render', 'tablerow', 'unless']);
const GRAMMAR_BRANCHES = new Set(['elsif', 'when']);

export const syntaxErrorRule = liquidFileRule(
  'liquid/syntax-error',
  'every Liquid file parses: balanced tags and HTML, and arguments the strict renderer can read',
  (context, file) => {
    const findings: Finding[] = [];
    if (file.error) {
      findings.push(at(context, 'liquid/syntax-error', 'reject', file.path, file.error.line, `the file does not parse: ${file.error.message}`,
        'Close every tag and HTML element it opens (an element opened inside an `{% if %}` closes inside the same branch). The renderer fails the whole section on a syntax error.'));
      return findings;
    }
    walkFile(file, (node) => {
      const name = node.type === 'LiquidTag' ? node.name : node.type === 'LiquidBranch' && GRAMMAR_BRANCHES.has(node.name) ? node.name : null;
      if (!name || (node.type === 'LiquidTag' && !GRAMMAR_TAGS.has(name)) || typeof node.markup !== 'string' || node.markup.trim() === '') return;
      const hint = name === 'render' && node.markup.includes('|')
        ? 'The arguments of `render` take values, not filters: assign the filtered value first, then pass the variable.'
        : name === 'if' || name === 'elsif' || name === 'unless'
          ? 'Conditions chain `and`/`or` from right to left and `contains` takes a plain value: nest the `if` tags instead of combining the comparisons.'
          : 'Check the tag against the Liquid syntax; the renderer reads it in strict mode.';
      findings.push(atNode(context, 'liquid/syntax-error', 'reject', file, node, `\`{% ${name} %}\` has arguments the renderer cannot read: ${quoted(node.markup)}`, hint));
    });
    // `{{ … }}` is parsed as strictly as a tag: a word where a filter belongs, a doubled pipe, a missing name.
    walkFile(file, (node) => {
      if (node.type === 'LiquidVariableOutput' && typeof node.markup === 'string' && node.markup.trim() !== '') {
        findings.push(atNode(context, 'liquid/syntax-error', 'reject', file, node, `\`{{ ${node.markup.trim()} }}\` is not an expression the renderer can read`,
          'Check for two values side by side, a doubled `|`, or a filter with no name; the renderer fails the section on it.'));
      }
    });
    return findings;
  },
  false,
);

export const unsupportedTagFilterRule = liquidFileRule(
  'liquid/unsupported-tag-filter',
  'only the tags and filters the renderer has: no include, section, form, paginate, javascript or unknown filters',
  (context, file) => {
    const findings: Finding[] = [];
    walkFile(file, (node, ancestors) => {
      if ((node.type === 'LiquidTag' || node.type === 'LiquidRawTag') && typeof node.name === 'string' && !TAGS.has(node.name)) {
        const reason = UNSUPPORTED_TAG_REASONS[node.name] ?? `The renderer has no \`${node.name}\` tag; the tags it has are ${[...TAGS].filter((tag) => tag !== '#').join(', ')}.`;
        findings.push(atNode(context, 'liquid/unsupported-tag-filter', 'reject', file, node, `\`{% ${node.name} %}\` is not a tag the renderer has, so the page fails to render`, reason));
      }
      if (node.type === 'LiquidFilter' && typeof node.name === 'string' && !FILTERS.has(node.name)) {
        const family = UNSUPPORTED_FILTER_PREFIXES.find((prefix) => node.name.startsWith(prefix));
        const near = closestRuleId(node.name, FILTERS);
        const reason = UNSUPPORTED_FILTER_REASONS[node.name]
          ?? (family ? `The \`${family}*\` filters are not available.` : `Did you mean \`${near}\`? The filters are the standard Liquid ones plus ${['t', 'money', 'image_url', 'image_tag', 'asset_url', 'link_to', 'json', 'markdown'].join(', ')} and a few more (see the README).`);
        findings.push(atNode(context, 'liquid/unsupported-tag-filter', 'reject', file, node, `\`| ${node.name}\` is not a filter the renderer has, so the page fails to render`, reason, ancestors));
      }
    });
    return findings;
  },
);

export const reservedWordRule = liquidFileRule(
  'liquid/reserved-word',
  'no variable named empty, blank, true, false, nil or null: Liquid reads those as values',
  (context, file) => {
    const findings: Finding[] = [];
    const flag = (node: Node, name: string, how: string): void => {
      findings.push(atNode(context, 'liquid/reserved-word', 'reject', file, node, `${how} \`${name}\`, a word Liquid reads as a value, so the variable can never be read back`, `Rename the variable (\`${name}_value\`, \`is_${name}\`…).`));
    };
    walkFile(file, (node) => {
      if (node.type === 'LiquidTag' && node.name === 'assign' && RESERVED_WORDS.has(node.markup?.name)) flag(node, node.markup.name, 'assigns');
      if (node.type === 'LiquidTag' && node.name === 'capture' && RESERVED_WORDS.has(node.markup?.name)) flag(node, node.markup.name, 'captures into');
      if (node.type === 'LiquidTag' && (node.name === 'for' || node.name === 'tablerow') && RESERVED_WORDS.has(node.markup?.variableName)) flag(node, node.markup.variableName, 'loops with');
      if (node.type === 'LiquidTag' && node.name === 'render') {
        for (const arg of (node.markup?.args ?? []) as Node[]) if (RESERVED_WORDS.has(arg.name)) flag(node, arg.name, 'passes an argument named');
      }
    });
    return findings;
  },
);

// ---------------------------------------------------------------------------------------------------------------------
// attributes, scripts and escaping

/**
 * What an attribute name built with Liquid could become, judged from the text before its first piece of Liquid:
 * `aria-{{ k }}` and `data-al-{{ k }}` can never be a handler or a reserved name, `on{{ k }}`, `{{ k }}` and `data-{{ k }}` can.
 */
function dynamicNameRisk(name: unknown): 'handler' | 'reserved' | null {
  const prefix = leadingText(name).toLowerCase();
  if ('on'.startsWith(prefix) || prefix.startsWith('on')) return 'handler';
  if ('data-qk-'.startsWith(prefix) || prefix.startsWith('data-qk-')) return 'reserved';
  return null;
}

export const reservedAttributeRule = liquidFileRule(
  'liquid/reserved-attribute',
  'no data-qk-* attributes: the adapter owns them and strips a theme\'s',
  (context, file) => {
    const findings: Finding[] = [];
    walkFile(file, (node) => {
      if (!isAttribute(node)) return;
      const name = attributeName(node);
      if (name?.startsWith('data-qk-')) {
        findings.push(atNode(context, 'liquid/reserved-attribute', 'reject', file, node, `\`${name}\` is reserved for Queek's own markup (section wrappers, the engine marker, pending state); the splice removes it from a theme's output`,
          'Use another `data-` prefix of your own, or a `data-queek-*` behaviour binding from the runtime (for example `data-queek-action`).'));
      } else if (name === null && dynamicNameRisk(node.name) === 'reserved') {
        findings.push(atNode(context, 'liquid/reserved-attribute', 'reject', file, node, 'an attribute name is built with Liquid in a way that could spell a reserved `data-qk-*` name, which hides it from the check',
          'Write the attribute name out, one `{% if %}` branch per name.'));
      }
    });
    return findings;
  },
);

const ESCAPING_FILTERS = new Set(['escape', 'h', 'escape_once']);
/** Filters that leave JSON text intact (trimming, joining, replacing); the others (`slice`, `truncate`, `first`…) cut it up. */
const JSON_PRESERVING_FILTERS = new Set(['strip', 'lstrip', 'rstrip', 'strip_newlines', 'append', 'prepend', 'default', 'replace', 'replace_first', 'replace_last', 'remove', 'remove_first', 'remove_last', 'newline_to_br']);

/** True when a value comes out of these filters as JSON text: `json` is in the chain and only text-preserving filters follow it. */
function endsAsJson(filters: Node[]): boolean {
  const last = filters.map((filter) => filter.name).lastIndexOf('json');
  return last >= 0 && filters.slice(last + 1).every((filter) => JSON_PRESERVING_FILTERS.has(filter.name) || ESCAPING_FILTERS.has(filter.name));
}

const endsEscaped = (filters: Node[]): boolean => ESCAPING_FILTERS.has(filters.at(-1)?.name);

/** The value an output prints: `{{ … }}` and `{% echo … %}` (also inside `{% liquid %}`). */
function printedValue(node: Node): Node | null {
  if (node.type === 'LiquidVariableOutput' && node.markup?.type === 'LiquidVariable') return node.markup;
  if (node.type === 'LiquidTag' && node.name === 'echo' && node.markup?.type === 'LiquidVariable') return node.markup;
  return null;
}

/** True when a run of nodes prints a JSON value that is not escaped (not one only assigned or compared). */
function printsJson(nodes: unknown): boolean {
  let found = false;
  walk(nodes, (node) => {
    const value = printedValue(node);
    if (value && endsAsJson(value.filters ?? []) && !endsEscaped(value.filters ?? [])) found = true;
  });
  return found;
}

export const jsonInAttributeRule = liquidFileRule(
  'liquid/json-in-attribute',
  '`| json` only inside <script>, a single-quoted attribute, or followed by `| escape` (never in an unquoted attribute)',
  (context, file) => {
    const findings: Finding[] = [];
    // A variable that holds JSON: assigned from `| json` (and text-preserving filters), or captured around JSON output.
    const jsonVariables = new Set<string>();
    walkFile(file, (node) => {
      if (node.type === 'LiquidTag' && node.name === 'assign' && node.markup?.value && endsAsJson(node.markup.value.filters ?? []) && !endsEscaped(node.markup.value.filters ?? [])) jsonVariables.add(node.markup.name);
      if (node.type === 'LiquidTag' && node.name === 'capture' && printsJson(node.children)) jsonVariables.add(node.markup?.name);
    });

    walkFile(file, (node, ancestors) => {
      const value = printedValue(node);
      if (!value) return;
      const filters = (value.filters ?? []) as Node[];
      const expression = value.expression as Node;
      const direct = endsAsJson(filters);
      const viaVariable = expression?.type === 'VariableLookup' && expression.lookups.length === 0 && jsonVariables.has(expression.name);
      if (!direct && !viaVariable) return;
      // Inside a capture the JSON is being assembled, not printed: the captured variable is checked where it is output.
      if (ancestors.some((ancestor) => ancestor.type === 'LiquidTag' && ancestor.name === 'capture')) return;

      const escaped = endsEscaped(filters);
      const attribute = [...ancestors].reverse().find(isAttribute);
      let problem: string | null = null;
      if (attribute) {
        if (attribute.type === 'AttrUnquoted') problem = 'an unquoted attribute, where the first space in the JSON ends the value (escaping does not help)';
        else if (attribute.type === 'AttrDoubleQuoted' && !escaped) problem = 'a double-quoted attribute, where its own `"` ends the attribute and breaks the markup';
      } else {
        const element = [...ancestors].reverse().find(isElement);
        if (!(element && elementName(element) === 'script') && !escaped) problem = 'markup outside a `<script>` element or a single-quoted attribute, where JSON does not belong';
      }
      if (problem) {
        const via = direct ? '`| json`' : `\`${expression.name}\`, which holds JSON,`;
        findings.push(atNode(context, 'liquid/json-in-attribute', 'reject', file, node, `${via} is printed raw in ${problem}`,
          attribute?.type === 'AttrUnquoted' ? 'Quote the attribute: `data-x=\'{{ value | json }}\'` or `data-x="{{ value | json | escape }}"`.'
            : 'Add `| escape` (`data-x="{{ value | json | escape }}"`), use a single-quoted attribute, or put the JSON in `<script type="application/json">`.', ancestors));
      }
    });
    return findings;
  },
);

/** A browser drops tabs and newlines anywhere in a URL, and leading spaces and control characters, before reading its scheme. */
function withoutControlOrSpace(text: string): string {
  const kept = Array.from(text).filter((char) => ![9, 10, 13].includes(char.charCodeAt(0)));
  while (kept.length > 0 && (kept[0]?.charCodeAt(0) ?? 33) <= 32) kept.shift();
  return kept.join('');
}

const NAMED_ENTITIES = table<string>({ colon: ':', tab: '\t', newline: '\n', nbsp: ' ', lpar: '(', rpar: ')' });
function decodeEntities(text: string): string {
  return text.replace(/&#x([0-9a-f]+);?|&#(\d+);?|&([a-z]+);?/gi, (match: string, hex?: string, decimal?: string, name?: string) => {
    const code = hex ? Number.parseInt(hex, 16) : decimal ? Number.parseInt(decimal, 10) : null;
    if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    return NAMED_ENTITIES[(name ?? '').toLowerCase()] ?? match;
  });
}

/**
 * What an attribute value starts with once the browser has read it: its text with entities decoded, Liquid left out and
 * the literal of `{{ 'text' }}` put in, so `&#106;avascript:`, `java{{ '' }}script:` and `{{ 'javascript:…' }}` all read
 * as `javascript:`.
 */
function urlText(value: unknown): string {
  let text = '';
  for (const part of (Array.isArray(value) ? value : []) as Node[]) {
    if (part.type === 'TextNode') text += part.value;
    else if (part.type === 'LiquidVariableOutput' && part.markup?.type === 'LiquidVariable' && part.markup.expression?.type === 'String') text += String(part.markup.expression.value);
  }
  return withoutControlOrSpace(decodeEntities(text));
}

/** `{{ … }}` or `{% echo %}` written between an element's attributes (not inside one's value), through `{% if %}` branches too. */
function outputsAmongAttributes(element: Node): Node[] {
  const found: Node[] = [];
  const collect = (nodes: unknown): void => {
    for (const node of (Array.isArray(nodes) ? nodes : []) as Node[]) {
      if (node.type === 'LiquidVariableOutput' || (node.type === 'LiquidTag' && node.name === 'echo')) found.push(node);
      else if (node.type === 'LiquidTag' || node.type === 'LiquidBranch') collect(node.children);
    }
  };
  collect(element.attributes);
  return found;
}

const URL_ATTRIBUTES = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'data', 'cite', 'background', 'ping']);
const SCRIPT_SCHEME = /^(?:javascript|vbscript):/i;
const ACTIVE_STYLE = /url\(\s*['"]?\s*(?:javascript|vbscript):|expression\s*\(/i;

export const noInlineScriptRule = liquidFileRule(
  'liquid/no-inline-script',
  'no <script> but application/json, no on* handlers, srcdoc or script URLs, no names built with Liquid, no <base> or <meta http-equiv>',
  (context, file) => {
    const findings: Finding[] = [];
    const flag = (node: Node, found: string, fix: string, ancestors?: readonly Node[]): void => {
      findings.push(atNode(context, 'liquid/no-inline-script', 'reject', file, node, found, fix, ancestors));
    };
    walkFile(file, (node, ancestors) => {
      if (isElement(node)) {
        const name = elementName(node);
        if (name === null) {
          flag(node, 'an element name is built with Liquid, which hides it from the checks (`<{{ \'script\' }}>`)', 'Write the tag name out, one `{% if %}` branch per name (`{% if level == 2 %}<h2>…</h2>{% endif %}`).', ancestors);
          return;
        }
        if (name === 'script') {
          // The type must be written on the tag itself: a type only one `{% if %}` branch adds does not make the script data.
          const type = directAttributesOf(node).filter((attribute) => attributeName(attribute) === 'type').map((attribute) => staticText(attribute.value)?.trim().toLowerCase() ?? null)[0] ?? null;
          if (!type || !/^application\/json\s*(;.*)?$/.test(type)) {
            flag(node, '`<script>` is not allowed in a theme\'s markup: Queek serves pages under a strict script policy',
              'Put the script in `assets/theme.js`. Data for that script goes in `<script type="application/json" data-queek-json>{{ data | json }}</script>`.', ancestors);
          }
        }
        for (const stray of outputsAmongAttributes(node)) {
          flag(stray, 'a Liquid output sits among the element\'s attributes, so it can write any attribute (`<div {{ \'onclick\' }}="x()">`) past the checks', 'Write each attribute out, with `{% if %}` around it when it is conditional.', ancestors);
        }
        if (name === 'base') flag(node, '`<base>` changes where every relative link and script on the page points', 'Remove it; write the full path in each link.', ancestors);
        if (name === 'meta' && attributeText(node, 'http-equiv') !== null) flag(node, '`<meta http-equiv>` can redirect or reconfigure the page', 'Remove it; Queek owns the document head.', ancestors);
        if ((name === 'animate' || name === 'set') && /^(?:xlink:)?href$/i.test(attributeText(node, 'attributename') ?? '')) {
          flag(node, `\`<${name}>\` rewrites a link's address while the page runs, which can turn it into a script URL`, 'Remove the animation of `href`.', ancestors);
        }
        if (name === 'object' || name === 'embed') {
          const target = attributesOf(node).find((attribute) => attributeName(attribute) === (name === 'object' ? 'data' : 'src'));
          if (target && /^data:/i.test(urlText(target.value))) flag(node, `\`<${name}>\` loads a \`data:\` document, which can run script`, 'Link to a file under `assets/` instead.', ancestors);
        }
      }
      if (!isAttribute(node)) return;
      const name = attributeName(node);
      if (name === null) {
        if (dynamicNameRisk(node.name) === 'handler') flag(node, 'an attribute name is built with Liquid in a way that could spell a handler like `onclick`, which hides it from the checks', 'Write the attribute name out, one `{% if %}` branch per name, or keep a fixed prefix such as `aria-{{ key }}`.', ancestors);
        return;
      }
      if (/^on[a-z]/.test(name)) {
        flag(node, `\`${name}\` is an inline event handler, which Queek's script policy blocks`, 'Listen for the event in `assets/theme.js`, or use a `data-queek-action` binding.', ancestors);
      } else if (name === 'srcdoc') {
        flag(node, '`srcdoc` runs inline markup and is not allowed', 'Point the iframe at a URL with `src`.', ancestors);
      } else if (URL_ATTRIBUTES.has(name) && SCRIPT_SCHEME.test(urlText(node.value))) {
        flag(node, `\`${name}\` holds a \`javascript:\` URL, which runs script`, 'Use a real link, or a button that `assets/theme.js` listens to.', ancestors);
      } else if (name === 'style' && ACTIVE_STYLE.test(decodeEntities(((node.value ?? []) as Node[]).filter((part) => part.type === 'TextNode').map((part) => part.value).join(' ')))) {
        flag(node, '`style` holds a `javascript:` URL or `expression()`, which can run script', 'Remove it.', ancestors);
      }
    });
    return findings;
  },
);

/** An attribute value as text: Liquid output that is a literal is put in; any other output becomes a gap that could be any text. */
const GAP = '\uE000';
function valueWithGaps(value: unknown): string {
  let text = '';
  for (const part of (Array.isArray(value) ? value : []) as Node[]) {
    if (part.type === 'TextNode') text += part.value;
    else if (part.type === 'LiquidVariableOutput' && part.markup?.type === 'LiquidVariable' && part.markup.expression?.type === 'String' && (part.markup.filters ?? []).length === 0) text += String(part.markup.expression.value);
    else text += GAP;
  }
  return text;
}
/** `</noscript`, with a gap allowed between any two of its characters, so Liquid cannot split it past the check. */
const NOSCRIPT_CLOSE = new RegExp([...'</noscript'].join(`${GAP}*`), 'i');

const FOREIGN_PARENTS = new Set(['svg', 'math', 'noscript']);
const RAW_TEXT_ELEMENTS = new Set(['style', 'script', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);

export const noRawTextInForeignRule = liquidFileRule(
  'liquid/no-raw-text-in-foreign',
  'no <style>, <script>, <title>, <textarea>, <xmp>, <iframe>, <noembed>, <noframes> or <noscript> inside <svg>, <math> or <noscript>',
  (context, file) => {
    const findings: Finding[] = [];
    walkFile(file, (node, ancestors) => {
      const parents = enclosingElements(ancestors);
      if (isElement(node)) {
        const name = elementName(node);
        const inside = parents.filter((parent) => FOREIGN_PARENTS.has(parent)).at(-1);
        if (name && RAW_TEXT_ELEMENTS.has(name) && inside) {
          findings.push(atNode(context, 'liquid/no-raw-text-in-foreign', 'reject', file, node, `\`<${name}>\` inside \`<${inside}>\`: browsers read its content differently there, so the same markup means different things to the server and to the shopper`,
            name === 'title' ? 'Name the svg with `role="img"` and `aria-label` instead of a `<title>` child.' : `Move the \`<${name}>\` out of the \`<${inside}>\`.`));
        }
      }
      if (isAttribute(node) && parents.includes('noscript') && NOSCRIPT_CLOSE.test(valueWithGaps(node.value))) {
        findings.push(atNode(context, 'liquid/no-raw-text-in-foreign', 'reject', file, node, 'an attribute inside `<noscript>` contains `</noscript`, which ends the element early', 'Remove the text from the attribute value.'));
      }
    });
    return findings;
  },
);

// ---------------------------------------------------------------------------------------------------------------------
// islands

/** Reads `'name', key: value, …` from an `{% island %}` tag. */
function parseIsland(markup: string): { name: string | null; args: Array<{ key: string; value: string }>; raw: string } {
  const match = /^\s*(?:'([^']*)'|"([^"]*)")\s*(?:,([\s\S]*))?$/.exec(markup);
  if (!match) return { name: null, args: [], raw: markup };
  const args: Array<{ key: string; value: string }> = [];
  const rest = match[3] ?? '';
  // Arguments are `key: value` pairs; a value runs to the next top-level comma.
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let current = '';
  for (const char of rest) {
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current);
  for (const part of parts) {
    const pair = /^\s*([^\s:]+)\s*:\s*([\s\S]*?)\s*$/.exec(part);
    args.push(pair ? { key: pair[1] ?? '', value: pair[2] ?? '' } : { key: part.trim(), value: '' });
  }
  return { name: match[1] ?? match[2] ?? null, args, raw: markup };
}

function islandTags(file: LiquidFile): Array<{ node: Node; ancestors: readonly Node[] }> {
  const tags: Array<{ node: Node; ancestors: readonly Node[] }> = [];
  walkFile(file, (node, ancestors) => {
    if (node.type === 'LiquidTag' && node.name === 'island') tags.push({ node, ancestors });
  });
  return tags;
}

export const islandKnownRule = liquidFileRule(
  'liquid/island-known',
  'every {% island %} names an island Queek renders, passes scalar arguments it reads, and gives the ones it needs',
  (context, file) => {
    const findings: Finding[] = [];
    const rule = 'liquid/island-known';
    for (const { node } of islandTags(file)) {
      const markup = typeof node.markup === 'string' ? node.markup : '';
      const island = parseIsland(markup);
      if (island.name === null || !ISLAND_NAME.test(island.name)) {
        findings.push(atNode(context, rule, 'reject', file, node, `the island name must be a plain string in quotes: ${quoted(markup)}`, "Write `{% island 'powered-by' %}`; the name is resolved on the server before the page renders, so it cannot come from a variable."));
        continue;
      }
      const spec = ISLANDS[island.name];
      if (!spec) {
        const near = closestRuleId(island.name, Object.keys(ISLANDS));
        findings.push(atNode(context, rule, 'reject', file, node, `\`${island.name}\` is not an island Queek has`, `Did you mean \`${near}\`? The islands are ${Object.keys(ISLANDS).filter((name) => !ISLANDS[name]?.planned).join(', ')}.`));
        continue;
      }
      if (spec.planned) {
        findings.push(atNode(context, rule, 'warn', file, node, `\`${island.name}\` is documented but Queek's runtime does not render it yet, so it prints nothing`, 'Draw this part with your own markup and `Queek.cart` for now.'));
      }
      const given = new Set<string>();
      for (const { key, value } of island.args) {
        if (!ISLAND_ARG.test(key)) {
          findings.push(atNode(context, rule, 'reject', file, node, `\`${key}\` is not a valid island argument name`, 'Use lowercase letters, digits and underscores: `class_name`.'));
          continue;
        }
        given.add(key);
        if (/[|[{(]/.test(value.replace(/'[^']*'|"[^"]*"/g, ''))) {
          findings.push(atNode(context, rule, 'reject', file, node, `\`${key}: ${value}\` is not a scalar: an island takes a string, number, boolean or a variable that holds one, never a filter or a list`, 'Assign the value first and pass the variable.'));
        }
        if (!spec.args.includes(key)) {
          findings.push(atNode(context, rule, 'warn', file, node, `the \`${island.name}\` island does not read \`${key}\`, so it is dropped`, spec.args.length ? `It reads ${spec.args.map((arg) => `\`${arg}\``).join(', ')}.` : 'It takes no arguments.'));
        }
      }
      for (const required of spec.required ?? []) {
        if (!given.has(required)) {
          findings.push(atNode(context, rule, 'reject', file, node, `the \`${island.name}\` island needs \`${required}:\`; without it nothing is drawn`, island.name === 'app-blocks' ? "Pass `target: 'product'`." : 'Pass the product: `product: product.p_id`.'));
        }
      }
    }
    return findings;
  },
);

export const islandPlacementRule = liquidFileRule(
  'liquid/island-placement',
  'no {% island %} inside p, a, button, label, headings, table parts or select: the HTML parser moves it',
  (context, file) => {
    const findings: Finding[] = [];
    for (const { node, ancestors } of islandTags(file)) {
      const parents = enclosingElements(ancestors).filter((name) => REPARENTING_ELEMENTS.has(name));
      const inside = parents.at(-1);
      if (inside) {
        findings.push(atNode(context, 'liquid/island-placement', 'reject', file, node, `an island inside \`<${inside}>\` ends up somewhere else: the HTML parser closes or moves \`<${inside}>\` around block content, so the island lands outside it`,
          `Place the island next to the \`<${inside}>\` in a \`<div>\`, not inside it.`));
      }
    }
    return findings;
  },
);

// ---------------------------------------------------------------------------------------------------------------------
// structure the editor and the runtime depend on

const printsObject = (node: Node, name: string): boolean => node.type === 'LiquidVariableOutput' && node.markup?.expression?.type === 'VariableLookup' && node.markup.expression.name === name && node.markup.expression.lookups.length === 0;
const isContentForLayout = (node: Node): boolean => printsObject(node, 'content_for_layout');
const isContentForHeader = (node: Node): boolean => printsObject(node, 'content_for_header');
const SILENT_TOP_LEVEL_TAGS = new Set(['assign', 'capture', 'liquid', 'doc']);

/** Attributes the platform writes on a full layout's `<html>` and `<body>` at render: a theme's own would be overwritten. */
const PLATFORM_ATTRIBUTES = table<string[]>({ html: ['lang', 'dir', 'data-mode'], body: ['data-brand-root', 'style'] });

/** Crawler directives `content_for_header` prints from the store's robots setting: `robots`, these crawlers, and any `*bot` name. */
const CRAWLER_METAS = new Set(['robots', 'googlebot', 'googlebot-news', 'bingbot']);

/** A head tag only `content_for_header` prints (the store's SEO and the page's basics), named for the finding; null for any other. */
function platformHeadTag(node: Node): string | null {
  const name = elementName(node);
  const meta = (attributeText(node, 'name') ?? '').trim().toLowerCase();
  const property = (attributeText(node, 'property') ?? '').trim().toLowerCase();
  if (name === 'title') return '<title>';
  if (name === 'meta') {
    if (attributesOf(node).some((attribute) => attributeName(attribute) === 'charset')) return '<meta charset>';
    if (meta === 'description' || meta === 'viewport' || CRAWLER_METAS.has(meta) || meta.endsWith('bot')) return `<meta name="${meta}">`;
    if (/^(?:og|twitter):/.test(meta) || /^(?:og|twitter):/.test(property)) return `<meta ${meta ? 'name' : 'property'}="${meta || property}">`;
  }
  if (name === 'link') {
    const rel = (attributeText(node, 'rel') ?? '').toLowerCase().split(/\s+/);
    if (rel.includes('canonical')) return '<link rel="canonical">';
    if (rel.includes('alternate') && attributesOf(node).some((attribute) => attributeName(attribute) === 'hreflang')) return '<link rel="alternate" hreflang>';
  }
  return null;
}

/** The attributes that make a `<meta>` or `<link>` one of the platform's: built with Liquid, they cannot be checked. */
const DECIDING_ATTRIBUTES = new Set(['name', 'rel', 'property', 'http-equiv', 'charset', 'hreflang']);

/**
 * What a browser keeps in `<head>`: any other element, or text, closes the head there and moves everything after it (the
 * platform head included) into `<body>`. `<noscript>` and `<template>` are left out: inside one, the head is inert.
 */
const HEAD_METADATA = new Set(['meta', 'link', 'style', 'script', 'title', 'base']);
/**
 * Liquid in `<head>` that prints nothing (`SILENT_HEAD_TAGS`), or only what its branches print (`BRANCHING_TAGS`, each
 * branch checked like the head itself). Not `{% liquid %}`: its statements (`echo`, `render`) live in its markup and can print.
 */
const SILENT_HEAD_TAGS = new Set(['assign', 'capture', 'doc']);
const BRANCHING_TAGS = new Set(['if', 'unless', 'case', 'for']);
/** Elements whose content is never live markup: the page printed inside one would be inert or shown as text. */
const INERT_ELEMENTS = new Set(['noscript', 'template', 'textarea', 'title', 'style', 'script', 'iframe', 'noembed', 'noframes', 'xmp']);

/** The text of an element's `class` attributes (Liquid parts left out). */
const classText = (element: Node): string => attributesOf(element)
  .filter((attribute) => attributeName(attribute) === 'class')
  .flatMap((attribute) => (attribute.value as Node[]).filter((part) => part.type === 'TextNode').map((part) => part.value))
  .join(' ');
const hasThemeClass = (element: Node, slug: string): boolean => new RegExp(`(?:^|\\s)theme-${slug.replace(/[^a-z0-9-]/gi, '\\$&')}(?:\\s|$)`).test(classText(element));

/** HTML's own whitespace: a browser reads any other character (U+00A0, U+FEFF) as text, which closes `<head>`. */
const HTML_SPACE = /^[\t\n\f\r ]*$/;
/** The doctype the renderer reads as a full layout (storefront `FULL_LAYOUT`). */
const HTML_DOCTYPE = /^<!doctype[\t\n\f\r ]+html[\t\n\f\r >]/i;
/**
 * Whether the source between `nodes` (and from `from` to `to`) is HTML whitespace only. The parser drops a text node that
 * JavaScript's `trim()` empties, U+00A0 and U+FEFF included, so those are read from the source itself.
 */
function onlyHtmlSpaceBetween(source: string, nodes: readonly Node[], from: number, to: number): boolean {
  let cursor = from;
  for (const node of nodes) {
    const start = node.position?.start ?? cursor;
    if (!HTML_SPACE.test(source.slice(cursor, start))) return false;
    cursor = Math.max(cursor, node.position?.end ?? start);
  }
  return HTML_SPACE.test(source.slice(cursor, to));
}

/** Tags that can never print: `{% liquid %}` can (`echo`), so it is not one. */
const NEVER_PRINTING_TAGS = new Set(['assign', 'capture', 'doc']);

/**
 * Top-level nodes that print nothing: they may come before a fragment's root, or (`strict`: HTML whitespace only, and no tag
 * that could print) before a full layout's doctype and around its `<html>`.
 */
const isQuietTopLevel = (node: Node, strict: boolean): boolean => (node.type === 'TextNode' && (strict ? HTML_SPACE.test(node.value) : node.value.trim() === ''))
  || (node.type === 'LiquidRawTag' && (node.name === 'comment' || node.name === 'style' || node.name === 'doc'))
  || (node.type === 'LiquidTag' && (strict ? NEVER_PRINTING_TAGS : SILENT_TOP_LEVEL_TAGS).has(node.name))
  || node.type === 'HtmlComment';

/**
 * A full layout (`<!doctype html>` first): the theme's own document. One `<html>` holding `<head>` with
 * `{{ content_for_header }}` once, as a direct child among metadata elements only, and `<body class="theme-<slug>">` with
 * `{{ content_for_layout }}` once, as live markup. The attributes the platform writes and the head tags only
 * `content_for_header` prints are rejected.
 */
function fullLayoutFindings(context: ThemeContext, file: LiquidFile, roots: Node[], theme: LiquidTheme): Finding[] {
  const rule = 'liquid/layout-single-root';
  const slug = theme.slug;
  const findings: Finding[] = [];
  const reject = (node: Node | null, found: string, fix: string, where: LiquidFile = file): void => {
    findings.push(node ? atNode(context, rule, 'reject', where, node, found, fix) : at(context, rule, 'reject', where.path, null, found, fix));
  };
  const html = roots.length === 1 && elementName(roots[0]!) === 'html' ? roots[0]! : null;
  if (!html) {
    reject(null, 'a full layout (it starts with `<!doctype html>`) is one `<html>` element after the doctype', 'Write `<!doctype html><html><head>{{ content_for_header }}</head><body class="theme-<slug>">{{ content_for_layout }}</body></html>`.');
    return findings;
  }
  const part = (name: string): Node | null => ((html.children ?? []) as Node[]).find((node) => isElement(node) && elementName(node) === name) ?? null;
  const head = part('head');
  const body = part('body');
  if (!head || !body) reject(html, 'a full layout\'s `<html>` holds a `<head>` and a `<body>`', 'Write both, each with its closing tag.');
  const count = (root: unknown, test: (node: Node) => boolean): number => {
    let found = 0;
    walk(root, (node) => {
      if (test(node)) found += 1;
    });
    return found;
  };
  // content_for_header: once, and a direct child of <head> (inside an element, a Liquid tag or an attribute it is closed out or inert).
  const headers = count(file.ast, isContentForHeader);
  const direct = ((head?.children ?? []) as Node[]).filter(isContentForHeader).length;
  if (headers !== 1 || direct !== 1) {
    const found = headers === 0 ? 'the layout never prints `{{ content_for_header }}`' : headers > 1 ? '`{{ content_for_header }}` is printed more than once' : '`{{ content_for_header }}` is not a direct child of `<head>`';
    reject(null, found, 'Print `{{ content_for_header }}` exactly once, directly inside `<head>` (not in another element, a Liquid tag or an attribute): it carries the store\'s SEO, consent and the platform\'s scripts.');
  }
  // content_for_layout: once, in <body>, where the browser reads it as markup.
  const layouts: Array<readonly Node[]> = [];
  walkFile(file, (node, ancestors) => {
    if (isContentForLayout(node)) layouts.push(ancestors);
  });
  const inBody = body !== null && layouts.length === 1 && layouts[0]!.includes(body);
  if (layouts.length !== 1 || !inBody) {
    const found = layouts.length === 0 ? 'the layout never prints `{{ content_for_layout }}`' : layouts.length > 1 ? '`{{ content_for_layout }}` is printed more than once' : '`{{ content_for_layout }}` is outside `<body>`';
    reject(null, found, 'Print `{{ content_for_layout }}` exactly once, inside `<body>`.');
  } else if (layouts[0]!.some((node) => isAttribute(node) || (isElement(node) && INERT_ELEMENTS.has(elementName(node) ?? '')))) {
    reject(null, '`{{ content_for_layout }}` is inside an attribute or an element whose content is not live markup (`<template>`, `<noscript>`, `<textarea>`, …)', 'Print it as plain content of `<body>` or of an element such as `<div>` or `<main>`.');
  }
  for (const [element, name] of [[html, 'html'], [body, 'body']] as const) {
    if (!element) continue;
    for (const attribute of attributesOf(element)) {
      const attrName = attributeName(attribute);
      if (attrName !== null && PLATFORM_ATTRIBUTES[name]?.includes(attrName)) {
        reject(attribute, `\`${attrName}\` on \`<${name}>\` is the platform's: it writes the store's value there at render`, 'Remove it.');
      }
    }
  }
  const platformTags = (root: Node, where: LiquidFile): void => {
    walk(root, (node, ancestors) => {
      if (!isElement(node) || enclosingElements(ancestors).some((name) => name === 'svg' || name === 'math')) return;
      const tag = platformHeadTag(node);
      if (tag) reject(node, `\`${tag}\` is printed by \`{{ content_for_header }}\` from the store's own settings`, 'Remove it from the layout.', where);
    });
  };
  // A data script holding `<!--` and `<script` keeps a browser inside it past `</script>`: what follows (the platform head) becomes its text.
  walk(html, (node) => {
    if (node.type === 'HtmlRawNode' && node.name === 'script' && /<!--|<script/i.test(String(node.body?.value ?? ''))) {
      reject(node, 'a `<script>` whose text holds `<!--` or `<script` keeps the browser inside it past `</script>`, swallowing what follows', 'Write `<` in the script as `\\u003c`.');
    }
  });
  if (head) {
    headContent(head.children, file, 0, [head.blockStartPosition?.end ?? 0, head.blockEndPosition?.start ?? 0], head);
    platformTags(head, file);
  }
  if (body) platformTags(body, file);
  if (body && !hasThemeClass(body, slug)) {
    reject(body, `\`<body>\` has no \`theme-${slug}\` class, so no scoped theme CSS can match`, `Add \`class="theme-${slug}"\` to \`<body>\`.`);
  }
  return findings;

  /** `<head>` holds only metadata elements, whitespace, comments and Liquid that prints nothing else (a rendered snippet is read too). */
  function headContent(nodes: unknown, where: LiquidFile, depth: number, span: readonly [number, number], at: Node): void {
    const list = (Array.isArray(nodes) ? nodes : []) as Node[];
    if (!onlyHtmlSpaceBetween(where.source, list, span[0], span[1])) {
      reject(at, 'text in `<head>` (any character but space, tab or a line break: `&nbsp;` too) closes it: the browser moves it, and everything after it, into `<body>`', 'Remove the text, or move it into `<body>`.', where);
    }
    for (const node of list) {
      if (node.type === 'TextNode') {
        if (!HTML_SPACE.test(node.value)) reject(node, 'text in `<head>` (any character but space, tab or a line break: `&nbsp;` too) closes it: the browser moves it, and everything after it, into `<body>`', 'Remove the text, or move it into `<body>`.', where);
      } else if (isElement(node)) {
        const name = elementName(node);
        if (name === null) {
          reject(node, 'an element name in `<head>` is built with Liquid, so it cannot be checked', 'Write the tag name out.', where);
        } else if (!HEAD_METADATA.has(name)) {
          reject(node, `\`<${name}>\` in \`<head>\` ${name === 'noscript' || name === 'template' ? 'makes what it holds inert there' : 'closes it: the browser moves it, and everything after it, into `<body>`'}`, 'Keep only `<meta>`, `<link>`, `<style>` and data `<script>` in `<head>`; move the rest into `<body>`.', where);
        } else {
          // A rendered snippet's own tags (the layout's are walked below).
          const tag = where === file ? null : platformHeadTag(node);
          if (tag) reject(node, `\`${tag}\` is printed by \`{{ content_for_header }}\` from the store's own settings`, 'Remove it from the snippet.', where);
          for (const attribute of name === 'meta' || name === 'link' ? attributesOf(node) : []) {
            const attrName = attributeName(attribute);
            if (attrName === null || (DECIDING_ATTRIBUTES.has(attrName) && staticText(attribute.value) === null)) {
              reject(attribute, `\`<${name}>\`'s \`${attrName ?? 'dynamic'}\` attribute is built with Liquid, so whether the tag is one \`{{ content_for_header }}\` prints cannot be checked`, 'Write that attribute as plain text.', where);
            }
          }
        }
      } else if (node.type === 'LiquidVariableOutput') {
        if (!isContentForHeader(node)) reject(node, 'a Liquid output in `<head>` prints text, which closes it', 'Print it inside an element\'s attribute, or move it into `<body>`.', where);
      } else if (node.type === 'LiquidTag' && node.name === 'render') {
        const snippet = node.markup?.snippet?.type === 'String' ? theme.byPath.get(`snippets/${String(node.markup.snippet.value)}.liquid`) : undefined;
        if (!snippet?.ast || depth >= 3) reject(node, 'a snippet rendered in `<head>` cannot be read here, so what it prints cannot be checked', 'Render a snippet named with a plain string, or write its tags into the layout.', where);
        else headContent(snippet.ast.children, snippet, depth + 1, [0, snippet.source.length], node);
      } else if (node.type === 'LiquidTag' && SILENT_HEAD_TAGS.has(node.name)) {
        continue;
      } else if (node.type === 'LiquidTag' && BRANCHING_TAGS.has(node.name)) {
        for (const branch of (node.children ?? []) as Node[]) {
          const span: readonly [number, number] = [branch.blockStartPosition?.end ?? branch.position?.start ?? 0, branch.blockEndPosition?.start ?? branch.position?.end ?? 0];
          headContent(branch.type === 'LiquidBranch' ? branch.children : [branch], where, depth, span, node);
        }
      } else if (!(node.type === 'HtmlComment' || (node.type === 'LiquidRawTag' && (node.name === 'comment' || node.name === 'style' || node.name === 'doc')))) {
        reject(node, `\`${node.type === 'LiquidTag' ? `{% ${String(node.name)} %}` : node.type}\` in \`<head>\` may print text, which closes it`, 'Keep only metadata elements and Liquid that prints nothing in `<head>`.', where);
      }
    }
  }
}

export const layoutSingleRootRule: Rule = {
  id: 'liquid/layout-single-root',
  summary: 'layout/theme.liquid is one root element, carrying class theme-<slug>, around {{ content_for_layout }}, or a full document around content_for_header and content_for_layout',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    if (!theme.present) return [];
    const rule = 'liquid/layout-single-root';
    const file = theme.byPath.get('layout/theme.liquid');
    if (!file) return [at(context, rule, 'reject', 'layout/theme.liquid', null, 'the theme has Liquid files but no `layout/theme.liquid`', 'Add the layout: one root element, `class="theme-<slug>"`, around `{{ content_for_layout }}`.')];
    if (!file.ast) return [];

    const findings: Finding[] = [];
    const top = (file.ast.children ?? []) as Node[];
    const roots = top.filter(isElement);
    // A full layout is one whose output STARTS with the doctype (the renderer reads it so): only quiet nodes may come before it.
    const first = top.find((node) => !isQuietTopLevel(node, true));
    const isHtmlDoctype = (node: Node | undefined): boolean => node?.type === 'HtmlDoctype' && HTML_DOCTYPE.test(file.source.slice(node.position?.start ?? 0, node.position?.end ?? 0));
    // What the renderer reads: only HTML whitespace between the quiet nodes before the doctype (U+00A0 is text to it).
    const leading = first ? top.slice(0, top.indexOf(first)).filter((node) => node.type !== 'TextNode') : [];
    const full = isHtmlDoctype(first) && onlyHtmlSpaceBetween(file.source, leading, 0, first?.position?.start ?? 0);
    for (const node of top) {
      if (node.type !== 'HtmlDoctype') continue;
      if (node !== first || !onlyHtmlSpaceBetween(file.source, leading, 0, node.position?.start ?? 0)) {
        findings.push(atNode(context, rule, 'reject', file, node, '`<!doctype html>` is not the first thing the layout prints, so the layout is not read as a full document', 'Put the doctype first (only space, tab, line breaks, comments, `{% assign %}`, `{% capture %}` and `{% doc %}` before it), or remove it.'));
      } else if (!full) {
        findings.push(atNode(context, rule, 'reject', file, node, 'the doctype is not `<!doctype html>`, so the layout is not read as a full document', 'Write `<!doctype html>`.'));
      }
    }
    const loud = top.filter((node) => !isElement(node) && !isQuietTopLevel(node, full) && node.type !== 'HtmlDoctype');
    for (const node of loud) {
      findings.push(atNode(context, rule, 'reject', file, node, full ? 'there is content outside `<html>`' : 'there is content outside the root element; the adapter keeps only the root', full ? 'Move it into `<head>` or `<body>`.' : 'Move it inside the root element, or into the header or footer section.'));
    }
    if (full) return [...findings, ...fullLayoutFindings(context, file, roots, theme)];
    if (roots.length !== 1) {
      findings.push(at(context, rule, 'reject', file.path, null, roots.length === 0 ? 'the layout has no root element' : `the layout has ${roots.length} top-level elements; it must have exactly one`, 'Wrap everything in one element: `<div class="theme-<slug>">{{ content_for_layout }}</div>`.'));
    }
    const outputs: Node[] = [];
    walkFile(file, (node) => {
      if (isContentForLayout(node)) outputs.push(node);
    });
    if (outputs.length !== 1) {
      findings.push(at(context, rule, 'reject', file.path, null, outputs.length === 0 ? 'the layout never prints `{{ content_for_layout }}`' : '`{{ content_for_layout }}` is printed more than once', 'Print it exactly once, inside the root element.'));
    }
    const root = roots[0];
    if (root) {
      const name = elementName(root);
      if (name === null || ['html', 'head', 'body', 'script', 'style', 'svg'].includes(name) || root.type === 'HtmlVoidElement') {
        findings.push(atNode(context, rule, 'reject', file, root, `\`<${name ?? '…'}>\` cannot be the root: the platform owns the document, and the root must be an element that can hold the page`, 'Use a `<div>`, or start the layout with `<!doctype html>` to write the whole document around `{{ content_for_header }}` and `{{ content_for_layout }}`.'));
      }
      let hasContent = false;
      walk(root, (inner) => {
        if (isContentForLayout(inner)) hasContent = true;
      });
      if (outputs.length === 1 && !hasContent) {
        findings.push(atNode(context, rule, 'reject', file, root, '`{{ content_for_layout }}` is outside the root element', 'Move it inside the root.'));
      }
      for (const attribute of attributesOf(root)) {
        const attrName = attributeName(attribute);
        if (attrName === null || !(attrName === 'class' || attrName === 'id' || attrName.startsWith('data-'))) {
          findings.push(atNode(context, rule, 'reject', file, attribute, `the root's \`${attrName ?? 'dynamic'}\` attribute is dropped: only \`class\`, \`id\` and \`data-*\` survive on it`, 'Move the attribute to an element inside the root, or set it from `assets/theme.js`.'));
        }
      }
      if (!hasThemeClass(root, theme.slug)) {
        findings.push(atNode(context, rule, 'reject', file, root, `the root has no \`theme-${theme.slug}\` class, so no scoped theme CSS can match`, `Add \`class="theme-${theme.slug}"\` to the root element.`));
      }
    }
    return findings;
  },
};

const ANNOUNCEMENT_CLASS = /announcement/i;

function readsAnnouncement(node: Node): boolean {
  if (node.type === 'VariableLookup') {
    const path = [node.name, ...((node.lookups ?? []) as Node[]).map((lookup) => String(lookup.value))];
    return (path[0] === 'header' && path[1] === 'announcement') || (path[0] === 'settings' && path[1] === 'header' && path[2] === 'announcement');
  }
  return isAttribute(node) && attributeName(node) === 'data-queek-announcement';
}

const hasAnnouncementClass = (file: LiquidFile): boolean => {
  let found = false;
  walkFile(file, (node) => {
    if (isAttribute(node) && attributeName(node) === 'class' && ANNOUNCEMENT_CLASS.test(((node.value ?? []) as Node[]).filter((part) => part.type === 'TextNode').map((part) => part.value).join(' '))) found = true;
  });
  return found;
};

export const announcementClassRule: Rule = {
  id: 'liquid/announcement-class',
  summary: 'the announcement bar keeps a class containing "announcement": the editor finds the region by it',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    const findings: Finding[] = [];
    for (const file of theme.files) {
      let first: Node | null = null;
      walkFile(file, (node) => {
        if (!first && readsAnnouncement(node)) first = node;
      });
      // The class may sit in the file, in a snippet it renders, or on the section that renders the file.
      const carried = (candidate: LiquidFile): boolean => reaches(theme, candidate, hasAnnouncementClass);
      const bar = (): boolean => carried(file) || theme.files.some((caller) => caller.ast && closure(theme, caller).includes(file) && carried(caller));
      if (first && !bar()) {
        findings.push(atNode(context, 'liquid/announcement-class', 'reject', file, first, 'the file draws the header announcement, but no element has a class containing `announcement`; the merchant editor cannot select the bar',
          'Give the bar\'s container a class such as `class="al-announcement"` (any class containing the word).'));
      }
    }
    return findings;
  },
};

const hasProductMarker = (file: LiquidFile): boolean => {
  let found = false;
  walkFile(file, (node) => {
    if (isAttribute(node) && attributeName(node) === 'data-queek-product') found = true;
  });
  return found;
};

export const productMarkerRule: Rule = {
  id: 'liquid/product-marker',
  summary: 'every products--* section emits data-queek-product on each product it draws',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    return theme.files
      .filter((file) => file.dir === 'sections' && file.name.startsWith('products--') && file.ast)
      .filter((file) => !reaches(theme, file, hasProductMarker))
      .map((file) => at(context, 'liquid/product-marker', 'reject', file.path, null, 'the section never emits `data-queek-product` (itself or through a snippet it renders), so Queek cannot measure how many products it shows',
        'Put `data-queek-product="{{ product.p_id }}"` on the element of each product (the card).'));
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// references

export const missingSnippetRule = perFileInTheme(
  'liquid/missing-snippet',
  '{% render %} names a snippet that exists, as a quoted string',
  (context, file, theme) => {
    const findings: Finding[] = [];
    walkFile(file, (node) => {
      if (node.type !== 'LiquidTag' || node.name !== 'render' || node.markup?.type !== 'RenderMarkup') return;
      const snippet = node.markup.snippet as Node;
      if (snippet.type !== 'String') {
        findings.push(atNode(context, 'liquid/missing-snippet', 'reject', file, node, '`render` takes the snippet name as a quoted string, not a variable', "Write `{% render 'name' %}`."));
      } else if (!theme.byPath.has(`snippets/${snippet.value}.liquid`)) {
        findings.push(atNode(context, 'liquid/missing-snippet', 'reject', file, node, `\`snippets/${snippet.value}.liquid\` does not exist, so the page fails to render`, 'Add the snippet or fix the name.'));
      }
    });
    return findings;
  },
);

export const missingAssetRule = perFileInTheme(
  'liquid/missing-asset',
  '`| asset_url` names a file that exists under assets/',
  (context, file) => {
    const findings: Finding[] = [];
    walkFile(file, (node, ancestors) => {
      if (node.type !== 'LiquidVariable' || node.expression?.type !== 'String' || node.filters?.[0]?.name !== 'asset_url') return;
      const name = String(node.expression.value);
      if (!UPLOAD_NAME.test(name)) {
        findings.push(atNode(context, 'liquid/missing-asset', 'reject', file, node, `\`${name.slice(0, 60)}\` is not a plain file name in \`assets/\``, 'Name a file directly under `assets/`: letters, digits, `.`, `_` and `-`, with no folder or `..`.', ancestors));
      } else if (!context.exists(`assets/${name}`)) {
        findings.push(atNode(context, 'liquid/missing-asset', 'reject', file, node, `\`assets/${name}\` does not exist, so its URL answers 404`, 'Add the file under `assets/` or fix the name.', ancestors));
      }
    });
    return findings;
  },
);

// ---------------------------------------------------------------------------------------------------------------------
// size, depth, complexity, remote assets, image dimensions (warnings, like the checks they are modelled on)

export const maxFileSizeRule = liquidFileRule(
  'liquid/max-file-size',
  'a layout, section, snippet or template stays under 256 KB (its schema not counted)',
  (context, file) => {
    const bytes = Buffer.byteLength(file.source.replace(/{%-?\s*schema\s*-?%}[\s\S]*?{%-?\s*endschema\s*-?%}/g, ''));
    return bytes > MAX_LIQUID_FILE_BYTES
      ? [at(context, 'liquid/max-file-size', 'reject', file.path, null, `the file is ${Math.round(bytes / 1024)} KB, over the ${MAX_LIQUID_FILE_BYTES / 1024} KB limit`, 'Split it into snippets.')]
      : [];
  },
  false,
);

const NESTING_TAGS = new Set(['if', 'unless', 'for', 'case', 'tablerow']);

export const nestingDepthRule = liquidFileRule('liquid/nesting-depth', `no if, unless, for, case or tablerow nested more than ${MAX_NESTING_DEPTH} deep`, (context, file) => {
  const findings: Finding[] = [];
  walkFile(file, (node, ancestors) => {
    if (node.type !== 'LiquidTag' || !NESTING_TAGS.has(node.name)) return;
    const depth = ancestors.filter((ancestor) => ancestor.type === 'LiquidTag' && NESTING_TAGS.has(ancestor.name)).length + 1;
    if (depth === MAX_NESTING_DEPTH + 1) {
      findings.push(atNode(context, 'liquid/nesting-depth', 'warn', file, node, `a \`{% ${node.name} %}\` is nested ${depth} levels deep (the limit is ${MAX_NESTING_DEPTH})`, 'Flatten the logic with an early assign, or move the inner part to a snippet.'));
    }
  });
  return findings;
});

export const complexityRule = liquidFileRule('liquid/complexity', `a file's branches and loops add up to at most ${MAX_COMPLEXITY}`, (context, file) => {
  let complexity = 1;
  walkFile(file, (node, ancestors) => {
    if (node.type === 'LiquidTag' && ['if', 'unless', 'case', 'for', 'tablerow'].includes(node.name)) complexity++;
    if (node.type === 'LiquidBranch' && (node.name === 'elsif' || node.name === 'when')) complexity++;
    if (node.type === 'LogicalExpression') {
      const owner = [...ancestors].reverse().find((ancestor) => ancestor.type === 'LiquidTag' || ancestor.type === 'LiquidBranch');
      if (owner && (owner.name === 'if' || owner.name === 'unless' || owner.name === 'elsif')) complexity++;
    }
  });
  return complexity > MAX_COMPLEXITY
    ? [at(context, 'liquid/complexity', 'warn', file.path, null, `the file's branches and loops score ${complexity} (the limit is ${MAX_COMPLEXITY}), which makes it slow to render and hard to read`, 'Move parts into snippets.')]
    : [];
});

const REMOTE = /^(?:https?:)?\/\//i;
const REMOTE_ATTRIBUTES = table<string[]>({ img: ['src'], source: ['src', 'srcset'], video: ['src', 'poster'], audio: ['src'], link: ['href'], script: ['src'] });

export const remoteAssetRule = liquidFileRule('liquid/remote-asset', 'images, media and stylesheets come from the theme or the store, not from another host', (context, file) => {
  const findings: Finding[] = [];
  walkFile(file, (node) => {
    if (!isElement(node)) return;
    const name = elementName(node);
    const wanted = name ? REMOTE_ATTRIBUTES[name] : undefined;
    if (!wanted) return;
    for (const attribute of attributesOf(node)) {
      const attrName = attributeName(attribute);
      if (!attrName || !wanted.includes(attrName) || !REMOTE.test(leadingText(attribute.value).trim())) continue;
      if (name === 'link' && !/stylesheet|preload/i.test(attributeText(node, 'rel') ?? '')) continue;
      findings.push(atNode(context, 'liquid/remote-asset', 'warn', file, attribute, `\`<${name} ${attrName}>\` loads from another host, which adds a connection and a failure point to every page view`, 'Put the file under `assets/` and use `{{ \'file\' | asset_url }}`.'));
    }
  });
  return findings;
});

export const imgWidthAndHeightRule = liquidFileRule('liquid/img-width-and-height', 'a literal <img> has width and height, so the page does not shift when it loads', (context, file) => {
  const findings: Finding[] = [];
  walkFile(file, (node) => {
    if (!isElement(node) || elementName(node) !== 'img') return;
    const names = new Set(attributesOf(node).map(attributeName));
    if (!names.has('width') || !names.has('height')) {
      findings.push(atNode(context, 'liquid/img-width-and-height', 'warn', file, node, '`<img>` has no `width` and `height`, so the page shifts when the image loads', 'Add both, or draw the image with `| image_tag`, which writes them.'));
    }
  });
  return findings;
});

/**
 * A store photograph printed into a literal `<img>`, judged only on what cannot be anything else: an output that picks one of an
 * Image's sources (`image.sources.card.src`, `source.src`), reads an image object's `.url` (`c.image.url`, `product.images[1].url`,
 * `product.featured_image.url`) or runs `image_url`, or an address naming one of the store's sized copies (`-card.webp`). A setting
 * holding a plain address (`section.settings.image`), a variable named `src` and a theme's own files are not judged.
 */
const STORE_IMAGE_OUTPUT = /\|\s*image_url\b|\.sources\b|\bsources\[|\bsource\.src\b|\b(?:\w+_)?images?(?:\[[^\]]*\])?\.url\b/;
const SIZED_COPY = /-(?:thumb|card2x|card|w800|w1200|w1600|view)\.webp\b/;
const IMAGE_ADDRESS_ATTRIBUTES = new Set(['src', 'data-src']);

/** Whether an attribute's value shows a store photograph: its Liquid outputs (not `{% raw %}` text) and its literal text. */
function showsStorePhotograph(file: LiquidFile, value: unknown): boolean {
  for (const part of (Array.isArray(value) ? value : []) as Node[]) {
    if (part.type === 'TextNode' && SIZED_COPY.test(String(part.value))) return true;
    if (part.type !== 'LiquidVariableOutput') continue;
    const output = file.source.slice(part.position?.start ?? 0, part.position?.end ?? 0);
    if (!/\|\s*asset_url\b/.test(output) && (STORE_IMAGE_OUTPUT.test(output) || SIZED_COPY.test(output))) return true;
  }
  return false;
}

export const imgSrcsetRule = liquidFileRule(
  'liquid/img-srcset',
  'a store photograph is drawn with `| image_tag` (or carries the srcset and sizes of its Image), never one fixed copy',
  (context, file) => {
    const findings: Finding[] = [];
    walkFile(file, (node) => {
      if (!isElement(node) || elementName(node) !== 'img') return;
      const attributes = attributesOf(node);
      if (!attributes.some((attribute) => IMAGE_ADDRESS_ATTRIBUTES.has(attributeName(attribute) ?? '') && showsStorePhotograph(file, attribute.value))) return;
      const names = new Set(attributes.map(attributeName));
      const srcset = names.has('srcset') || names.has('data-srcset');
      const sizes = names.has('sizes') || names.has('data-sizes');
      if (srcset && sizes) return;
      const missing = srcset ? '`sizes`' : sizes ? '`srcset`' : '`srcset` and `sizes`';
      findings.push(atNode(context, 'liquid/img-srcset', 'reject', file, node,
        `\`<img>\` shows a store photograph with no ${missing}, so every screen gets one fixed copy: soft on a sharp screen, heavy on a small one`,
        "Draw it with `{{ image | image_tag: intent: 'card' }}`: it prints the Image's srcset and sizes. Name the intent for the box (`card`, `card2x`, `hero`; `section` for a photograph as wide as the screen), and pass `sizes:` when the box is not the intent's (a one-column phone grid is `(max-width: 560px) 100vw, …`). A hand-written `<img>` prints `image.sources.<intent>.srcset` and `.sizes` beside its `src`."));
    });
    return findings;
  },
);

/** The desktop the full-bleed check sizes against, and the CSS width from which DPR 2 needs more than the 1600 px copy. */
const DESKTOP_WIDTH = 1440;
const FULL_BLEED_CSS_WIDTH = 1200;

/**
 * The width a `sizes` string gives an image on a {@link DESKTOP_WIDTH} px screen: the first entry whose condition holds there
 * (`min-width`/`max-width` in px joined by `and`; an entry with any other condition is skipped), its length in px (`Npx`, `Nvw`,
 * or the vw and px terms of a `calc()`). Null when no entry can be read.
 */
export function desktopSizesWidth(sizes: string): number | null {
  for (const entry of sizes.split(',').map((part) => part.trim()).filter(Boolean)) {
    const condition = /^(\(.*\))\s+(\S.*)$/.exec(entry);
    const length = condition ? condition[2] : entry;
    if (condition) {
      const features = condition[1].split(/\s+and\s+/i).map((feature) => /^\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)$/i.exec(feature.trim()));
      if (features.some((feature) => !feature)) continue;
      if (!features.every((feature) => (feature![1].toLowerCase() === 'min' ? DESKTOP_WIDTH >= Number(feature![2]) : DESKTOP_WIDTH <= Number(feature![2])))) continue;
    }
    let width = 0;
    let read = false;
    for (const term of length.matchAll(/([+-]?)\s*(\d+(?:\.\d+)?)(vw|px)\b/g)) {
      const value = Number(term[2]) * (term[3] === 'vw' ? DESKTOP_WIDTH / 100 : 1);
      width += term[1] === '-' ? -value : value;
      read = true;
    }
    return read ? width : null;
  }
  return null;
}

export const fullBleedIntentRule = liquidFileRule(
  'liquid/full-bleed-image-intent',
  'an `image_tag` whose `sizes` is 1200 px or wider on a 1440 px desktop uses `intent: \'section\'`, the one intent whose srcset ends at the original',
  (context, file) => {
    const findings: Finding[] = [];
    walkFile(file, (node, ancestors) => {
      if (node.type !== 'LiquidFilter' || node.name !== 'image_tag') return;
      const named = new Map<string, Node>();
      for (const arg of (node.args ?? []) as Node[]) if (arg.type === 'NamedArgument' && typeof arg.name === 'string') named.set(arg.name, arg.value as Node);
      const sizes = named.get('sizes');
      const intent = named.get('intent');
      if (!sizes || sizes.type !== 'String' || (desktopSizesWidth(String(sizes.value)) ?? 0) < FULL_BLEED_CSS_WIDTH) return;
      if (intent && intent.type === 'String' && intent.value === 'section') return;
      const said = intent && intent.type === 'String' ? `\`intent: '${intent.value}'\`` : intent ? 'an intent chosen in Liquid' : 'the default `card` intent';
      findings.push(atNode(context, 'liquid/full-bleed-image-intent', 'warn', file, node,
        `\`| image_tag\` draws a photograph ${Math.round(desktopSizesWidth(String(sizes.value)) ?? 0)} CSS px wide on a 1440 px desktop (\`sizes: '${String(sizes.value).slice(0, 60)}'\`) with ${said}, whose srcset stops at 1600 px: at DPR 2 it needs twice that`,
        "Use `intent: 'section'`: its srcset runs w1200, w1600 and the original when that is wider. Keep the `sizes` that describes the crop.", ancestors));
    });
    return findings;
  },
);

// ---------------------------------------------------------------------------------------------------------------------
// theme variables

const STYLE_VAR_PROPERTY = /^--[a-z][a-z0-9-]{0,47}$/i;
/** The alphabet of a value (colours, lengths, numbers, `calc()`, keywords, `var(--x)`); the storefront keeps the same one. */
const STYLE_VAR_VALUE = /^[A-Za-z0-9 #%.,()+\-*/]{1,200}$/;
const STYLE_VAR_FORBIDDEN = /url\s*\(|image\s*\(|image-set\s*\(|src\s*\(|attr\s*\(|env\s*\(|expression|\/\*|\*\//i;
const PIECE = '\u0001';

export const styleVarsRule = liquidFileRule(
  'liquid/style-vars',
  '{% style %} only in layout/theme.liquid, holding only `.theme-<slug> { --name: value; }` rules with values from a short alphabet',
  (context, file) => {
    const findings: Finding[] = [];
    const slug = themeSlug(context);
    const fail = (node: Node, message: string, fix: string): void => {
      findings.push(atNode(context, 'liquid/style-vars', 'reject', file, node, message, fix));
    };
    walkFile(file, (node) => {
      if (node.type !== 'LiquidRawTag' || node.name !== 'style') return;
      if (file.path !== 'layout/theme.liquid') {
        fail(node, '`{% style %}` is for the layout only: it sets the theme\'s variables from its settings', 'Move it to `layout/theme.liquid`, or write the rules in a stylesheet under `assets/`.');
        return;
      }
      const body = String(node.body?.value ?? '');
      // Liquid tags (`if`, `assign`) shape the block and print nothing themselves; an output is one value.
      const text = body.replace(/\{%-?[\s\S]*?-?%\}/g, '').replace(/\{\{-?[\s\S]*?-?\}\}/g, PIECE);
      const selector = `.theme-${slug}`;
      let rest = text;
      const rules = /([^{}]*)\{([^{}]*)\}/g;
      let count = 0;
      for (const rule of text.matchAll(rules)) {
        count += 1;
        rest = rest.replace(rule[0], '');
        if (rule[1].trim() !== selector) {
          fail(node, `the \`{% style %}\` selector \`${rule[1].trim().slice(0, 60)}\` is not \`${selector}\`: this block sets variables on the theme root only`, `Write \`${selector} { --name: value; }\`; rules for the page go in a stylesheet under \`assets/\`.`);
          continue;
        }
        for (const declaration of rule[2].split(';')) {
          if (declaration.trim() === '') continue;
          const colon = declaration.indexOf(':');
          const property = colon < 0 ? '' : declaration.slice(0, colon).trim();
          const value = colon < 0 ? '' : declaration.slice(colon + 1).trim().split(PIECE).join('0');
          if (!STYLE_VAR_PROPERTY.test(property) || declaration.slice(0, colon).includes(PIECE)) {
            fail(node, `\`${declaration.trim().slice(0, 60)}\` in \`{% style %}\` is not a custom property declaration`, 'Declare variables only: `--dx-logo-h: {{ settings.header.logo_height }}px;`.');
          } else if (!STYLE_VAR_VALUE.test(value) || STYLE_VAR_FORBIDDEN.test(value)) {
            fail(node, `the value of \`${property}\` holds something a variable value may not: only letters, digits, spaces and \`# % . , ( ) + - * /\`, no \`url()\`, \`image-set()\`, \`attr()\`, quote, \`;\`, \`:\`, \`{\`, \`}\`, \`<\`, \`&\`, \`\\\`, \`@\` or comment`, 'Pass a number, a colour or a keyword, and write the unit after the output: `{{ settings.size }}px`.');
          }
        }
      }
      if (count === 0 || rest.trim() !== '') {
        fail(node, '`{% style %}` holds text outside a `.theme-<slug> { … }` rule', `Hold one rule, \`${selector} { --name: value; }\`.`);
      }
    });
    return findings;
  },
);

export const LIQUID_MARKUP_RULES: Rule[] = [
  syntaxErrorRule, unsupportedTagFilterRule, reservedWordRule, missingSnippetRule, missingAssetRule,
  jsonInAttributeRule, noInlineScriptRule, noRawTextInForeignRule, reservedAttributeRule,
  islandKnownRule, islandPlacementRule, layoutSingleRootRule, announcementClassRule, productMarkerRule,
  maxFileSizeRule, nestingDepthRule, complexityRule, remoteAssetRule, imgWidthAndHeightRule, imgSrcsetRule, fullBleedIntentRule, styleVarsRule,
];
