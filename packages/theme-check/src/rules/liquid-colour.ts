import postcss from 'postcss';
import { LIQUID_PATH } from '../liquid/file-rule.js';
import {
  at, attributeName, attributesOf, elementName, isElement, liquidFileOf, liquidTheme, lineOf, walkFile, type LiquidFile,
} from '../liquid/source.js';
import type { Finding, Rule, ThemeContext } from '../types.js';
import { blankLiquid } from './liquid-assets.js';

const RULE = 'liquid/hardcoded-colour';

/** One colour written out in a theme file. */
export interface ColourSite {
  /** The file, relative to the theme, `/` on every OS. */
  path: string;
  line: number;
  /** The declaration or attribute it is in: `--rs-sale`, `background`, `fill`. */
  property: string;
  /** As written: `#D43F1F`, `rgba(255, 250, 240, .8)`, `tomato`. */
  literal: string;
  /**
   * `flagged`: a colour the merchant cannot change (a warning). `intentional`: the same, kept on purpose with a marker
   * (`reason` says why). `data-uri`: inside a `url(data:…)` image, reported apart and never a warning.
   */
  status: 'flagged' | 'intentional' | 'data-uri';
  /** Why it stays, from its `hardcoded-colour: intentional - <reason>` marker. */
  reason?: string;
  /** The `--brand-*` token a fix would most likely read. */
  token: string;
}

/** What one file holds: its colour sites, and the lines of markers that name no reason (they mark nothing). */
export interface ColourScan {
  sites: ColourSite[];
  unexplained: number[];
}

const NAMED = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque blanchedalmond blue blueviolet brown burlywood cadetblue '
  + 'chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki '
  + 'darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise '
  + 'darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod '
  + 'gray grey green greenyellow honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue '
  + 'lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray '
  + 'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple '
  + 'mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite '
  + 'navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink '
  + 'plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue '
  + 'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen black').split(' '));
/** Named colours whose role is plain: the fix names that token. */
const NAMED_ROLE: Record<string, string> = {
  red: '--brand-danger', crimson: '--brand-danger', firebrick: '--brand-danger', darkred: '--brand-danger', tomato: '--brand-danger', orangered: '--brand-danger',
  green: '--brand-success', forestgreen: '--brand-success', seagreen: '--brand-success', darkgreen: '--brand-success', limegreen: '--brand-success',
  orange: '--brand-warning', gold: '--brand-warning', goldenrod: '--brand-warning', darkorange: '--brand-warning', darkgoldenrod: '--brand-warning',
};
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOUR_FUNCTION = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)$/i;

/** Declarations that paint a colour (SVG presentation attributes included); a custom property is read whatever its name. */
const COLOUR_PROPERTY = /^(?:-webkit-)?(?:color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|border-image(?:-source)?|outline(?:-color)?|box-shadow|text-shadow|text-decoration(?:-color)?|text-emphasis(?:-color)?|caret-color|accent-color|column-rule(?:-color)?|fill|stroke|stop-color|flood-color|lighting-color|scrollbar-color|filter|backdrop-filter|mask(?:-image)?|text-fill-color|text-stroke(?:-color)?|tap-highlight-color)$/i;
/** Where a see-through dark colour is a scrim or a shadow, not a colour of the design. */
const SCRIM_PROPERTY = /^(?:-webkit-)?(?:background(?:-color|-image)?|box-shadow|text-shadow|filter|backdrop-filter|mask(?:-image)?)$|^--.*(?:shadow|scrim|overlay|backdrop|shade)/i;
const BACKGROUND = /^(?:-webkit-)?background(?:-color|-image)?$/i;
const SVG_COLOUR_ATTRIBUTE = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color']);
/** At or under this lightness (0-1), a see-through colour is dark: a scrim. */
const SCRIM_LIGHTNESS = 0.25;
/** Over this lightness, a see-through background is a light surface (a tint of the page), not a scrim. */
const SURFACE_LIGHTNESS = 0.85;

/**
 * `/*! hardcoded-colour: intentional - <reason> *\/` as a comment's whole text (`/* … *\/` too, and the same text in an HTML or
 * Liquid comment on markup). The `!` makes it a legal comment, which a minifier keeps before the rule that follows it.
 */
const MARKER = /^\s*!?\s*hardcoded-colour\s*:\s*intentional\b\s*(?:[-–—:]\s*)?([\s\S]*?)\s*$/i;
/** The comments that mark markup (an attribute): HTML and Liquid comments. A stylesheet's markers are read from its parse tree. */
const MARKUP_COMMENT = /<!--([\s\S]*?)-->|\{%-?\s*comment\s*-?%\}([\s\S]*?)\{%-?\s*endcomment\s*-?%\}/g;

// ---------------------------------------------------------------------------------------------------------------------
// values

type ValueNode =
  | { kind: 'word'; text: string; offset: number }
  | { kind: 'fn'; name: string; text: string; offset: number; args: ValueNode[][] };

/** A CSS value as words and functions (each function's arguments split at its own commas); strings are skipped and `url()` is kept whole. */
function parseValue(value: string): ValueNode[] {
  let index = 0;
  const parseList = (inFunction: boolean): ValueNode[][] => {
    const groups: ValueNode[][] = [[]];
    while (index < value.length) {
      const char = value[index] ?? '';
      if (char === ')' && inFunction) {
        index += 1;
        return groups;
      }
      if (char === ',') {
        groups.push([]);
        index += 1;
      } else if (char === '"' || char === '\'') {
        const end = value.indexOf(char, index + 1);
        index = end < 0 ? value.length : end + 1;
      } else if (/[\s/()]/.test(char)) {
        index += 1;
      } else {
        const start = index;
        while (index < value.length && !/[\s,/()"']/.test(value[index] ?? '')) index += 1;
        const word = value.slice(start, index);
        if (value[index] === '(') {
          index += 1;
          if (/^url$/i.test(word)) {
            const end = value.indexOf(')', index);
            index = end < 0 ? value.length : end + 1;
            groups.at(-1)?.push({ kind: 'fn', name: 'url', text: value.slice(start, index), offset: start, args: [] });
          } else {
            const args = parseList(true);
            groups.at(-1)?.push({ kind: 'fn', name: word.toLowerCase(), text: value.slice(start, index), offset: start, args });
          }
        } else {
          groups.at(-1)?.push({ kind: 'word', text: word, offset: start });
        }
      }
    }
    return groups;
  };
  return parseList(false).flat();
}

interface Literal {
  text: string;
  offset: number;
  /** Inside a `url(data:…)`. */
  dataUri: boolean;
}

/** The colour literals a value writes out: never a `var()` fallback, never a `color-mix()` partner of a `var()`. */
function literalsOf(value: string): Literal[] {
  const found: Literal[] = [];
  const visit = (nodes: ValueNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'word') {
        if (HEX.test(node.text) || NAMED.has(node.text.toLowerCase())) found.push({ text: node.text, offset: node.offset, dataUri: false });
        continue;
      }
      if (node.name === 'url') {
        if (/^url\(\s*['"]?data:/i.test(node.text)) {
          for (const match of node.text.matchAll(/(?:#|%23)(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi)) {
            found.push({ text: match[0].replace('%23', '#'), offset: node.offset + (match.index ?? 0), dataUri: true });
          }
        }
        continue;
      }
      const usesToken = /\bvar\(/i.test(node.text);
      if (COLOUR_FUNCTION.test(node.name)) {
        if (!usesToken) found.push({ text: node.text, offset: node.offset, dataUri: false });
        continue;
      }
      // The fallback of a token, and the partner a token is mixed with, follow the token.
      if (node.name === 'var' || node.name === 'env' || (node.name === 'color-mix' && usesToken)) continue;
      visit(node.args.flat());
    }
  };
  visit(parseValue(value));
  return found;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** A number or percentage of a colour function's arguments, as a fraction of `whole` (`50%` of 255, `.5` of 1). */
const amount = (text: string | undefined, whole: number): number => {
  if (text === undefined || text === 'none') return 0;
  const number = Number.parseFloat(text);
  if (Number.isNaN(number)) return Number.NaN;
  return text.endsWith('%') ? (number / 100) * whole : number;
};
const alphaOf = (text: string | undefined): number => (text === undefined ? 1 : amount(text, 1));

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number): number => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => 255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

/** What a literal is: its sRGB channels when it has them, its lightness (0-1) and alpha. */
interface Colour {
  rgb: Rgba | null;
  lightness: number;
  alpha: number;
  /** Pure white or pure black, whatever the alpha. */
  neutral: boolean;
}

function colourOf(literal: string): Colour | null {
  const text = literal.trim().toLowerCase();
  const fromRgb = (rgb: Rgba): Colour => {
    const max = Math.max(rgb.r, rgb.g, rgb.b) / 255;
    const min = Math.min(rgb.r, rgb.g, rgb.b) / 255;
    const round = [rgb.r, rgb.g, rgb.b].map(Math.round);
    return { rgb, lightness: (max + min) / 2, alpha: rgb.a, neutral: round.every((value) => value === 0) || round.every((value) => value === 255) };
  };
  if (HEX.test(text)) {
    const digits = text.slice(1);
    const full = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits;
    const channel = (at: number): number => Number.parseInt(full.slice(at, at + 2), 16);
    return fromRgb({ r: channel(0), g: channel(2), b: channel(4), a: full.length === 8 ? channel(6) / 255 : 1 });
  }
  if (text === 'white') return fromRgb({ r: 255, g: 255, b: 255, a: 1 });
  if (text === 'black') return fromRgb({ r: 0, g: 0, b: 0, a: 1 });
  if (NAMED.has(text)) return { rgb: null, lightness: 0.5, alpha: 1, neutral: false };
  const call = /^([a-z]+)\((.*)\)$/s.exec(text);
  if (!call) return null;
  const name = call[1] ?? '';
  const [channels = '', alphaText] = (call[2] ?? '').split('/');
  const parts = channels.split(/[\s,]+/).filter(Boolean);
  const alpha = alphaOf(alphaText?.trim() ?? parts[3]);
  if (name === 'rgb' || name === 'rgba') {
    return fromRgb({ r: amount(parts[0], 255), g: amount(parts[1], 255), b: amount(parts[2], 255), a: alpha });
  }
  if (name === 'hsl' || name === 'hsla') {
    const [r, g, b] = hslToRgb(Number.parseFloat(parts[0] ?? '0'), amount(parts[1]?.endsWith('%') ? parts[1] : `${parts[1]}%`, 1), amount(parts[2]?.endsWith('%') ? parts[2] : `${parts[2]}%`, 1));
    return fromRgb({ r, g, b, a: alpha });
  }
  if (name === 'hwb') {
    let white = amount(parts[1]?.endsWith('%') ? parts[1] : `${parts[1]}%`, 1);
    let black = amount(parts[2]?.endsWith('%') ? parts[2] : `${parts[2]}%`, 1);
    if (white + black > 1) [white, black] = [white / (white + black), black / (white + black)];
    const [r, g, b] = hslToRgb(Number.parseFloat(parts[0] ?? '0'), 1, 0.5).map((value) => (value / 255) * (1 - white - black) * 255 + white * 255);
    return fromRgb({ r: r ?? 0, g: g ?? 0, b: b ?? 0, a: alpha });
  }
  if (name === 'color' && parts[0] === 'srgb') {
    return fromRgb({ r: amount(parts[1], 1) * 255, g: amount(parts[2], 1) * 255, b: amount(parts[3], 1) * 255, a: alphaOf(alphaText?.trim()) });
  }
  // Lab-like spaces: lightness first (0-100 for lab/lch, 0-1 for the ok spaces), the rest is chroma.
  const scale = name.startsWith('ok') ? 1 : 100;
  const lightness = amount(parts[0], scale) / scale;
  const chromaless = name.endsWith('lch') ? amount(parts[1], 1) === 0 : amount(parts[1], 1) === 0 && amount(parts[2], 1) === 0;
  if (Number.isNaN(lightness)) return null;
  return { rgb: null, lightness, alpha, neutral: chromaless && (lightness <= 0 || lightness >= 1) };
}

/** The `--brand-*` token a colour most likely stands for: a status hue by its hue, else the role its property plays. */
function tokenFor(property: string, literal: string, colour: Colour | null): string {
  const named = NAMED_ROLE[literal.toLowerCase()];
  if (named) return named;
  const rgb = colour?.rgb;
  if (rgb) {
    const [r, g, b] = [rgb.r / 255, rgb.g / 255, rgb.b / 255];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const lightness = (max + min) / 2;
    const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(2 * lightness - 1));
    const hue = max === min ? 0 : max === r ? (60 * ((g - b) / (max - min)) + 360) % 360 : max === g ? 60 * ((b - r) / (max - min)) + 120 : 60 * ((r - g) / (max - min)) + 240;
    if (saturation >= 0.4 && lightness >= 0.2 && lightness <= 0.8) {
      if (hue < 18 || hue >= 345) return '--brand-danger';
      if (hue >= 30 && hue < 55) return '--brand-warning';
      if (hue >= 85 && hue < 170) return '--brand-success';
    }
  }
  const name = property.toLowerCase().replace(/^-webkit-/, '');
  if (name.startsWith('--')) {
    // A custom property says its role in its name: `--cko-ink`, `--card-line`, `--page-bg`.
    if (/muted|faint|subtle|secondary/.test(name)) return '--brand-text-muted';
    if (/ink|text|fg\b|foreground/.test(name)) return '--brand-text';
    if (/line|rule|border|divider|hairline|stroke/.test(name)) return '--brand-border';
    if (/surface|card|panel|tile|field/.test(name)) return '--brand-surface';
    if (/bg\b|background|canvas|paper|page/.test(name)) return '--brand-bg';
    return '--brand-accent';
  }
  if (/^(?:color|caret-color|text-fill-color|text-decoration|text-emphasis)/.test(name)) return '--brand-text';
  if (/^(?:border|outline|column-rule)/.test(name)) return '--brand-border';
  if (/^(?:background|box-shadow|backdrop)/.test(name)) return '--brand-surface';
  if (/^(?:fill|stroke|stop-color|flood-color|lighting-color)$/.test(name)) return '--brand-text';
  return '--brand-accent';
}

/** Null when the literal is exempt where it is written; else how the warning reads. */
function flaggedAs(property: string, literal: string, colour: Colour | null): string | null {
  const text = literal.toLowerCase();
  if (text === 'transparent' || text === 'currentcolor' || colour?.neutral) return null;
  if (!colour || colour.alpha >= 1) return 'a colour';
  if (colour.lightness <= SCRIM_LIGHTNESS && SCRIM_PROPERTY.test(property)) return null;
  return colour.lightness > SURFACE_LIGHTNESS && BACKGROUND.test(property) ? 'a light see-through surface' : 'a see-through colour';
}

// ---------------------------------------------------------------------------------------------------------------------
// files

interface Marker {
  from: number;
  to: number;
  reason: string;
}

/** The markup markers of a Liquid file: each covers the lines of its comment and the line after it. One with no reason covers nothing. */
function markupMarkersOf(source: string, unexplained: number[]): Marker[] {
  const markers: Marker[] = [];
  for (const match of source.matchAll(MARKUP_COMMENT)) {
    const body = match[1] ?? match[2] ?? '';
    const marker = MARKER.exec(body);
    if (!marker) continue;
    const from = lineOf(source, match.index ?? 0);
    const reason = (marker[1] ?? '').replace(/\s+/g, ' ').trim();
    if (reason === '') unexplained.push(from);
    else markers.push({ from, to: lineOf(source, (match.index ?? 0) + match[0].length) + 1, reason });
  }
  return markers;
}

interface Raw {
  property: string;
  line: number;
  literal: Literal;
  /** The reason of the stylesheet marker that covers it. */
  marked?: string;
  /** In a markup attribute: an HTML or Liquid comment marker on its line or the line above covers it. */
  markup?: boolean;
}

const lineIn = (node: postcss.Node, at: 'start' | 'end'): number => node.source?.[at]?.line ?? 1;

/**
 * Which declarations a stylesheet's markers cover. A marker before a rule (at the top level or in an at-rule) covers that one
 * rule's declarations: that is where a minifier keeps a `/*!` comment (inline, before the rule, all on one line), so the
 * same reading holds on a packaged sheet and its source. A marker inside a rule covers that rule's declarations on its
 * lines and the line after (a minifier drops it; a source check still reads it).
 */
function cssMarkers(root: postcss.Root, lineOffset: number, unexplained: number[]): Map<postcss.Declaration, string> {
  const marked = new Map<postcss.Declaration, string>();
  root.walkComments((comment) => {
    const marker = MARKER.exec(comment.text);
    if (!marker) return;
    const reason = (marker[1] ?? '').replace(/\s+/g, ' ').trim();
    if (reason === '') {
      unexplained.push(lineIn(comment, 'start') + lineOffset);
      return;
    }
    const parent = comment.parent;
    if (parent?.type === 'rule') {
      const [from, to] = [lineIn(comment, 'start'), lineIn(comment, 'end') + 1];
      parent.each((node) => {
        if (node.type === 'decl' && lineIn(node, 'start') >= from && lineIn(node, 'start') <= to) marked.set(node, reason);
      });
      return;
    }
    const next = comment.next();
    if (next?.type === 'rule') next.walkDecls((decl) => void marked.set(decl, reason));
  });
  return marked;
}

/** The literals of a stylesheet's declarations; a sheet that does not parse is `liquid/css-scoped`'s to report. */
function cssLiterals(css: string, lineOffset: number, into: Raw[], unexplained: number[], markup = false): void {
  let root: postcss.Root;
  try {
    root = postcss.parse(css, { map: { prev: false } });
  } catch {
    return;
  }
  const marked = cssMarkers(root, lineOffset, unexplained);
  root.walkDecls((decl) => {
    if (!decl.prop.startsWith('--') && !COLOUR_PROPERTY.test(decl.prop)) return;
    const start = lineIn(decl, 'start') + lineOffset;
    const before = `${decl.prop}${decl.raws.between ?? ':'}`;
    for (const literal of literalsOf(decl.value)) {
      into.push({ property: decl.prop, line: start + (before + decl.value.slice(0, literal.offset)).split('\n').length - 1, literal, marked: marked.get(decl), markup });
    }
  });
}

type AstNode = Parameters<Parameters<typeof walkFile>[1]>[0];

/** The source text of a node list (an attribute value), Liquid blanked so it reads as plain CSS. */
function sourceOf(file: LiquidFile, nodes: unknown): { text: string; start: number } | null {
  const list = (Array.isArray(nodes) ? nodes : []) as AstNode[];
  const start = list[0]?.position?.start;
  const end = list.at(-1)?.position?.end;
  return start === undefined || end === undefined ? null : { text: blankLiquid(file.source.slice(start, end)), start };
}

/** The literals of a Liquid file: `<style>` and `{% style %}` blocks, `style=""` and SVG colour attributes. `{% schema %}` is never read. */
function liquidLiterals(file: LiquidFile, into: Raw[], unexplained: number[]): void {
  walkFile(file, (node) => {
    const raw = node.type === 'HtmlRawNode' ? elementName(node) : node.type === 'LiquidRawTag' ? String(node.name) : null;
    if (raw === 'style' && typeof node.body?.value === 'string') {
      cssLiterals(blankLiquid(node.body.value), lineOf(file.source, node.blockStartPosition?.end ?? 0) - 1, into, unexplained);
      return;
    }
    if (!isElement(node)) return;
    for (const attribute of attributesOf(node)) {
      const name = attributeName(attribute);
      if (name !== 'style' && !SVG_COLOUR_ATTRIBUTE.has(name ?? '')) continue;
      const value = sourceOf(file, attribute.value);
      if (!value) continue;
      const line = lineOf(file.source, value.start);
      if (name === 'style') cssLiterals(`x{${value.text}}`, line - 1, into, unexplained, true);
      else for (const literal of literalsOf(value.text)) into.push({ property: name ?? '', line, literal, markup: true });
    }
  });
}

/** Every colour a theme file writes out (a stylesheet, or a Liquid file already parsed), flagged or not. */
export function colourScan(path: string, source: string, file?: LiquidFile): ColourScan {
  const raws: Raw[] = [];
  const unexplained: number[] = [];
  let markers: Marker[] = [];
  if (file) {
    if (!file.ast) return { sites: [], unexplained: [] };
    liquidLiterals(file, raws, unexplained);
    markers = markupMarkersOf(source, unexplained);
  } else {
    cssLiterals(source, 0, raws, unexplained);
  }
  unexplained.sort((a, b) => a - b);
  const sites: ColourSite[] = [];
  for (const { property, line, literal, marked, markup } of raws) {
    const colour = colourOf(literal.text);
    const token = tokenFor(property, literal.text, colour);
    if (literal.dataUri) {
      sites.push({ path, line, property, literal: literal.text, status: 'data-uri', token });
      continue;
    }
    if (flaggedAs(property, literal.text, colour) === null) continue;
    const reason = marked ?? (markup ? markers.find((candidate) => line >= candidate.from && line <= candidate.to)?.reason : undefined);
    sites.push(reason
      ? { path, line, property, literal: literal.text, status: 'intentional', reason, token }
      : { path, line, property, literal: literal.text, status: 'flagged', token });
  }
  return { sites, unexplained };
}

const isCss = (path: string): boolean => /\.css$/i.test(path);

function check(context: ThemeContext, path: string, source: string, file?: LiquidFile): Finding[] {
  const { sites, unexplained } = colourScan(path, source, file);
  const findings: Finding[] = [];
  for (const line of unexplained) {
    findings.push(at(context, RULE, 'warn', path, line, 'a `hardcoded-colour: intentional` marker names no reason, so it marks nothing', 'Say why the colour stays: `/*! hardcoded-colour: intentional - hairline between bands */`.'));
  }
  for (const site of sites) {
    if (site.status !== 'flagged') continue;
    const kind = flaggedAs(site.property, site.literal, colourOf(site.literal)) ?? 'a colour';
    findings.push(at(context, RULE, 'warn', path, site.line, `\`${site.property}: ${site.literal}\` is ${kind} the merchant cannot change`,
      `Read it from a token: \`var(${site.token}, ${site.literal})\`. A colour no token fits (a hairline, a photo backdrop) stays with \`/*! hardcoded-colour: intentional - <reason> */\` right before its rule (a rule of its own if the rest of the rule should still be checked).`));
  }
  return findings;
}

/**
 * Every colour site of a theme: what the rule reads (the Liquid files, then the theme's CSS), flagged, marked
 * intentional or inside a data URI, so a report can list what a theme keeps on purpose.
 */
export function hardcodedColourSites(context: ThemeContext): ColourSite[] {
  const theme = liquidTheme(context);
  return [
    ...theme.files.flatMap((file) => colourScan(file.path, file.source, file).sites),
    ...theme.css.flatMap((css) => colourScan(css.path, css.source).sites),
  ];
}

export const hardcodedColourRule: Rule = {
  id: RULE,
  summary: 'a colour in the theme\'s CSS or markup reads a token (`var(--brand-…, #fallback)`), so the merchant\'s colours reach it; a deliberate one is marked',
  kind: 'static',
  scope: 'file',
  file: {
    accepts: (path) => LIQUID_PATH.test(path) || isCss(path),
    run: (context, path, source) => (isCss(path) ? check(context, path, source) : check(context, path, source, liquidFileOf(context, path, source))),
  },
  run(context) {
    const theme = liquidTheme(context);
    return [
      ...theme.files.flatMap((file) => check(context, file.path, file.source, file)),
      ...theme.css.flatMap((css) => check(context, css.path, css.source)),
    ];
  },
};
