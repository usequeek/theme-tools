import { describe, expect, it } from 'vitest';
import { LIQUID_RULES } from '../src/rules/liquid.js';
import { RULES } from '../src/run.js';
import { checkTheme } from '../src/run.js';
import { check, errors, FIRST_PARTY, found, LIQUID_IDS, theme, toCrlf, warnings } from './liquid-helpers.js';

const section = (body: string, schema = '{ "name": "Test", "settings": [] }'): string => `${body}\n\n{% schema %}\n${schema}\n{% endschema %}\n`;

describe('the fixture theme', () => {
  it('passes every liquid rule with no finding', async () => {
    expect(await check()).toEqual([]);
  });

  it('is part of the rule list a developer and the submission check both run', () => {
    for (const rule of LIQUID_RULES) expect(RULES).toContain(rule);
    expect(new Set(LIQUID_RULES.map((rule) => rule.id)).size).toBe(LIQUID_RULES.length);
  });

  it('passes the same with Windows line endings in every file', async () => {
    const dir = theme();
    toCrlf(dir);
    const { findings } = await checkTheme(dir, { only: LIQUID_IDS, env: FIRST_PARTY });
    expect(findings).toEqual([]);
  });

  it('reports a file the way the rest of the checker does, with / on every OS and the line', async () => {
    const [finding] = await check({ 'snippets/card.liquid': '<p>\n</p>\n<div data-x="{{ x | json }}"></div>' }, 'liquid/json-in-attribute');
    expect(finding?.where).toMatch(/snippets\/card\.liquid:3$/);
  });

  it('every finding names its file and links the rule\'s docs', async () => {
    const findings = await check({ 'layout/theme.liquid': '<div>{{ content_for_layout }}</div><p>x</p>' });
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding.where).toMatch(/^(?:[A-Za-z]:)?[^:]+\.liquid/);
      expect(finding.docs).toBe(`https://github.com/usequeek/theme-tools/blob/main/packages/theme-check/README.md#${finding.rule.replace('/', '')}`);
      expect(finding.fix.length).toBeGreaterThan(10);
    }
  });
});

describe('a theme with no Liquid files', () => {
  it('draws no liquid finding', async () => {
    const findings = await check({
      'layout/theme.liquid': null, 'sections/header--minimal.liquid': null, 'sections/footer--minimal.liquid': null, 'sections/products--grid.liquid': null,
      'sections/cart-drawer.liquid': null, 'sections/cart-items.liquid': null, 'sections/predictive-search.liquid': null, 'snippets/card.liquid': null,
      'templates/index.liquid': null, 'templates/product.liquid': null, 'templates/cart.liquid': null,
    });
    expect(findings).toEqual([]);
  });
});

describe('liquid/layout-single-root', () => {
  const rule = 'liquid/layout-single-root';
  it('passes one root with the theme class around content_for_layout, and conditional attributes', async () => {
    expect(await check({ 'layout/theme.liquid': '{%- assign x = 1 -%}\n<div class="theme-demo a" id="r" data-x{% if x %} data-y="1"{% endif %}>{{ content_for_layout }}</div>\n' }, rule)).toEqual([]);
  });
  it('flags two roots, content outside the root, and a missing content_for_layout', async () => {
    expect(found(await check({ 'layout/theme.liquid': '<div class="theme-demo">{{ content_for_layout }}</div><div></div>' }, rule))).toEqual(['the layout has 2 top-level elements; it must have exactly one']);
    expect(found(await check({ 'layout/theme.liquid': '<div class="theme-demo">{{ content_for_layout }}</div>text' }, rule))).toEqual(['there is content outside the root element; the adapter keeps only the root']);
    expect(found(await check({ 'layout/theme.liquid': '<div class="theme-demo"></div>' }, rule))).toEqual(['the layout never prints `{{ content_for_layout }}`']);
    expect(found(await check({ 'layout/theme.liquid': '<div class="theme-demo">{{ content_for_layout }}{{ content_for_layout }}</div>' }, rule))).toEqual(['`{{ content_for_layout }}` is printed more than once']);
  });
  it('flags a root that is the document, lacks the theme class, or carries attributes that are dropped', async () => {
    expect(found(await check({ 'layout/theme.liquid': '<body class="theme-demo">{{ content_for_layout }}</body>' }, rule))[0]).toContain('`<body>` cannot be the root');
    expect(found(await check({ 'layout/theme.liquid': '<div class="other">{{ content_for_layout }}</div>' }, rule))).toEqual(['the root has no `theme-demo` class, so no scoped theme CSS can match']);
    expect(found(await check({ 'layout/theme.liquid': '<div class="theme-demo" style="color:red" aria-label="x">{{ content_for_layout }}</div>' }, rule))).toHaveLength(2);
  });
  it('flags a theme with Liquid but no layout', async () => {
    expect(found(await check({ 'layout/theme.liquid': null }, rule))).toEqual(['the theme has Liquid files but no `layout/theme.liquid`']);
  });
});

describe('liquid/layout-single-root: a full layout (the theme owns the document)', () => {
  const rule = 'liquid/layout-single-root';
  const doc = (head = '{{ content_for_header }}', body = '<div class="page">{{ content_for_layout }}</div>', html = '<html class="no-js">', bodyTag = '<body class="theme-demo page-width">'): string =>
    `{%- comment -%} the theme's document {%- endcomment -%}\n<!doctype html>\n${html}\n<head>\n${head}\n</head>\n${bodyTag}${body}</body>\n</html>\n`;

  it('passes the document around content_for_header in <head> and content_for_layout in <body class="theme-<slug>">', async () => {
    expect(await check({ 'layout/theme.liquid': doc('<meta name="theme-color" content="#000"><link rel="icon" href="{{ \'favicon.png\' | asset_url }}">{{ content_for_header }}<link rel="preload" as="font" href="{{ \'a.woff2\' | asset_url }}" crossorigin>') }, rule)).toEqual([]);
    // Every other rule passes it too (no-inline-script, remote-asset, ...).
    expect(errors(await check({ 'layout/theme.liquid': doc() }))).toEqual([]);
  });

  it('rejects a missing or misplaced content_for_header or content_for_layout', async () => {
    expect(found(await check({ 'layout/theme.liquid': doc('') }, rule))).toEqual(['the layout never prints `{{ content_for_header }}`']);
    expect(found(await check({ 'layout/theme.liquid': doc('', '{{ content_for_header }}{{ content_for_layout }}') }, rule))).toEqual(['`{{ content_for_header }}` is not a direct child of `<head>`']);
    expect(found(await check({ 'layout/theme.liquid': doc('{{ content_for_header }}{{ content_for_header }}') }, rule))).toEqual(['`{{ content_for_header }}` is printed more than once']);
    expect(found(await check({ 'layout/theme.liquid': doc(undefined, '<div></div>') }, rule))).toEqual(['the layout never prints `{{ content_for_layout }}`']);
    expect(found(await check({ 'layout/theme.liquid': doc('{{ content_for_header }}{{ content_for_layout }}', '') }, rule))).toEqual(['`{{ content_for_layout }}` is outside `<body>`', 'a Liquid output in `<head>` prints text, which closes it']);
  });

  it('rejects the attributes the platform writes: lang, dir and data-mode on <html>, data-brand-root and style on <body>', async () => {
    const findings = found(await check({ 'layout/theme.liquid': doc(undefined, undefined, '<html lang="{{ localization.language.iso_code }}" dir="ltr" data-mode="dark" class="x">', '<body class="theme-demo" data-brand-root style="color:red" data-x="1">') }, rule));
    expect(findings).toEqual([
      '`lang` on `<html>` is the platform\'s: it writes the store\'s value there at render',
      '`dir` on `<html>` is the platform\'s: it writes the store\'s value there at render',
      '`data-mode` on `<html>` is the platform\'s: it writes the store\'s value there at render',
      '`data-brand-root` on `<body>` is the platform\'s: it writes the store\'s value there at render',
      '`style` on `<body>` is the platform\'s: it writes the store\'s value there at render',
    ]);
  });

  it.each([
    ['<title>{{ shop.name }}</title>', '<title>'],
    ['<meta name="description" content="{{ shop.description }}">', '<meta name="description">'],
    ['<link rel="canonical" href="/">', '<link rel="canonical">'],
    ['<meta name="robots" content="noindex">', '<meta name="robots">'],
    ['<meta property="og:title" content="x">', '<meta property="og:title">'],
    ['<meta name="twitter:card" content="summary">', '<meta name="twitter:card">'],
    ['<link rel="alternate" hreflang="fr" href="/fr">', '<link rel="alternate" hreflang>'],
    ['<meta charset="utf-8">', '<meta charset>'],
    ['<meta name="viewport" content="width=device-width">', '<meta name="viewport">'],
    ['{% if x %}<title>x</title>{% endif %}', '<title>'],
  ])('rejects a head tag only content_for_header prints: %s', async (tag, name) => {
    const findings = await check({ 'layout/theme.liquid': doc(`{{ content_for_header }}${tag}`) }, rule);
    expect(errors(findings).map((finding) => finding.found)).toEqual([`\`${name}\` is printed by \`{{ content_for_header }}\` from the store's own settings`]);
  });

  it('rejects a CSP <meta http-equiv> in the head (liquid/no-inline-script)', async () => {
    expect(errors(await check({ 'layout/theme.liquid': doc('{{ content_for_header }}<meta http-equiv="Content-Security-Policy" content="default-src *">') })).map((finding) => finding.rule)).toEqual(['liquid/no-inline-script']);
  });

  it('rejects no <html>, no <head> or <body>, content outside <html>, and a <body> without the theme class', async () => {
    expect(found(await check({ 'layout/theme.liquid': '<!doctype html><div class="theme-demo">{{ content_for_layout }}</div>' }, rule))[0]).toContain('is one `<html>` element after the doctype');
    expect(found(await check({ 'layout/theme.liquid': '<!doctype html><html><body class="theme-demo">{{ content_for_header }}{{ content_for_layout }}</body></html>' }, rule))).toContain('a full layout\'s `<html>` holds a `<head>` and a `<body>`');
    expect(found(await check({ 'layout/theme.liquid': `${doc()}after` }, rule))).toEqual(['there is content outside `<html>`']);
    expect(found(await check({ 'layout/theme.liquid': doc(undefined, undefined, undefined, '<body class="page">') }, rule))).toEqual(['`<body>` has no `theme-demo` class, so no scoped theme CSS can match']);
  });

  it('rejects what would push the platform head out of <head>: an element that is not metadata, text, a Liquid output', async () => {
    expect(found(await check({ 'layout/theme.liquid': doc('<div></div>{{ content_for_header }}') }, rule))).toEqual(['`<div>` in `<head>` closes it: the browser moves it, and everything after it, into `<body>`']);
    expect(found(await check({ 'layout/theme.liquid': doc('hello {{ content_for_header }}') }, rule))).toEqual(['text in `<head>` (any character but space, tab or a line break: `&nbsp;` too) closes it: the browser moves it, and everything after it, into `<body>`']);
    expect(found(await check({ 'layout/theme.liquid': doc('{{ shop.name }}{{ content_for_header }}') }, rule))).toEqual(['a Liquid output in `<head>` prints text, which closes it']);
    expect(found(await check({ 'layout/theme.liquid': doc('{% increment n %}{{ content_for_header }}') }, rule))).toEqual(['`{% increment %}` in `<head>` may print text, which closes it']);
    // {% liquid %} can echo or render from its markup: rejected in <head>, whatever it holds.
    expect(found(await check({ 'layout/theme.liquid': doc("{% liquid echo 'x' %}{{ content_for_header }}") }, rule))).toEqual(['`{% liquid %}` in `<head>` may print text, which closes it']);
    expect(found(await check({ 'layout/theme.liquid': doc('{% liquid\n  assign a = 1\n%}{{ content_for_header }}') }, rule))).toEqual(['`{% liquid %}` in `<head>` may print text, which closes it']);
    expect(await check({ 'layout/theme.liquid': doc('{% assign a = 1 %}{% capture c %}x{% endcapture %}{% doc %}d{% enddoc %}{{ content_for_header }}') }, rule)).toEqual([]);
    // Metadata in Liquid branches, comments, a {% style %} block and a snippet of metadata pass.
    expect(await check({
      'layout/theme.liquid': doc('{% comment %}x{% endcomment %}{% if settings.x %}<meta name="theme-color" content="#000">{% else %}<link rel="icon" href="{{ \'favicon.png\' | asset_url }}">{% endif %}{% render \'head-tags\' %}{{ content_for_header }}'),
      'snippets/head-tags.liquid': '<meta name="format-detection" content="telephone=no">\n',
    }, rule)).toEqual([]);
    expect(found(await check({ 'layout/theme.liquid': doc('{% render \'head-tags\' %}{{ content_for_header }}'), 'snippets/head-tags.liquid': '<div></div><title>x</title>' }, rule))).toEqual([
      '`<div>` in `<head>` closes it: the browser moves it, and everything after it, into `<body>`', '`<title>` is printed by `{{ content_for_header }}` from the store\'s own settings',
    ]);
  });

  it('rejects content_for_header where it is inert or not a direct child: <noscript>, <template>, an attribute, a Liquid tag', async () => {
    for (const head of ['<noscript>{{ content_for_header }}</noscript>', '<template>{{ content_for_header }}</template>', '<meta name="x" content="{{ content_for_header }}">', '{% if true %}{{ content_for_header }}{% endif %}']) {
      expect(found(await check({ 'layout/theme.liquid': doc(head) }, rule))).toContain('`{{ content_for_header }}` is not a direct child of `<head>`');
    }
  });

  it('rejects content_for_layout in an attribute or an inert element', async () => {
    for (const body of ['<div data-x="{{ content_for_layout }}"></div>', '<template>{{ content_for_layout }}</template>', '<noscript>{{ content_for_layout }}</noscript>']) {
      expect(found(await check({ 'layout/theme.liquid': doc(undefined, body) }, rule))[0]).toContain('is inside an attribute or an element whose content is not live markup');
    }
  });

  it('rejects platform tags nested anywhere in <head> or in <body> (an SVG`s own <title> stays), and meta/link whose deciding attributes are Liquid', async () => {
    expect(found(await check({ 'layout/theme.liquid': doc(undefined, '<div><meta name="description" content="x">{{ content_for_layout }}<svg><title>Logo</title></svg></div>') }, rule))).toEqual(['`<meta name="description">` is printed by `{{ content_for_header }}` from the store\'s own settings']);
    expect(found(await check({ 'layout/theme.liquid': doc('{{ content_for_header }}<noscript><link rel="canonical" href="/"></noscript>') }, rule))).toContain('`<link rel="canonical">` is printed by `{{ content_for_header }}` from the store\'s own settings');
    for (const tag of ['<meta name="{{ settings.meta_name }}" content="x">', '<link rel="{{ r }}" href="/x">', '<meta property="{{ p }}" content="x">', '<meta http-equiv="{{ h }}" content="x">']) {
      expect(found(await check({ 'layout/theme.liquid': doc(`{{ content_for_header }}${tag}`) }, rule))[0]).toContain('is built with Liquid, so whether the tag is one `{{ content_for_header }}` prints cannot be checked');
    }
  });

  it('rejects the crawler directives: robots, googlebot, googlebot-news, bingbot and any *bot name', async () => {
    for (const name of ['googlebot', 'googlebot-news', 'bingbot', 'yandexbot']) {
      expect(found(await check({ 'layout/theme.liquid': doc(`{{ content_for_header }}<meta name="${name}" content="noindex">`) }, rule))).toEqual([`\`<meta name="${name}">\` is printed by \`{{ content_for_header }}\` from the store's own settings`]);
    }
  });

  it('is a full layout only when the doctype comes first; a doctype elsewhere is rejected', async () => {
    expect(await check({ 'layout/theme.liquid': `{% assign x = 1 %}\n<!-- c -->\n${doc().replace(/^.*\n/, '')}` }, rule)).toEqual([]);
    const late = await check({ 'layout/theme.liquid': '<div class="theme-demo">{{ content_for_layout }}</div>\n<!doctype html>\n' }, rule);
    expect(found(late)).toEqual(['`<!doctype html>` is not the first thing the layout prints, so the layout is not read as a full document']);
  });

  it('only HTML whitespace may sit around content_for_header: &nbsp;, U+00A0 or U+FEFF is text, which closes <head>', async () => {
    for (const head of ['&nbsp;{{ content_for_header }}', '\u00a0{{ content_for_header }}', '{{ content_for_header }}\ufeff']) {
      expect(found(await check({ 'layout/theme.liquid': doc(head) }, rule))).toEqual(['text in `<head>` (any character but space, tab or a line break: `&nbsp;` too) closes it: the browser moves it, and everything after it, into `<body>`']);
    }
    expect(await check({ 'layout/theme.liquid': doc('\t\r\n {{ content_for_header }} \f\n') }, rule)).toEqual([]);
  });

  it('rejects a data script whose text holds <!-- or <script (it would swallow the platform head)', async () => {
    for (const script of ['<script type="application/json"><!--<script></script>', '<script type="application/json">{"a":"<SCRIPT>"}</script>', '<script type="application/json">{"a":"<!--"}</script>']) {
      expect(found(await check({ 'layout/theme.liquid': doc(`${script}{{ content_for_header }}`) }, rule))).toEqual(['a `<script>` whose text holds `<!--` or `<script` keeps the browser inside it past `</script>`, swallowing what follows']);
    }
    expect(await check({ 'layout/theme.liquid': doc('<script type="application/json">{"a":"\\u003cb"}</script>{{ content_for_header }}') }, rule)).toEqual([]);
  });

  it('a tag that can print before the doctype ({% liquid echo %}) makes the layout a fragment, as the renderer reads it; so does a doctype that is not html', async () => {
    const body = doc().replace(/^.*\n/, '');
    expect(found(await check({ 'layout/theme.liquid': `{% liquid echo 'x' %}${body}` }, rule))).toContain('`<!doctype html>` is not the first thing the layout prints, so the layout is not read as a full document');
    expect(found(await check({ 'layout/theme.liquid': body.replace('<!doctype html>', '<!doctype svg>') }, rule))).toContain('the doctype is not `<!doctype html>`, so the layout is not read as a full document');
    expect(found(await check({ 'layout/theme.liquid': `\u00a0${body}` }, rule))).toContain('`<!doctype html>` is not the first thing the layout prints, so the layout is not read as a full document');
    expect(await check({ 'layout/theme.liquid': `{% capture x %}a{% endcapture %}{% doc %}d{% enddoc %}\n<!-- c -->\n${body.replace('<!doctype html>', '<!DOCTYPE HTML>')}` }, rule)).toEqual([]);
  });

  it('reads a meta name or property trimmed and in any case', async () => {
    expect(found(await check({ 'layout/theme.liquid': doc('{{ content_for_header }}<meta name=" Robots " content="noindex"><meta property=" OG:Title" content="x">') }, rule))).toEqual([
      '`<meta name="robots">` is printed by `{{ content_for_header }}` from the store\'s own settings', '`<meta property="og:title">` is printed by `{{ content_for_header }}` from the store\'s own settings',
    ]);
  });

  it('points a fragment rooted at <html> to the doctype', async () => {
    const [finding] = await check({ 'layout/theme.liquid': '<html class="theme-demo">{{ content_for_layout }}</html>' }, rule);
    expect(finding?.fix).toContain('<!doctype html>');
  });
});

describe('liquid/json-in-attribute', () => {
  const rule = 'liquid/json-in-attribute';
  it('flags json in a double-quoted or unquoted attribute, and in plain markup', async () => {
    expect(await check({ 'snippets/card.liquid': '<div data-x="{{ x | json }}"></div>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<div data-x={{ x | json }}></div>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<p>{{ x | json }}</p>' }, rule)).toHaveLength(1);
  });
  it('passes the safe forms: a script element, a single-quoted attribute, or `| json | escape`', async () => {
    expect(await check({ 'snippets/card.liquid': '<script type="application/json">{{ x | json }}</script>' }, rule)).toEqual([]);
    expect(await check({ 'snippets/card.liquid': "<div data-x='{{ x | json }}'></div>" }, rule)).toEqual([]);
    expect(await check({ 'snippets/card.liquid': '<div data-x="{{ x | json | escape }}"></div>' }, rule)).toEqual([]);
    expect(await check({ 'snippets/card.liquid': '<div data-x="{{ x | json | h }}"></div>' }, rule)).toEqual([]);
  });
  it('follows a variable assigned or captured from json to where it is printed', async () => {
    expect(await check({ 'snippets/card.liquid': '{% assign j = x | json %}<div data-x="{{ j }}"></div>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '{% capture j %}{"a":{{ x | json }}}{% endcapture %}<div data-x="{{ j }}"></div>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '{% capture j %}{"a":{{ x | json }}}{% endcapture %}<script type="application/json">{{ j }}</script>' }, rule)).toEqual([]);
    // The contract's own safe form: assign the JSON, escape it where it is printed.
    expect(await check({ 'snippets/card.liquid': '{% assign d = x | json %}<div data-x="{{ d | escape }}"></div>' }, rule)).toEqual([]);
    // Only the first character of the JSON is kept here (a type sniff), which is safe to print.
    expect(await check({ 'snippets/card.liquid': '{% assign kind = line | json | slice: 0 %}<div data-k="{{ kind }}"></div>' }, rule)).toEqual([]);
  });
  it('reads inside an inline svg too', async () => {
    expect(await check({ 'snippets/card.liquid': '<svg><path d="{{ d | json }}"/></svg>' }, rule)).toHaveLength(1);
  });
});

describe('liquid/no-inline-script', () => {
  const rule = 'liquid/no-inline-script';
  it('flags a script, a handler, srcdoc and a javascript: link', async () => {
    expect(await check({ 'snippets/card.liquid': '<script>alert(1)</script>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<script src="{{ \'a.js\' | asset_url }}"></script>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<button onclick="go()">x</button>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<iframe srcdoc="<p>x</p>"></iframe>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<a href=" JavaScript:alert(1)">x</a>' }, rule)).toHaveLength(1);
  });
  it('flags a handler inside an inline svg', async () => {
    expect(await check({ 'snippets/card.liquid': '<svg><g onload="x()"></g></svg>' }, rule)).toHaveLength(1);
  });
  it('passes JSON data scripts and ordinary attributes', async () => {
    expect(await check({ 'snippets/card.liquid': '<script type="application/json" data-queek-json>{{ x | json }}</script><a href="/shop" data-onboard="1">x</a>' }, rule)).toEqual([]);
  });
});

describe('liquid/no-raw-text-in-foreign', () => {
  const rule = 'liquid/no-raw-text-in-foreign';
  it('flags raw-text elements inside svg, math and noscript', async () => {
    expect(await check({ 'snippets/card.liquid': '<svg><style>a{}</style></svg>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<svg><title>Logo</title></svg>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<math><script>x</script></math>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<noscript><noscript>x</noscript></noscript>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<noscript><iframe src="/x"></iframe></noscript>' }, rule)).toHaveLength(1);
  });
  it('flags </noscript in an attribute inside noscript', async () => {
    expect(await check({ 'snippets/card.liquid': '<noscript><img alt="</noscript><b>"></noscript>' }, rule)).toHaveLength(1);
  });
  it('passes the same elements outside those parents, and a plain noscript', async () => {
    expect(await check({ 'snippets/card.liquid': '<style>a{}</style><title>x</title><noscript><img src="/a.gif" alt=""></noscript><svg><path d="M0 0"/></svg>' }, rule)).toEqual([]);
  });
});

describe('liquid/island-known', () => {
  const rule = 'liquid/island-known';
  it('passes known islands with the arguments they read', async () => {
    expect(await check({ 'snippets/card.liquid': "{% island 'language-switcher', variant: 'menu', class_name: 'x' %}{% island 'post-categories', item_class: 'x' %}" }, rule)).toEqual([]);
  });
  it('knows the three offer islands (negotiable-tag, make-offer, enquire) and needs their product', async () => {
    expect(await check({ 'snippets/card.liquid': "{% island 'negotiable-tag', product: product.p_id %}{% island 'make-offer', product: product.p_id %}{% island 'enquire', product: product.p_id %}" }, rule)).toEqual([]);
    expect(found(await check({ 'snippets/card.liquid': "{% island 'make-offer' %}" }, rule))).toEqual(['the `make-offer` island needs `product:`; without it nothing is drawn']);
  });
  it('flags an unknown island and suggests the nearest', async () => {
    const [finding] = await check({ 'snippets/card.liquid': "{% island 'powerd-by' %}" }, rule);
    expect(finding?.severity).toBe('reject');
    expect(finding?.fix).toContain('`powered-by`');
  });
  it('flags a name that is not a quoted string, and a non-scalar argument', async () => {
    expect(await check({ 'snippets/card.liquid': '{% island name %}' }, rule)).toHaveLength(1);
    expect(found(await check({ 'snippets/card.liquid': "{% island 'add-to-cart', product: product.p_id | append: 'x' %}" }, rule))[0]).toContain('is not a scalar');
  });
  it('flags a missing required argument, and warns about a dropped or planned one', async () => {
    expect(found(await check({ 'snippets/card.liquid': "{% island 'product-metafields' %}" }, rule))).toEqual(['the `product-metafields` island needs `product:`; without it nothing is drawn']);
    expect(warnings(await check({ 'snippets/card.liquid': "{% island 'powered-by', color: 'red' %}" }, rule))).toHaveLength(1);
    // The blog islands read class_name, and blog-related reads heading; the others take nothing more.
    expect(await check({ 'snippets/card.liquid': "{% island 'blog-related', heading: 'x', class_name: 'y' %}{% island 'blog-share', class_name: 'y' %}{% island 'post-categories', class_name: 'y', item_class: 'z' %}" }, rule)).toEqual([]);
    expect(warnings(await check({ 'snippets/card.liquid': "{% island 'blog-share', heading: 'y' %}{% island 'blog-pagination', item_class: 'z' %}" }, rule))).toHaveLength(2);
    expect(await check({ 'snippets/card.liquid': "{% island 'size-guide', product: product.p_id %}{% island 'product-metafields', product: product.p_id, exclude: 'custom.size_guide' %}" }, rule)).toEqual([]);
    expect(found(await check({ 'snippets/card.liquid': "{% island 'size-guide' %}" }, rule))).toEqual(['the `size-guide` island needs `product:`; without it nothing is drawn']);
    expect(warnings(await check({ 'snippets/card.liquid': "{% island 'quantity', product: product.p_id %}" }, rule))).toHaveLength(1);
  });
});

describe('liquid/island-placement', () => {
  const rule = 'liquid/island-placement';
  it.each(['p', 'a', 'button', 'label', 'h2', 'td', 'select'])('flags an island inside <%s>', async (tag) => {
    expect(await check({ 'snippets/card.liquid': `<${tag}>{% if x %}{% island 'powered-by' %}{% endif %}</${tag}>` }, rule)).toHaveLength(1);
  });
  it('passes an island in a div, even beside a paragraph', async () => {
    expect(await check({ 'snippets/card.liquid': "<p>x</p><div>{% island 'powered-by' %}</div>" }, rule)).toEqual([]);
  });
});

describe('liquid/unsupported-tag-filter', () => {
  const rule = 'liquid/unsupported-tag-filter';
  it.each([
    ["{% include 'card' %}", 'include'], ["{% section 'x' %}", 'section'], ['{% form "cart" %}{% endform %}', 'form'],
    ['{% paginate a by 3 %}{% endpaginate %}', 'paginate'], ['{% javascript %}x{% endjavascript %}', 'javascript'],
    ['{% stylesheet %}a{}{% endstylesheet %}', 'stylesheet'], ['{% sections "header" %}', 'sections'],
  ])('flags %s', async (source, tag) => {
    const findings = await check({ 'snippets/card.liquid': source }, rule);
    expect(found(findings).some((message) => message.startsWith(`\`{% ${tag} %}\``))).toBe(true);
  });
  it('flags a filter the renderer does not have, with a replacement where one exists', async () => {
    const [img, shift, colour] = await Promise.all([
      check({ 'snippets/card.liquid': '{{ a | img_url: "x" }}' }, rule),
      check({ 'snippets/card.liquid': "{{ a | split: ' ' | shift }}" }, rule),
      check({ 'snippets/card.liquid': '{{ a | color_to_rgb }}' }, rule),
    ]);
    expect(img[0]?.fix).toContain('image_url');
    expect(shift[0]?.found).toContain('`| shift`');
    expect(colour[0]?.fix).toContain('color_*');
  });
  it('passes the standard and Queek filters, `liquid` blocks and comments', async () => {
    const source = "{% liquid\n assign a = b | strip | t\n echo a | money\n%}{% comment %}x{% endcomment %}{{ c | image_tag: intent: 'card' | escape }}{% cycle 'a', 'b' %}";
    expect(await check({ 'snippets/card.liquid': source }, rule)).toEqual([]);
  });
});

describe('liquid/syntax-error', () => {
  const rule = 'liquid/syntax-error';
  it('flags an unclosed tag, mismatched HTML, and names the line', async () => {
    const [open] = await check({ 'snippets/card.liquid': '<div>\n{% if x %}\n</div>' }, rule);
    expect(open?.severity).toBe('reject');
    expect(open?.where).toContain('snippets/card.liquid:');
    expect(await check({ 'snippets/card.liquid': '<div>{% if a %}</div>{% endif %}' }, rule)).toHaveLength(1);
  });
  it('flags arguments the renderer cannot read: a filter in render arguments, chained comparisons', async () => {
    const [render] = await check({ 'snippets/card.liquid': "{% render 'card', a: b | t %}" }, rule);
    expect(render?.fix).toContain('assign');
    const [condition] = await check({ 'snippets/card.liquid': "{% if a contains 'x' == false and b %}y{% endif %}" }, rule);
    expect(condition?.fix).toContain('nest');
  });
  it('passes an element opened and closed in separate conditions, and break/continue/island', async () => {
    expect(await check({ 'snippets/card.liquid': "{% if a %}<div>{% endif %}x{% if a %}</div>{% endif %}{% for i in l %}{% break %}{% endfor %}{% island 'powered-by' %}" }, rule)).toEqual([]);
  });
});

describe('liquid/reserved-word', () => {
  const rule = 'liquid/reserved-word';
  it.each([
    ['{% assign empty = 1 %}', 'assigns'], ['{% capture blank %}x{% endcapture %}', 'captures into'], ['{% for nil in l %}{% endfor %}', 'loops with'],
    ["{% render 'card', empty: true %}", 'passes an argument named'],
  ])('flags %s', async (source, how) => {
    expect(found(await check({ 'snippets/card.liquid': source }, rule))[0]).toContain(how);
  });
  it('passes ordinary names, and a comparison with the word', async () => {
    expect(await check({ 'snippets/card.liquid': "{% assign is_empty = 1 %}{% if items == empty %}x{% endif %}{% render 'card', hollow: true %}" }, rule)).toEqual([]);
  });
});

describe('liquid/reserved-attribute', () => {
  const rule = 'liquid/reserved-attribute';
  it('flags data-qk-* in plain markup, in a conditional attribute and in an inline svg', async () => {
    expect(await check({ 'snippets/card.liquid': '<div data-qk-h="1"></div>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<div {% if a %}data-qk-path{% endif %}></div>' }, rule)).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<svg><g data-qk-section="x"/></svg>' }, rule)).toHaveLength(1);
  });
  it('passes data-queek-* bindings and a theme\'s own prefix', async () => {
    expect(await check({ 'snippets/card.liquid': '<button data-queek-action="open-cart" data-demo-qk="1" data-q-k="2">x</button>' }, rule)).toEqual([]);
  });
});

describe('liquid/missing-snippet and liquid/missing-asset', () => {
  it('flags a render of a snippet that does not exist, and a render by variable', async () => {
    expect(found(await check({ 'templates/index.liquid': "{% render 'nope' %}" }, 'liquid/missing-snippet'))).toEqual(['`snippets/nope.liquid` does not exist, so the page fails to render']);
    expect(await check({ 'templates/index.liquid': '{% render name %}' }, 'liquid/missing-snippet')).toHaveLength(1);
    expect(await check({ 'templates/index.liquid': "{% render 'card', product: p %}" }, 'liquid/missing-snippet')).toEqual([]);
  });
  it('flags an asset_url for a file that is not in assets/', async () => {
    expect(found(await check({ 'snippets/card.liquid': "<link rel='x' href=\"{{ 'nope.css' | asset_url }}\">" }, 'liquid/missing-asset'))).toEqual(['`assets/nope.css` does not exist, so its URL answers 404']);
    expect(await check({ 'snippets/card.liquid': "<link rel='x' href=\"{{ 'theme.css' | asset_url }}\">" }, 'liquid/missing-asset')).toEqual([]);
  });
});

describe('liquid/announcement-class', () => {
  const rule = 'liquid/announcement-class';
  it('flags a header that draws the announcement with no announcement class', async () => {
    expect(await check({ 'sections/header--minimal.liquid': section('<header class="bar">{{ header.announcement.messages | first }}</header>') }, rule)).toHaveLength(1);
  });
  it('passes a class containing the word, a snippet that carries it, and a header with no announcement', async () => {
    expect(await check({}, rule)).toEqual([]);
    expect(await check({ 'sections/header--minimal.liquid': section("{% render 'bar' %}"), 'snippets/bar.liquid': '<div class="x-announcement">{{ header.announcement.messages | first }}</div>' }, rule)).toEqual([]);
    expect(await check({ 'sections/header--minimal.liquid': section('<header></header>') }, rule)).toEqual([]);
  });
  it('also follows settings.header.announcement', async () => {
    expect(await check({ 'sections/header--minimal.liquid': section('<p>{{ settings.header.announcement.enabled }}</p>') }, rule)).toHaveLength(1);
  });
});

describe('liquid/product-marker', () => {
  const rule = 'liquid/product-marker';
  it('flags a products section that never emits data-queek-product', async () => {
    expect(await check({ 'snippets/card.liquid': '<li>{{ product.title }}</li>' }, rule)).toHaveLength(1);
  });
  it('passes the marker in the section itself or in a snippet it renders', async () => {
    expect(await check({}, rule)).toEqual([]);
    expect(await check({ 'sections/products--grid.liquid': section('<li data-queek-product="{{ p.p_id }}"></li>', '{ "name": "Grid", "default": true, "settings": [] }') }, rule)).toEqual([]);
  });
});

describe('size, depth and complexity', () => {
  it('flags a layout, section or snippet over 256 KB, not counting its schema', async () => {
    expect(await check({ 'snippets/card.liquid': `<p>${'x'.repeat(257 * 1024)}</p>` }, 'liquid/max-file-size')).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': `<p>x</p>{% schema %}${' '.repeat(300 * 1024)}{% endschema %}` }, 'liquid/max-file-size')).toEqual([]);
  });
  it('warns on control flow nested more than 10 deep, once', async () => {
    const deep = (n: number): string => '{% if a %}'.repeat(n) + 'x' + '{% endif %}'.repeat(n);
    expect(warnings(await check({ 'snippets/card.liquid': deep(11) }, 'liquid/nesting-depth'))).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': deep(10) }, 'liquid/nesting-depth')).toEqual([]);
  });
  it('warns on a file whose branches and loops score over 120', async () => {
    expect(warnings(await check({ 'snippets/card.liquid': '{% if a %}x{% endif %}'.repeat(121) }, 'liquid/complexity'))).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '{% if a %}x{% endif %}'.repeat(119) }, 'liquid/complexity')).toEqual([]);
  });
});

describe('remote assets and image dimensions (warnings)', () => {
  it('warns on an image, script or stylesheet loaded from another host', async () => {
    const findings = await check({ 'snippets/card.liquid': '<img src="https://cdn.example.com/a.jpg" width="1" height="1" alt=""><link rel="stylesheet" href="//x.test/a.css"><video src="http://x.test/v.mp4"></video>' }, 'liquid/remote-asset');
    expect(warnings(findings)).toHaveLength(3);
    expect(await check({ 'snippets/card.liquid': '<a href="https://example.com">x</a><link rel="icon" href="https://x.test/i.png"><img src="{{ a }}" width="1" height="1" alt="">' }, 'liquid/remote-asset')).toEqual([]);
  });
  it('warns on an <img> with no width and height', async () => {
    expect(warnings(await check({ 'snippets/card.liquid': '<img src="{{ a }}" alt="">' }, 'liquid/img-width-and-height'))).toHaveLength(1);
    expect(await check({ 'snippets/card.liquid': '<img src="{{ a }}" width="4" height="3" alt="">' }, 'liquid/img-width-and-height')).toEqual([]);
  });
});

describe('liquid/img-srcset', () => {
  const rule = 'liquid/img-srcset';
  it('rejects a store photograph printed as one fixed copy (a collection tile drawing its card copy this way)', async () => {
    const markups = [
      '<span class="ct-cats__media"><img src="{{ c.image.sources.card.src }}" alt="{{ c.title }}" width="800" height="800"></span>',
      '<img src="/cdn/m/stores/42/u/photo-card.webp" alt="" width="480" height="640">',
      '<img src="{{ product.featured_image | image_url: width: 600 }}" alt="" width="600" height="600">',
      '<img src="{{ c.image.url }}" alt="" width="4" height="3">',
      '<img src="{{ product.images[1].url }}" alt="" width="4" height="3">',
      '<img data-src="{{ image.sources.card.src }}" alt="" width="4" height="3">',
      // a lazy loader: the placeholder is the theme's own file, the photograph waits in data-src
      '<img src="{{ \'blank.gif\' | asset_url }}" data-src="{{ product.featured_image | image_url }}" alt="" width="4" height="3">',
      '<img src="{{ c.image.sources.card.src }}" srcset="{{ c.image.sources.card.srcset }}" alt="" width="4" height="3">',
    ];
    for (const markup of markups) expect(errors(await check({ 'snippets/tile.liquid': markup }, rule)), markup).toHaveLength(1);
    expect(errors(await check({ 'snippets/tile.liquid': markups[7] }, rule))[0].found).toContain('no `sizes`');
  });
  it('passes image_tag with its sizes, a hand-written img with srcset and sizes, a plain-address setting, a src variable, theme files and raw text', async () => {
    const markups = [
      "<span class=\"ct-cats__media\">{{ image | image_tag: intent: 'card2x', sizes: tile_sizes, alt: title, width: 800, height: 800 }}</span>",
      '<img src="{{ c.image.sources.card.src }}" srcset="{{ c.image.sources.card.srcset }}" sizes="{{ c.image.sources.card.sizes }}" alt="" width="4" height="3">',
      '<img class="x" alt="" width="4" height="3" data-src="{{ source.src }}"{% if source.srcset %} data-srcset="{{ source.srcset }}" data-sizes="{{ source.sizes }}"{% endif %}>',
      '<img src="{{ section.settings.image }}" alt="" width="4" height="3">',
      '<img src="{{ src }}" alt="" width="4" height="3">',
      '<img src="{{ \'logo.svg\' | asset_url }}" alt="" width="4" height="3">',
      '{% raw %}<img src="{{ item.image.url }}" alt="" width="4" height="3">{% endraw %}',
    ];
    for (const markup of markups) expect(await check({ 'snippets/tile.liquid': markup }, rule), markup).toEqual([]);
  });
});

describe('liquid/full-bleed-image-intent', () => {
  const rule = 'liquid/full-bleed-image-intent';
  it('warns when a photograph as wide as the screen is drawn with an intent whose srcset stops at 1600 px (the carat slideshow before 1.0.4)', async () => {
    for (const markup of [
      "{{ slide.image | image_tag: intent: 'hero', sizes: '(max-width: 860px) and (min-height: 677px) and (max-aspect-ratio: 110/100) 110vh, (max-width: 1100px) 1458px, 100vw', alt: '' }}",
      "{{ banner | image_tag: intent: 'hero', sizes: '(max-width: 1280px) calc(100vw - 32px), 1440px' }}",
      "{{ banner | image_tag: sizes: '(max-width: 860px) 122vw, 100vw' }}",
    ]) {
      const found = await check({ 'snippets/hero.liquid': markup }, rule);
      expect(warnings(found), markup).toHaveLength(1);
      expect(errors(found)).toEqual([]);
    }
  });
  it('passes the section intent, a box narrower than the screen and a sizes chosen in Liquid', async () => {
    for (const markup of [
      "{{ slide.image | image_tag: intent: 'section', sizes: '100vw' }}",
      "{{ c.image | image_tag: intent: 'card2x', sizes: '(max-width: 560px) calc(100vw - 32px), 50vw' }}",
      "{{ c.image | image_tag: intent: 'hero', sizes: tile_sizes }}",
      // 100vw on a phone only: on a desktop the photograph is half the screen
      "{{ p.image | image_tag: intent: 'hero', sizes: '(min-width: 900px) 50vw, 100vw' }}",
      "{{ p.image | image_tag: intent: 'hero', sizes: '(max-width: 1100px) 100vw, 700px' }}",
    ]) expect(await check({ 'snippets/hero.liquid': markup }, rule), markup).toEqual([]);
  });
});

describe('errors versus warnings', () => {
  it('the warning-only rules never reject, so a project may turn them off', async () => {
    const findings = await check({ 'snippets/extra.liquid': '<img src="{{ a }}" alt="">' });
    expect(errors(findings)).toEqual([]);
    expect(warnings(findings).map((finding) => finding.rule)).toEqual(['liquid/img-width-and-height']);
  });
});
