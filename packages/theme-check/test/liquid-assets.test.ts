import { describe, expect, it } from 'vitest';
import { check, errors, found, warnings } from './liquid-helpers.js';

describe('liquid/css-scoped', () => {
  const rule = 'liquid/css-scoped';
  const css = (source: string) => check({ 'assets/theme.css': source }, rule);

  it('passes selectors under .theme-<slug>, :where() and :is() wrappers, media queries and keyframes', async () => {
    expect(await css('.theme-demo a, .theme-demo.dark b { color: red }\n:where(.theme-demo) .x { margin: 0 }\nhtml :where(.theme-demo) .y { margin: 0 }\n:is(.theme-demo .a, .theme-demo .b) c { x: y }\n@media (min-width: 1px) { .theme-demo .z { x: y } }\n@keyframes spin { from { x: 0 } 50% { x: 1 } to { x: 2 } }\n@font-face { font-family: F; src: url(a.woff2) }')).toEqual([]);
    expect(await css('.theme-demo { .child { color: red } & .other { x: y } }')).toEqual([]);
  });
  it('flags a selector that is not under the theme class, in a list or a media query', async () => {
    expect(found(await css(':root { --a: 1 }'))[0]).toContain('`:root` is not under `.theme-demo`');
    expect(await css('body { margin: 0 }')).toHaveLength(1);
    expect(await css('.theme-demo a, .other { x: y }')).toHaveLength(1);
    expect(await css('@media (min-width: 1px) { .card { x: y } }')).toHaveLength(1);
    expect(await css(':is(.theme-demo a, .other) b { x: y }')).toHaveLength(1);
    expect(await css(':not(.theme-demo) a { x: y }')).toHaveLength(1);
  });
  it('flags a stylesheet that does not parse', async () => {
    expect(found(await css('.theme-demo a { color: red '))[0]).toContain('does not parse');
  });
  it('reads the files a repo theme imports from liquid.ts instead of assets/', async () => {
    const findings = await check({
      'liquid.ts': "import './theme.css';\nimport './styles/a.css';\nexport default {};\n", 'theme.css': '.theme-demo a { x: y }', 'styles/a.css': 'body { x: y }',
      'styles/unused.css': 'p { x: y }', 'assets/theme.css': 'p { x: y }',
    }, rule);
    expect(found(findings)).toEqual(['`body` is not under `.theme-demo`, so it styles outside the theme: every page, checkout and sign-in included']);
    expect(findings[0]?.where).toContain('styles/a.css:1');
  });
});

describe('liquid/no-core-flow-styles', () => {
  const rule = 'liquid/no-core-flow-styles';
  it.each(['.core-checkout__row', '.core-auth-modal', '.core-account-card', '.core-login', '.core-signup-form'])('flags %s', async (selector) => {
    expect(await check({ 'assets/theme.css': `.theme-demo ${selector} { x: y }` }, rule)).toHaveLength(1);
  });
  it('passes the cart and other core blocks, which a theme owns or may style', async () => {
    expect(await check({ 'assets/theme.css': '.theme-demo .core-cart-page__x, .theme-demo .core-block-faq { x: y }' }, rule)).toEqual([]);
  });
});

describe('liquid/logical-properties and liquid/asset-size (warnings)', () => {
  it('warns once per file on physical left/right declarations', async () => {
    const findings = await check({ 'assets/theme.css': '.theme-demo a { margin-left: 1px; padding-right: 2px; text-align: left; float: right; inset: 0 }\n.theme-demo b { margin-inline-start: 1px; left: 0 }' }, 'liquid/logical-properties');
    expect(warnings(findings)).toHaveLength(1);
    expect(findings[0]?.found).toContain('5 physical');
    expect(await check({ 'assets/theme.css': '.theme-demo a { margin-inline-start: 1px; text-align: start; inset-inline-end: 0 }' }, 'liquid/logical-properties')).toEqual([]);
  });
  it('warns on a script over 10 KB gzip, not on a small one', async () => {
    let noise = '';
    for (let i = 0; i < 4000; i++) noise += `${(i * 2654435761 >>> 0).toString(36)},`;
    const findings = await check({ 'assets/big.js': `const data = '${noise}';\n` }, 'liquid/asset-size');
    expect(warnings(findings)).toHaveLength(1);
    expect(findings[0]?.where).toContain('assets/big.js');
    expect(await check({}, 'liquid/asset-size')).toEqual([]);
  });
});

describe('liquid/js-boundary', () => {
  const rule = 'liquid/js-boundary';
  const script = (source: string) => check({ 'assets/theme.js': source }, rule);

  it.each([
    ["const c = document.cookie;", 'document.cookie'],
    ["document.cookie = 'a=1';", 'document.cookie'],
    ["const t = localStorage.getItem('queek_client_access_token');", 'queek_client_access_token'],
    ["sessionStorage.setItem('auth_token', x);", 'sessionStorage.setItem'],
    ["Object.keys(localStorage);", 'walks everything in storage'],
    ["localStorage.key(0);", 'walks everything in storage'],
    ["fetch('/api/v1/client/auth/me');", 'reaches checkout, sign-in or account'],
    ["fetch('/api/v1/client/store/orders');", 'reaches checkout, sign-in or account'],
    ["fetch('/checkout/pay', { method: 'POST' });", 'reaches checkout, sign-in or account'],
    ["const x = new XMLHttpRequest(); x.open('GET', '/account/orders');", 'reaches checkout, sign-in or account'],
    ["import fs from 'fs';", 'server-only module'],
    ["import { readFile } from 'node:fs/promises';", 'server-only module'],
    ["import { NextResponse } from 'next/server';", 'server-only module'],
    ["const fs = require('child_process');", 'server-only module'],
    ["const m = await import('server-only');", 'server-only module'],
  ])('flags %s', async (source, message) => {
    const findings = await script(source);
    expect(findings.length).toBeGreaterThan(0);
    expect(errors(findings).map((finding) => finding.found).join('\n')).toContain(message);
  });
  it('warns, not rejects, on a request to another host', async () => {
    const findings = await script("fetch('https://api.example.com/x');");
    expect(errors(findings)).toEqual([]);
    expect(warnings(findings)).toHaveLength(1);
  });
  it('passes storage the theme owns, same-store requests, links to /account, and the cart API object', async () => {
    expect(await script("localStorage.setItem('demo-seen', '1'); fetch('/api/v1/client/store/products'); location.href = '/account'; Queek.cart.add([]); fetch('/shop?q=a');")).toEqual([]);
  });
  it('rejects every script of a theme Queek has not marked first-party, whatever its author says', async () => {
    const outside = await check({}, rule, {});
    expect(outside).toHaveLength(1);
    expect(outside[0]?.found).toContain('ships no browser script yet');
    // The theme's own word counts for nothing: the flag comes only from the caller.
    expect(await check({ 'theme.config.ts': "export default { name: 'Demo', slug: 'demo', author: 'Queek' };" }, rule, {})).toHaveLength(1);
    expect(await check({}, rule, { firstParty: true })).toEqual([]);
  });
  it.each(['assets/x.cjs', 'assets/x.JS', 'assets/x.Mjs', 'assets/x.jsx', 'assets/x.ts', 'assets/nested/x.TSX', 'assets/x.wasm'])('counts %s as a script for an outside theme', async (path) => {
    const findings = await check({ [path]: 'export {};' }, rule, {});
    expect(findings.filter((finding) => finding.where?.includes(path))).toHaveLength(1);
  });
  it('does not call a real token key a token: grid_token passes, id_token is flagged', async () => {
    expect(await script("sessionStorage.setItem('grid_token', '1'); localStorage.getItem('valid-tokens');")).toEqual([]);
    expect(await script("sessionStorage.setItem('id_token', '1');")).toHaveLength(1);
    expect(await script("localStorage.getItem('authToken');")).toHaveLength(1);
  });
  it('reports a request to a checkout or auth path once', async () => {
    expect(await script("fetch('/api/v1/client/auth/me');")).toHaveLength(1);
  });
});

describe('liquid/cart-uses-api', () => {
  const rule = 'liquid/cart-uses-api';
  const script = (source: string) => check({ 'assets/theme.js': source }, rule);

  it.each([
    ["fetch('/cart/add.js', { method: 'POST', body: data });"],
    ["fetch('/api/v1/client/store/cart', { body: JSON.stringify(x) });"],
    ["const r = new XMLHttpRequest(); r.open('POST', '/cart/change.js');"],
    ["navigator.sendBeacon('/cart/update.js', data);"],
    ["localStorage.setItem('cart', JSON.stringify(c));"],
    ["localStorage.removeItem('queek-cart');"],
    ["localStorage.clear();"],
    ["import { useCartStore } from '@usequeek/theme-kit/stores/cart-store';"],
    ["import { useShopCart } from '@usequeek/theme-kit/hooks/use-shop-cart';"],
  ])('flags %s', async (source) => {
    expect(await script(source)).toHaveLength(1);
  });
  it('passes reading the cart, Queek.cart and unrelated storage', async () => {
    expect(await script("fetch('/cart.js'); Queek.cart.change({ line: 0, quantity: 2 }); localStorage.setItem('demo-tab', 'a'); fetch('/api/v1/client/store/products', { method: 'POST' });")).toEqual([]);
  });
  it('flags a cart form that posts, or a link that changes the cart by URL, in the cart template, drawer or a snippet they render', async () => {
    expect(await check({ 'templates/cart.liquid': '<form action="/cart" method="post"></form>' }, rule)).toHaveLength(1);
    expect(await check({ 'sections/cart-drawer.liquid': "{% render 'lines' %}", 'snippets/lines.liquid': '<a href="/cart/change?line=1&quantity=0">x</a>' }, rule)).toHaveLength(1);
    expect(await check({ 'sections/cart-items.liquid': '<form method="POST"></form>' }, rule)).toHaveLength(1);
  });
  it('passes a search form in the cart template, and a post form outside the cart files', async () => {
    expect(await check({ 'templates/cart.liquid': '<form action="/shop" method="get"></form>', 'snippets/card.liquid': '<form method="post"></form>' }, rule)).toEqual([]);
  });
});

describe('liquid/cart-change-loop', () => {
  const rule = 'liquid/cart-change-loop';
  it('warns when a cart:change handler calls cart.get()', async () => {
    const findings = await check({ 'assets/theme.js': "Queek.on('cart:change', async () => { const cart = await Queek.cart.get(); render(cart); });" }, rule);
    expect(warnings(findings)).toHaveLength(1);
    expect(warnings(await check({ 'assets/theme.js': "Queek.on('cart:change', function () { window.Queek.cart.get(); });" }, rule))).toHaveLength(1);
  });
  it('passes a handler that uses the event\'s cart, and a get() outside a handler', async () => {
    expect(await check({ 'assets/theme.js': "Queek.on('cart:change', (cart) => render(cart)); Queek.on('section:load', () => Queek.cart.get()); Queek.cart.get();" }, rule)).toEqual([]);
  });
});
