import { describe, expect, it } from 'vitest';
import { check, errors, found, warnings } from './liquid-helpers.js';

const section = (schema: string, body = '<div></div>'): string => `${body}\n{% schema %}\n${schema}\n{% endschema %}\n`;
const SETTINGS = (core = '') => `[{ "name": "theme_info", "theme_name": "Demo", "theme_slug": "demo", "theme_version": "1.0.0" }${core}]`;

describe('liquid/schema-valid: a section schema', () => {
  const rule = 'liquid/schema-valid';
  const grid = (schema: string) => check({ 'sections/products--grid.liquid': section(schema) }, rule);

  it('passes the fixture, with every optional key', async () => {
    expect(await grid('{ "name": "Grid", "default": true, "purpose": "p", "settings": [{ "id": "a_b1", "type": "object[]", "note": "n", "required": true, "of": [{ "id": "x", "type": "string" }] }], "editable": ["type", "image.fit"], "best_for": ["product", "local_market"], "auto_pick": false, "min_images": 2, "supports_overlay_header": false, "requires_overlay_hero": false, "shape": "grid" }')).toEqual([]);
  });
  it('flags a missing schema on a variant, and invalid JSON', async () => {
    expect(found(await check({ 'sections/products--grid.liquid': '<div></div>' }, rule))[0]).toContain('has no `{% schema %}`');
    expect(found(await grid('{ "name": "x", }'))[0]).toContain('is not valid JSON');
  });
  it('flags a missing name, an unknown key (with the nearest), and a non-object', async () => {
    expect(found(await grid('{ "settings": [] }'))[0]).toContain('`name` is missing');
    const [unknown] = await grid('{ "name": "x", "setings": [] }');
    expect(unknown?.found).toContain('unknown key `setings`');
    expect(unknown?.fix).toContain('`settings`');
    expect(found(await grid('[]'))[0]).toContain('must be a JSON object');
  });
  it('requires a type on every setting, and knows the types', async () => {
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a" }] }'))[0]).toContain('has no `type`');
    const [unknown] = await grid('{ "name": "x", "settings": [{ "id": "a", "type": "strng" }] }');
    expect(unknown?.found).toContain('unknown type `strng`');
    expect(unknown?.fix).toContain('`string`');
  });
  it('checks ids, enum options, `of`, defaults and shapes of values', async () => {
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "A-b", "type": "string" }] }'))[0]).toContain('needs an `id`');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "string" }, { "id": "a", "type": "string" }] }'))[0]).toContain('declared twice');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "enum" }] }'))[0]).toContain('without a list of option strings');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "enum", "options": ["x"], "default": "y" }] }'))[0]).toContain('not one of its options');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "string", "options": ["x"] }] }'))[0]).toContain('is not an `enum`');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "string", "of": [] }] }'))[0]).toContain('is not an `object`');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "boolean", "default": "yes" }] }'))[0]).toContain('default must be a boolean');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "int", "default": 1.5 }] }'))[0]).toContain('whole number');
    expect(found(await grid('{ "name": "x", "settings": [{ "id": "a", "type": "object[]", "of": [{ "id": "b" }] }] }'))[0]).toContain('has no `type`');
  });
  it('checks editable paths, best_for buckets and where shape applies', async () => {
    expect(found(await grid('{ "name": "x", "editable": ["shape"] }'))[0]).toContain('`shape`, which is not a design token');
    expect(found(await grid('{ "name": "x", "best_for": ["bakery"] }'))[0]).toContain('not a business bucket');
    expect(found(await check({ 'sections/header--minimal.liquid': section('{ "name": "x", "shape": "grid" }') }, rule))[0]).toContain('only applies to products');
  });
  it('accepts `bool` and `menu` with a warning, since the editor reads them', async () => {
    const findings = await grid('{ "name": "x", "settings": [{ "id": "a", "type": "bool" }, { "id": "b", "type": "menu" }] }');
    expect(errors(findings)).toEqual([]);
    expect(warnings(findings)).toHaveLength(2);
  });
  it('allows one default variant per scope across sections and core_variants', async () => {
    expect(found(await check({ 'sections/header--other.liquid': section('{ "name": "Other", "default": true, "settings": [] }') }, rule))[0]).toContain('2 header variants are marked');
    expect(found(await check({ 'sections/content--promo.liquid': section('{ "name": "Promo", "default": true, "settings": [] }') }, rule))[0]).toContain('2 content variants are marked');
  });
});

describe('liquid/schema-valid: config/settings_schema.json', () => {
  const rule = 'liquid/schema-valid';
  it('flags a missing file, invalid JSON, a non-list and a missing theme_info', async () => {
    expect(found(await check({ 'config/settings_schema.json': null }, rule))[0]).toContain('no `config/settings_schema.json`');
    expect(found(await check({ 'config/settings_schema.json': '[' }, rule))[0]).toContain('not valid JSON');
    expect(found(await check({ 'config/settings_schema.json': '{}' }, rule))[0]).toContain('must be a list');
    expect(found(await check({ 'config/settings_schema.json': '[]' }, rule))[0]).toContain('no `theme_info`');
  });
  it('flags theme_info fields that are missing or disagree with the theme\'s slug', async () => {
    expect(found(await check({ 'config/settings_schema.json': '[{ "name": "theme_info", "theme_name": "Demo" }]' }, rule))).toHaveLength(2);
    expect(found(await check({ 'config/settings_schema.json': '[{ "name": "theme_info", "theme_name": "D", "theme_slug": "other", "theme_version": "1" }]' }, rule))[0]).toContain('is "other" but the theme\'s slug is "demo"');
  });
  it('allows only the core variants Queek renders, and checks them like a schema', async () => {
    expect(await check({ 'config/settings_schema.json': SETTINGS(', { "name": "core_variants", "subscribe": [{ "id": "floating", "name": "F", "settings": [] }, { "id": "modal", "name": "M", "settings": [] }] }') }, rule)).toEqual([]);
    expect(found(await check({ 'config/settings_schema.json': SETTINGS(', { "name": "core_variants", "subscribe": [{ "id": "hero", "name": "x" }] }') }, rule))[0]).toContain('declares `hero`');
    expect(found(await check({ 'config/settings_schema.json': SETTINGS(', { "name": "core_variants", "gallery": [] }') }, rule))[0]).toContain('not a scope Queek renders variants for itself');
    expect(found(await check({ 'config/settings_schema.json': SETTINGS(', { "name": "core_variants", "content": [{ "id": "default", "settings": [] }] }') }, rule))[0]).toContain('`name` is missing');
  });
});

describe('liquid/no-framework-section', () => {
  const rule = 'liquid/no-framework-section';
  it.each(['faq', 'video', 'quote', 'divider', 'embed', 'table', 'button', 'image', 'reviews', 'callout', 'product_qa', 'metaobjects'])('flags a %s section', async (type) => {
    expect(await check({ [`sections/${type}--mine.liquid`]: section('{ "name": "x" }') }, rule)).toHaveLength(1);
  });
  it('flags the variants Queek renders itself', async () => {
    expect(await check({ 'sections/content--default.liquid': section('{ "name": "x" }') }, rule)).toHaveLength(1);
    expect(await check({ 'sections/subscribe--modal.liquid': section('{ "name": "x" }') }, rule)).toHaveLength(1);
  });
  it('passes the theme\'s own variants, including a subscribe variant Queek does not render', async () => {
    expect(await check({ 'sections/subscribe--hero.liquid': section('{ "name": "x" }'), 'sections/content--promo.liquid': section('{ "name": "x" }') }, rule)).toEqual([]);
  });
});

describe('liquid/file-name', () => {
  const rule = 'liquid/file-name';
  it('flags a section that is not <type>--<variant> or standalone, and a type that does not exist', async () => {
    expect(await check({ 'sections/Promo.liquid': section('{ "name": "x" }') }, rule)).toHaveLength(1);
    expect(found(await check({ 'sections/hero--big.liquid': section('{ "name": "x" }') }, rule))[0]).toContain('`hero` is not a section type');
  });
  it('flags a template Queek does not render, and a missing cart drawer, cart items, search or cart template', async () => {
    expect(await check({ 'templates/collections.liquid': '<p></p>' }, rule)).toHaveLength(1);
    expect(await check({ 'templates/blog.foo.liquid': '<p></p>' }, rule)).toHaveLength(1);
    expect(found(await check({ 'sections/cart-drawer.liquid': null }, rule))[0]).toContain('`sections/cart-drawer.liquid` is missing');
    expect(found(await check({ 'templates/cart.liquid': null }, rule))[0]).toContain('`templates/cart.liquid` is missing');
  });
  it('passes alternates, metaobject types and the optional templates', async () => {
    expect(await check({ 'templates/page.long.liquid': '<p></p>', 'templates/metaobject.recipe.liquid': '<p></p>', 'templates/404.liquid': '<p></p>', 'templates/search.liquid': '<p></p>', 'sections/quick-view.liquid': section('{ "name": "Q" }') }, rule)).toEqual([]);
  });
});

describe('page and product alternates', () => {
  it('liquid/reserved-page-templates flags the policy values', async () => {
    for (const kind of ['returns', 'shipping', 'privacy', 'terms']) {
      expect(await check({ [`templates/page.${kind}.liquid`]: '<p></p>' }, 'liquid/reserved-page-templates')).toHaveLength(1);
    }
    expect(await check({ 'templates/page.faq.liquid': '<p></p>', 'templates/product.returns.liquid': '<p></p>' }, 'liquid/reserved-page-templates')).toEqual([]);
  });
  it('liquid/page-kind-templates warns that a kind template styles every page of the kind', async () => {
    for (const kind of ['about', 'contact', 'faq', 'landing']) {
      const findings = await check({ [`templates/page.${kind}.liquid`]: '<p></p>' }, 'liquid/page-kind-templates');
      expect(warnings(findings)).toHaveLength(1);
      expect(errors(findings)).toEqual([]);
    }
    expect(await check({ 'templates/page.about-long.liquid': '<p></p>' }, 'liquid/page-kind-templates')).toEqual([]);
  });
  it('liquid/alternate-template-name wants a lowercase kebab suffix of at most 40 characters', async () => {
    const rule = 'liquid/alternate-template-name';
    expect(await check({ 'templates/page.long-form.liquid': '<p></p>', 'templates/collection.a1.liquid': '<p></p>' }, rule)).toEqual([]);
    expect(await check({ 'templates/page.Long.liquid': '<p></p>' }, rule)).toHaveLength(1);
    expect(await check({ 'templates/page.long_form.liquid': '<p></p>' }, rule)).toHaveLength(1);
    expect(await check({ 'templates/page.a.b.liquid': '<p></p>' }, rule)).toHaveLength(1);
    expect(await check({ [`templates/page.${'a'.repeat(41)}.liquid`]: '<p></p>' }, rule)).toHaveLength(1);
    expect(await check({ [`templates/page.${'a'.repeat(40)}.liquid`]: '<p></p>' }, rule)).toEqual([]);
  });
  it('liquid/alternate-template-name makes a product alternate place the product fields', async () => {
    const rule = 'liquid/alternate-template-name';
    expect(found(await check({ 'templates/product.long.liquid': '<p></p>' }, rule))[0]).toContain('must place the merchant\'s product fields');
    expect(await check({ 'templates/product.long.liquid': "{% render 'meta' %}", 'snippets/meta.liquid': "{% island 'product-metafields', product: product.p_id %}" }, rule)).toEqual([]);
  });
});
