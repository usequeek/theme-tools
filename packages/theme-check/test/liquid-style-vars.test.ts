import { describe, expect, it } from 'vitest';
import { check, found } from './liquid-helpers.js';

const RULE = 'liquid/style-vars';
const layout = (style: string): Record<string, string> => ({ 'layout/theme.liquid': `${style}<div class="theme-demo">{{ content_for_layout }}</div>` });
const messages = async (files: Record<string, string>): Promise<string[]> => found(await check(files, RULE));

describe(RULE, () => {
  it.each([
    ['one variable from a setting', '{% style %}.theme-demo { --logo-h: {{ settings.header.logo_height | at_least: 16 | at_most: 120 }}px; }{% endstyle %}'],
    ['a condition and an assigned value inside', '{% assign h = settings.header.logo_height %}{% style %}{% if h %}.theme-demo { --logo-h: {{ h }}px; --gap: calc(2px + 1rem); --c: #1a2b3c; }{% endif %}{% endstyle %}'],
    ['var() of another variable', '{% style %}.theme-demo { --a: var(--b); --b: {{ settings.x }}; }{% endstyle %}'],
  ])('allows %s', async (_name, style) => {
    expect(await messages(layout(style))).toEqual([]);
    expect(await check(layout(style), 'liquid/layout-single-root')).toEqual([]);
  });

  it.each([
    ['a selector that is not the theme root', '{% style %}body { --a: 1px; }{% endstyle %}', 'is not `.theme-demo`'],
    ['a descendant selector', '{% style %}.theme-demo a { --a: 1px; }{% endstyle %}', 'is not `.theme-demo`'],
    ['a real property', '{% style %}.theme-demo { color: red; }{% endstyle %}', 'not a custom property'],
    ['a url()', '{% style %}.theme-demo { --a: url(https://x.test/a.png); }{% endstyle %}', 'may not'],
    ['a url() built from an output', '{% style %}.theme-demo { --a: url({{ settings.x }}); }{% endstyle %}', 'may not'],
    ['a quoted string', '{% style %}.theme-demo { --a: "x"; }{% endstyle %}', 'may not'],
    ['an @import', '{% style %}@import "https://x.test/a.css"; .theme-demo { --a: 1px; }{% endstyle %}', 'is not `.theme-demo`'],
    ['text after the rule', '{% style %}.theme-demo { --a: 1px; } p { }{% endstyle %}', 'is not `.theme-demo`'],
    ['an output in the selector', '{% style %}.theme-{{ settings.x }} { --a: 1px; }{% endstyle %}', 'is not `.theme-demo`'],
    ['an output as the property', '{% style %}.theme-demo { --{{ settings.x }}: 1px; }{% endstyle %}', 'not a custom property'],
    ['a closing tag in a value', '{% style %}.theme-demo { --a: </style>; }{% endstyle %}', 'may not'],
    ['an empty block', '{% style %}{% endstyle %}', 'outside a'],
  ])('rejects %s', async (_name, style, expected) => {
    const found = await messages(layout(style));
    expect(found.some((message) => message.includes(expected)), found.join(' | ')).toBe(true);
  });

  it('is for the layout only', async () => {
    const found = await messages({ 'snippets/card.liquid': '{% style %}.theme-demo { --a: 1px; }{% endstyle %}' });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('for the layout only');
  });
});
