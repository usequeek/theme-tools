import { describe, expect, it } from 'vitest';
import { loadContext } from '../src/context.js';
import { hardcodedColourSites } from '../src/rules/liquid-colour.js';
import { LIQUID_WARNING_RULE_IDS } from '../src/rules/liquid.js';
import { check, found, theme } from './liquid-helpers.js';

const RULE = 'liquid/hardcoded-colour';
const css = (body: string): Record<string, string> => ({ 'assets/theme.css': `.theme-demo {\n${body}\n}\n` });
const section = (markup: string): Record<string, string> => ({ 'snippets/swatch.liquid': markup });
const messages = async (files: Record<string, string>): Promise<string[]> => found(await check(files, RULE));
const where = async (files: Record<string, string>): Promise<string[]> => (await check(files, RULE)).map((finding) => (finding.where ?? '').replace(/^.*\/demo\//, ''));

describe(RULE, () => {
  it('is a warning a project config may name', async () => {
    expect(LIQUID_WARNING_RULE_IDS).toContain(RULE);
    const findings = await check(css('--rs-sale: #D43F1F;'), RULE);
    expect(findings.map((finding) => finding.severity)).toEqual(['warn']);
  });

  it('names the declaration and the token to read it from', async () => {
    const [finding] = await check(css('--rs-sale: #D43F1F;'), RULE);
    expect(finding?.found).toBe('`--rs-sale: #D43F1F` is a colour the merchant cannot change');
    expect(finding?.fix).toContain('Read it from a token: `var(--brand-danger, #D43F1F)`.');
    expect(finding?.where).toMatch(/\/demo\/assets\/theme.css:2$/);
    expect(finding?.docs).toMatch(/#liquidhardcoded-colour$/);
  });

  it.each([
    ['a hex in a custom property', '--x: #C99068;', '`--x: #C99068`'],
    ['a short hex in a property', 'color: #abc;', '`color: #abc`'],
    ['an 8-digit hex', 'border-color: #C9906880;', '`border-color: #C9906880`'],
    ['rgb()', 'background: rgb(201, 144, 104);', '`background: rgb(201, 144, 104)`'],
    ['rgb() with a space syntax', 'outline-color: rgb(201 144 104);', '`outline-color: rgb(201 144 104)`'],
    ['hsl()', 'color: hsl(25 45% 60%);', '`color: hsl(25 45% 60%)`'],
    ['oklch()', 'fill: oklch(0.7 0.1 50);', '`fill: oklch(0.7 0.1 50)`'],
    ['lab()', 'stroke: lab(60 20 30);', '`stroke: lab(60 20 30)`'],
    ['a named colour', 'color: tomato;', '`color: tomato`'],
    ['a colour in a shorthand', 'border: 1px solid #9B6D4A;', '`border: #9B6D4A`'],
    ['a colour in a gradient', 'background-image: linear-gradient(#C99068, #BE865C);', '`background-image: #C99068`'],
    ['a colour in a shadow', 'box-shadow: 0 1px 2px #C99068;', '`box-shadow: #C99068`'],
    ['a colour mixed with another literal', 'color: color-mix(in oklab, #C99068 30%, #BE865C);', '`color: #C99068`'],
    ['a light see-through background', 'background: rgba(255, 250, 240, .8);', '`background: rgba(255, 250, 240, .8)` is a light see-through surface'],
    ['a mid-tone see-through colour', 'color: rgba(201, 144, 104, .5);', '`color: rgba(201, 144, 104, .5)` is a see-through colour'],
    ['a dark see-through colour outside a scrim', 'color: rgba(20, 17, 15, .6);', '`color: rgba(20, 17, 15, .6)`'],
    ['a near-black that is not black', 'background: #14110F;', '`background: #14110F`'],
  ])('flags %s', async (_name, body, expected) => {
    const found = await messages(css(body));
    expect(found.some((message) => message.startsWith(expected)), found.join(' | ')).toBe(true);
  });

  it('reports each literal of a declaration, at its own line', async () => {
    expect(await where(css('--a: #C99068; --b: #BE865C;\nbackground:\n  linear-gradient(#C99068,\n  #BE865C);'))).toEqual([
      'assets/theme.css:2', 'assets/theme.css:2', 'assets/theme.css:4', 'assets/theme.css:5',
    ]);
  });

  it('suggests the token whose role the colour plays', async () => {
    const fixes = (await check(css('--star: #E4A11B; --ok: #2E7D4F; --caramel: #C99068; color: #5C4634; border-color: #976A49; background: #B57E55;'), RULE))
      .map((finding) => /var\((--brand-[a-z-]+)/.exec(finding.fix)?.[1]);
    expect(fixes).toEqual(['--brand-warning', '--brand-success', '--brand-accent', '--brand-text', '--brand-border', '--brand-surface']);
  });

  it('reads the role of a custom property from its name', async () => {
    const fixes = (await check(css('--cko-ink: #101828; --cko-muted: #667085; --cko-line: #e9ebef; --card-surface: #f4f1ec; --cko-canvas: #f4f5f7;'), RULE))
      .map((finding) => /var\((--brand-[a-z-]+)/.exec(finding.fix)?.[1]);
    expect(fixes).toEqual(['--brand-text', '--brand-text-muted', '--brand-border', '--brand-surface', '--brand-bg']);
  });

  it.each([
    ['the fallback of a token', 'color: var(--brand-danger, #D43F1F);'],
    ['a nested fallback', 'color: var(--a, var(--brand-text, #5C4634));'],
    ['a color-mix() partner of a token', 'color: color-mix(in oklab, var(--brand-accent) 30%, #C99068);'],
    ['a relative colour from a token', 'color: oklch(from var(--brand-accent) l c h / .5);'],
    ['a colour function of a token', 'color: rgb(var(--rgb) / .5);'],
    ['#fff and #000', 'color: #fff; background: #000; border-color: #FFFFFF; outline-color: #000000;'],
    ['white, black, transparent, currentColor', 'color: white; background: black; border-color: transparent; fill: currentColor;'],
    ['pure black and white at any alpha', 'color: rgba(0, 0, 0, .5); border-color: rgb(255 255 255 / 40%); outline-color: #ffffff80; --x: #0008;'],
    ['a dark scrim as a background', 'background: rgba(20, 17, 15, .6);'],
    ['a dark scrim in a gradient', 'background-image: linear-gradient(transparent, rgba(18, 18, 18, .7));'],
    ['a dark shadow', 'box-shadow: 0 2px 8px rgba(42, 43, 39, .2); text-shadow: 0 1px 2px hsl(0 0% 10% / .4);'],
    ['a dark filter and mask', 'filter: drop-shadow(0 1px 2px rgba(20, 20, 20, .3)); mask-image: linear-gradient(rgba(10, 10, 10, .5), transparent);'],
    ['a dark see-through custom property named for a shadow', '--card-shadow: 0 1px 2px rgba(20, 20, 20, .3); --overlay: rgba(18, 18, 18, .5);'],
    ['a data URI', 'background-image: url("data:image/svg+xml,%3Csvg fill=\'%23C99068\'%3E%3C/svg%3E");'],
    ['a colour in a declaration that paints none', 'font-family: Tan, serif; animation-name: red; grid-area: gold;'],
    ['a colour in a comment', '/* #C99068 */ margin: 0;'],
  ])('does not flag %s', async (_name, body) => {
    expect(await messages(css(body))).toEqual([]);
  });

  describe('in Liquid', () => {
    it.each([
      ['a style attribute', '<p style="color: #C99068">x</p>', '`color: #C99068`'],
      ['a style attribute with an output in it', '<p style="width: {{ w }}px; background: #C99068">x</p>', '`background: #C99068`'],
      ['an SVG fill', '<svg viewBox="0 0 1 1"><path fill="#C99068" d="M0 0"/></svg>', '`fill: #C99068`'],
      ['an SVG stroke', '<svg viewBox="0 0 1 1"><path stroke="tomato" d="M0 0"/></svg>', '`stroke: tomato`'],
      ['an SVG stop-color', '<svg viewBox="0 0 1 1"><linearGradient id="g"><stop stop-color="#BE865C"/></linearGradient></svg>', '`stop-color: #BE865C`'],
      ['a <style> element', '<style>.theme-demo .s { color: #C99068; }</style>', '`color: #C99068`'],
    ])('flags %s', async (_name, markup, expected) => {
      const found = await messages(section(markup));
      expect(found.some((message) => message.startsWith(expected)), found.join(' | ')).toBe(true);
    });

    it('flags a colour in the layout\'s {% style %} block', async () => {
      const layout = '{% style %}.theme-demo { --x: #C99068; }{% endstyle %}<div class="theme-demo">{{ content_for_layout }}</div>';
      expect(await messages({ 'layout/theme.liquid': layout })).toEqual(['`--x: #C99068` is a colour the merchant cannot change']);
    });

    it('reports the line of the attribute', async () => {
      expect(await where(section('<div>\n  <p\n    style="color: #C99068">x</p>\n</div>'))).toEqual(['snippets/swatch.liquid:3']);
    });

    it.each([
      ['a schema default', '<p>x</p>\n{% schema %}{"name":"S","settings":[{"type":"color","id":"c","label":"C","default":"#C99068"}]}{% endschema %}'],
      ['a token in a style attribute', '<p style="color: var(--brand-accent, #C99068)">x</p>'],
      ['an SVG drawn in the current colour', '<svg viewBox="0 0 1 1"><path fill="currentColor" stroke="none" d="M0 0"/></svg>'],
      ['a colour from a setting', '<p style="color: {{ settings.c }}">x</p>'],
      ['a colour in a Liquid comment', '{% comment %}<p style="color: #C99068">{% endcomment %}<p>x</p>'],
      ['a colour in plain text', '<p>Our colour is #C99068</p>'],
    ])('does not flag %s', async (_name, markup) => {
      expect(await messages(section(markup))).toEqual([]);
    });

    it('is silent on a file that does not parse (liquid/syntax-error reports it)', async () => {
      expect(await messages(section('<p style="color: #C99068">{% if x %}</p>'))).toEqual([]);
    });
  });

  describe('the intentional marker', () => {
    it('marks the declaration on the line below it', async () => {
      expect(await messages(css('/* hardcoded-colour: intentional - the hairline has no colour setting */\n--rule: #9B6D4A;'))).toEqual([]);
    });

    it('marks the declaration on its own line', async () => {
      expect(await messages(css('--rule: #9B6D4A; /* hardcoded-colour: intentional - hairline */'))).toEqual([]);
    });

    it('marks the line after a comment that runs over two lines', async () => {
      expect(await messages(css('/* hardcoded-colour: intentional - the hairlines between\n   bands have no colour setting */\n--rule: #9B6D4A;'))).toEqual([]);
    });

    it('marks only its line and the next', async () => {
      expect(await where(css('/* hardcoded-colour: intentional - hairline */\n--a: #9B6D4A;\n--b: #3B2715;'))).toEqual(['assets/theme.css:4']);
    });

    it('works as a legal comment, /*! … */', async () => {
      expect(await messages(css('/*! hardcoded-colour: intentional - the hairline has no colour setting */\n--rule: #9B6D4A;'))).toEqual([]);
    });

    it('before a rule, covers every declaration of that rule and nothing after it', async () => {
      const sheet = '/*! hardcoded-colour: intentional - photo backdrop */\n.theme-demo .a {\n  background: #14110F;\n\n  color: #9B6D4A;\n}\n.theme-demo .b { color: #BE865C; }\n';
      expect(await where({ 'assets/theme.css': sheet })).toEqual(['assets/theme.css:7']);
    });

    it('on a minified sheet, where the marker sits before its rule on the one line, covers only that rule', async () => {
      const sheet = '.theme-demo .a{color:#C99068}/*! hardcoded-colour: intentional - photo backdrop */.theme-demo .b{color:#9B6D4A;border-color:#3B2715}.theme-demo .c{color:#BE865C}\n';
      expect(await messages({ 'assets/theme.css': sheet })).toEqual([
        '`color: #C99068` is a colour the merchant cannot change',
        '`color: #BE865C` is a colour the merchant cannot change',
      ]);
    });

    it('before an at-rule, covers nothing', async () => {
      const sheet = '/*! hardcoded-colour: intentional - too wide */\n@media (min-width: 1px) { .theme-demo .a { color: #9B6D4A; } }\n';
      expect(await messages({ 'assets/theme.css': sheet })).toHaveLength(1);
    });

    it('works in a Liquid file as an HTML or a Liquid comment', async () => {
      expect(await messages(section('<!-- hardcoded-colour: intentional - brand mark colours -->\n<svg viewBox="0 0 1 1"><path fill="#C99068" d="M0 0"/></svg>'))).toEqual([]);
      expect(await messages(section('{% comment %}hardcoded-colour: intentional - brand mark{% endcomment %}\n<p style="color: #C99068">x</p>'))).toEqual([]);
    });

    it('needs a reason: one with none marks nothing and is itself a warning', async () => {
      const findings = await check(css('/* hardcoded-colour: intentional */\n--rule: #9B6D4A;'), RULE);
      expect(found(findings)).toEqual([
        'a `hardcoded-colour: intentional` marker names no reason, so it marks nothing',
        '`--rule: #9B6D4A` is a colour the merchant cannot change',
      ]);
      expect(await messages(css('/* hardcoded-colour: intentional - */\n--rule: #9B6D4A;'))).toHaveLength(2);
    });

    it('is the whole comment: a comment that only mentions it marks nothing', async () => {
      expect(await messages(css('/* see the hardcoded-colour: intentional - rule */\n--rule: #9B6D4A;'))).toHaveLength(1);
    });

    it('is listed with its reason by hardcodedColourSites', async () => {
      const dir = theme(css('/* hardcoded-colour: intentional - hairline */\n--rule: #9B6D4A;\n--sale: #D43F1F;\nbackground: url("data:image/svg+xml,%3Csvg fill=\'%23C99068\'/%3E");'));
      const sites = hardcodedColourSites(await loadContext(dir));
      expect(sites.map(({ path, line, property, literal, status, reason }) => ({ path, line, property, literal, status, reason }))).toEqual([
        { path: 'assets/theme.css', line: 3, property: '--rule', literal: '#9B6D4A', status: 'intentional', reason: 'hairline' },
        { path: 'assets/theme.css', line: 4, property: '--sale', literal: '#D43F1F', status: 'flagged', reason: undefined },
        { path: 'assets/theme.css', line: 5, property: 'background', literal: '#C99068', status: 'data-uri', reason: undefined },
      ]);
    });
  });

  it('is silent on the clean fixture', async () => {
    expect(await messages({})).toEqual([]);
  });
});
