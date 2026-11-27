import { describe, expect, it } from 'vitest';
import { check, found } from './liquid-helpers.js';

/**
 * Hostile and awkward markup, CSS and script, one fixture per way a theme can get past (or be wrongly stopped by) a
 * rule. The renderer's splice removes most of these at render time; the checker has to tell the author first.
 */

const card = (source: string): Record<string, string> => ({ 'snippets/card.liquid': source });
const css = (source: string): Record<string, string> => ({ 'assets/theme.css': source });

type Case = [name: string, files: Record<string, string | null>, count: number, message?: string];

function table(rule: string, flagged: Case[], passing: Array<[string, Record<string, string | null>]>): void {
  it.each(flagged)('flags %s', async (_name, files, count, message) => {
    const findings = await check(files, rule);
    expect(findings, JSON.stringify(found(findings))).toHaveLength(count);
    if (message) expect(found(findings).join('\n')).toContain(message);
  });
  it.each(passing)('passes %s', async (_name, files) => {
    expect(found(await check(files, rule))).toEqual([]);
  });
}

describe('liquid/no-inline-script: ways round a script ban', () => {
  table('liquid/no-inline-script', [
    ['a script inside {% raw %}', card('{% raw %}<script>alert(1)</script>{% endraw %}'), 1],
    ['a handler inside {%- raw -%}', card('{%- raw -%}<img src=x onerror="x()">{%- endraw -%}'), 1, 'onerror'],
    ['an attribute name built with Liquid', card('<div {{ \'onclick\' }}="x()"></div>'), 1, 'sits among the element'],
    ['a half-built handler name', card("<div on{{ 'click' }}=\"x()\"></div>"), 1, 'attribute name is built with Liquid'],
    ['an element name built with Liquid', card("<{{ 'script' }}>alert(1)</{{ 'script' }}>"), 1, 'element name is built with Liquid'],
    ['a heading level built with Liquid', card('<h{{ level }}>x</h{{ level }}>'), 1, 'element name is built with Liquid'],
    ['a name that could start with on', card("<div o{{ 'nclick' }}=\"x()\"></div>"), 1],
    ['a name that is only Liquid plus a suffix', card("<div {{ 'x' }}-y=\"1\"></div>"), 1],
    ['a name built with Liquid inside svg', card("<svg><{{ 'style' }}>a{}</{{ 'style' }}></svg>"), 1],
    ['an entity-hidden scheme (decimal)', card('<a href="&#106;avascript:alert(1)">x</a>'), 1, 'javascript:'],
    ['an entity-hidden scheme (hex, no semicolon)', card('<a href="&#x6a avascript:alert(1)">x</a>'), 0],
    ['an entity colon', card('<a href="javascript&colon;alert(1)">x</a>'), 1],
    ['a scheme split by Liquid', card("<a href=\"java{{ '' }}script:alert(1)\">x</a>"), 1],
    ['a scheme printed as a literal', card("<a href=\"{{ 'javascript:alert(1)' }}\">x</a>"), 1],
    ['an uppercase <SVG> with a handler', card('<SVG><g ONLOAD="x()"></g></SVG>'), 1],
    ['an uppercase <SVG> with a style', card('<SVG><style>a{}</style></SVG>'), 0],
    ['a script made data by one branch only', card('<script {% if a %}type="application/json"{% endif %}>alert(1)</script>'), 1],
    ['<base>', card('<base href="https://evil.test/">'), 1, '<base>'],
    ['<meta http-equiv>', card('<meta http-equiv="refresh" content="0;url=https://x.test">'), 1],
    ['an svg <animate> of href', card('<svg><a><animate attributeName="href" to="javascript:alert(1)"/></a></svg>'), 1, 'rewrites a link'],
    ['an svg <set> of xlink:href', card('<svg><a><set attributeName="xlink:href" to="javascript:alert(1)"/></a></svg>'), 1],
    ['a style attribute with a script URL', card('<div style="background:url(javascript:alert(1))"></div>'), 1],
    ['a style attribute with expression()', card('<div style="width:expression(alert(1))"></div>'), 1],
    ['an <object> with a data: document', card('<object data="data:text/html,<script>alert(1)</script>"></object>'), 1],
    ['an <embed> with a data: document', card('<embed src="data:text/html;base64,AAAA">'), 1],
  ], [
    ['a heading written out per branch', card('{% if level == 2 %}<h2>x</h2>{% else %}<h3>x</h3>{% endif %}')],
    ['a script that is data on the tag itself', card('<script type="application/json" data-x>{{ x | json }}</script>')],
    ['the word javascript in text and a plain link', card('<a href="/javascript-guide">javascript: not a scheme here</a>')],
    ['an aria name with a Liquid tail', card('<div aria-{{ key }}="x"></div>')],
    ['a data-al name with a Liquid tail', card('<div data-al-{{ key }}="x"></div>')],
    ['a base-looking class and a plain style', card('<div class="base" style="color:red"></div>')],
  ]);
});

describe('liquid/reserved-attribute and liquid/no-raw-text-in-foreign: hidden names and parents', () => {
  table('liquid/reserved-attribute', [
    ['a data-qk name split by Liquid', card("<div data-{{ 'qk' }}-x></div>"), 1, 'built with Liquid'],
    ['a data-qk attribute inside {% raw %}', card('{% raw %}<div data-qk-h="1"></div>{% endraw %}'), 1],
    ['data- followed by Liquid, which could be data-qk-', card('<div data-{{ k }}="1"></div>'), 1, 'could spell a reserved'],
    ['a name that could start with data-q', card('<div data-q{{ k }}="1"></div>'), 1],
  ], [
    ['an ordinary data name built with no Liquid', card('<div data-x-qk="1"></div>')],
    ['aria and data-al names with a Liquid tail', card('<div aria-{{ key }}="x" data-al-{{ key }}="y"></div>')],
  ]);
  table('liquid/no-raw-text-in-foreign', [
    ['</noscript split by a literal Liquid output', card("<noscript><img title=\"</nos{{ '' }}cript><img onerror=x>\" alt=\"\"></noscript>"), 1],
    ['</noscript split by an unknown Liquid output', card('<noscript><img title="</{{ x }}noscript>" alt=""></noscript>'), 1],
    ['</noscript after a Liquid output in a noscript attribute', card('<noscript><img title="{{ x }}</noscript><img onerror=x>" alt=""></noscript>'), 1],
    ['an uppercase <SVG> with a <style>', card('<SVG><style>a{}</style></SVG>'), 1],
    ['a <style> inside svg inside {% raw %}', card('{% raw %}<svg><style>a{}</style></svg>{% endraw %}'), 1],
  ], []);
});

describe('liquid/syntax-error: {{ }} is read as strictly as a tag', () => {
  table('liquid/syntax-error', [
    ['a doubled pipe', card('{{ product.title | | upcase }}'), 1, 'not an expression the renderer can read'],
    ['two values side by side', card('{{ a b }}'), 1],
    ['a filter with no name', card('{{ a | }}'), 1],
  ], [
    ['filters with arguments', card("{{ a | append: 'x' | t: n: 1 }}")],
    ['an empty output', card('{{ }}')],
  ]);
});

describe('liquid/json-in-attribute: every way to print JSON', () => {
  table('liquid/json-in-attribute', [
    ['{% echo | json %} in a double-quoted attribute', card('<div data-x="{% echo x | json %}"></div>'), 1],
    ['{% liquid echo | json %} in a double-quoted attribute', card('<div data-x="{% liquid\n echo x | json\n%}"></div>'), 1],
    ['json | escape in an unquoted attribute', card('<div data-x={{ x | json | escape }}></div>'), 1, 'first space'],
    ['a variable assigned from json | strip', card('{% assign d = x | json | strip %}<div data-x="{{ d }}"></div>'), 1],
    ['json in text, with a message that does not talk about attributes', card('<p>{{ x | json }}</p>'), 1, 'does not belong'],
    ['a json variable in an unquoted attribute, escaped', card('{% assign d = x | json %}<div data-x={{ d | escape }}></div>'), 1],
  ], [
    ['an assigned json variable escaped where printed', card('{% assign d = x | json %}<div data-x="{{ d | escape }}"></div>')],
    ['an assigned json variable in a script', card('{% assign d = x | json %}<script type="application/json">{{ d }}</script>')],
    ['json | h in a double-quoted attribute', card('<div data-x="{{ x | json | h }}"></div>')],
    ['a sliced json (a type sniff, not JSON text)', card('{% assign k = x | json | slice: 0 %}<div data-k="{{ k }}"></div>')],
  ]);
});

describe('liquid/announcement-class: the class may sit on the caller', () => {
  const reads = { 'snippets/bar.liquid': '<p>{{ header.announcement.messages | first }}</p>' };
  table('liquid/announcement-class', [
    ['a bar with no class anywhere', { ...reads, 'sections/header--minimal.liquid': "{% render 'bar' %}\n{% schema %}{ \"name\": \"M\" }{% endschema %}" }, 1],
  ], [
    ['the class on the section that renders the snippet', { ...reads, 'sections/header--minimal.liquid': "<div class=\"x-announcement\">{% render 'bar' %}</div>\n{% schema %}{ \"name\": \"M\" }{% endschema %}" }],
    ['the class on a caller two levels up', { ...reads, 'snippets/top.liquid': "<div class=\"announcement\">{% render 'bar' %}</div>", 'sections/header--minimal.liquid': "{% render 'top' %}\n{% schema %}{ \"name\": \"M\" }{% endschema %}" }],
  ]);
});

describe('liquid/css-scoped and liquid/no-core-flow-styles: CSS wherever it is written', () => {
  table('liquid/css-scoped', [
    ['a <style> element in a section', card('<style>body{display:none}</style>'), 1, '`body` is not under'],
    ['a <style> element with Liquid in it', card('<style>.theme-demo a { color: {{ color }} } {% if x %}body { x: y }{% endif %}</style>'), 1],
    ['a <style> element inside svg', card('<svg><style>p{x:y}</style></svg>'), 1],
    ['@import', css('@import url("evil.css");\n.theme-demo a { x: y }'), 1, '@import'],
    ['a stylesheet linked from a remote host', card('<link rel="stylesheet" href="https://x.test/a.css">'), 1, 'cannot read'],
    ['a stylesheet with a computed address', card('<link rel="stylesheet" href="{{ url }}">'), 1],
    ['a linked asset with an unscoped selector (liquid.ts present)', { ...card('<link rel="stylesheet" href="{{ \'evil.css\' | asset_url }}">'), 'liquid.ts': "import './theme.css';\n", 'theme.css': '.theme-demo a { x: y }', 'assets/evil.css': 'body { x: y }' }, 1, '`body` is not under'],
    ['a linked stylesheet whose rel is built with Liquid', { ...card('<link rel="{{ r }}" href="{{ \'evil.css\' | asset_url }}">'), 'liquid.ts': "import './theme.css';\n", 'theme.css': '.theme-demo a { x: y }', 'assets/evil.css': 'body { x: y }' }, 1, '`body` is not under'],
    ['a link with a built rel and a remote address', card('<link rel="{{ r }}" href="https://x.test/a.css">'), 1, 'cannot read'],
    ['a sibling combinator after the root', css('.theme-demo ~ * { x: y }'), 1],
    ['an adjacent sibling of the root', css('.theme-demo + div { x: y }'), 1],
    ['a nested rule that styles outside the root', css('.theme-demo { body:has(&) { x: y } }'), 1],
    ['a nested rule through @media', css('.theme-demo { @media (min-width: 1px) { body:has(&) { x: y } } }'), 1],
    ['@scope with no root', css('@scope { p { x: y } }'), 1],
  ], [
    ['a <style> element scoped to the theme', card('<style>.theme-demo .a { color: {{ c }} } {% if x %}.theme-demo .b { x: y }{% endif %}</style>')],
    ['a linked asset that is scoped', { ...card('<link rel="stylesheet" href="{{ \'more.css\' | asset_url }}">'), 'assets/more.css': '.theme-demo a { x: y }' }],
    ['a link that is not a stylesheet', card('<link rel="icon" href="https://x.test/i.png"><link rel="preconnect" href="https://x.test">')],
    ['@scope under the theme root', css('@scope (.theme-demo) { p { x: y } .q { x: y } }')],
    ['a nested rule through & and descendants', css('.theme-demo { & > a { x: y } .b & { x: y } > i { x: y } }')],
    ['a descendant sibling combinator inside the root', css('.theme-demo .a ~ .b, .theme-demo .a + .b { x: y }')],
  ]);

  table('liquid/no-core-flow-styles', [
    ['a <style> element naming a core auth class', card('<style>.theme-demo .core-auth-modal{opacity:0}</style>'), 1],
    ['an escaped class name', css('.theme-demo .core\\2d checkout-pay { x: y }'), 1],
    ['an escaped letter', css('.theme-demo .c\\6fre-auth { x: y }'), 1],
    ['a class attribute prefix', css('.theme-demo [class^="core-ch"] { x: y }'), 1],
    ['a class attribute substring', css('.theme-demo [class*=core-auth] { x: y }'), 1],
    ['a class inside :not()', css('.theme-demo :not(.core-account-card) { x: y }'), 1],
    ['a nested rule', css('.theme-demo { .core-login { x: y } }'), 1],
  ], [
    ['an attribute selector that cannot reach them', css('.theme-demo [class^="al-"], .theme-demo [class*="x"] { x: y }')],
    ['the cart, which is the theme\'s', css('.theme-demo .core-cart-page { x: y }')],
  ]);
});

describe('liquid/js-boundary: outside themes and token keys', () => {
  const scripts = (path: string): Record<string, string> => ({ [path]: 'export {};' });
  it.each(['assets/a.cjs', 'assets/a.JS', 'assets/a.mJS', 'assets/dir/a.Jsx', 'assets/a.TS'])('rejects %s for an outside theme', async (path) => {
    expect((await check(scripts(path), 'liquid/js-boundary', {})).filter((finding) => finding.where?.includes(path))).toHaveLength(1);
  });
});
