# @usequeek/theme-check

The rules a [Queek](https://usequeek.com) storefront theme is checked against, as a library.
Most people want the command line instead: `npx queek theme check` from
[`@usequeek/cli`](https://www.npmjs.com/package/@usequeek/cli).

Requires Node.js 22.12 or later and `@usequeek/theme-kit` in the theme's project.

```bash
npm install --save-dev @usequeek/theme-check
```

```ts
import { checkTheme, formatStylish, rejects } from '@usequeek/theme-check';

const result = await checkTheme('theme');          // the folder with manifest.ts
console.log(formatStylish(result, { color: true }));
process.exitCode = rejects(result.findings).length > 0 ? 1 : 0;
```

Each finding: `rule` (a stable id), `severity` (`reject` blocks submission, `warn` is advice),
`where`, `found`, `fix` and `docs` (a link into the
[theme contract](https://github.com/usequeek/theme-starter/blob/main/docs/THEME.md)).
`AT_SUBMISSION` lists the checks only Queek can run — against its other themes, with a server
render, or on its storage.

Theme modules (`theme.config.ts`, `manifest.ts`) load through jiti from the theme's own
project, so the project must have `@usequeek/theme-kit` installed.

Rule `theme/markdown-html` (reject) — `renderMarkdown` returns React elements, not an
HTML string, so passing it to `dangerouslySetInnerHTML` renders "[object Object]".

Theme string rules (warnings by default, configurable like any warning):

- `theme/locale-key-naming` — every key in `locales/*.json` is dotted lowercase
  `scope.thing.state` (at most 40 chars so `<slug>.<key>` stays within 64, no hyphens), values are
  strings or plural maps (≤1000 chars, no raw HTML, no empties), at most 3400 keys per file.
- `theme/locale-file-parity` — every `locales/{lang}.json` key exists in `en.default.json`
  (English is the fallback authority) and its `{variables}` stay a subset of the English ones.
  Brand tokens that may stay untranslated live in `src/allowlist/brand-names.json`.
- `theme/locale-key-exists` — every `t('a.b')` call in TS/TSX (through `t`, `*.t`, or an alias
  bound to `useThemeStrings()` / `createThemeStrings()` / `getThemeStrings()`, e.g.
  `const ts = …` or `const { t: translate } = …`) resolves to the theme's own
  `locales/en.default.json` or the kit core dictionary (a missing key renders EMPTY, never the
  raw key); dynamic keys are info-only. Limitation: a bound `t` handed to another file's
  helper under a different parameter name is not followed.
- `theme/locale-key-unused` (info) — `en.default.json` keys nothing references are dead copy.
- `theme/no-hardcoded-strings` — shopper-visible JSX text and copy-attribute literals
  (`aria-label`, `aria-description`, `placeholder`, `title`, `alt`, `label`, plus
  `actionLabel`/`moreLabel`) go through `t()`, not hard-coded. Merchant data
  (`{product.title}`), non-copy attributes, brand/unit tokens and strings already inside
  `t()` never flag.

Kit core keys come from the generated snapshot in `src/kit-core-strings.ts` (no new
dependency). Regenerate it with
`scripts/sync-kit-core-strings.mjs <path to theme-kit's locales/en.default.json>` (or set
`KIT_DICTIONARY_PATH`); the script also refreshes the committed copy at
`test/fixtures/kit-en.default.json`, which the drift test compares (in CI too, via
`KIT_DICTIONARY_PATH`). The snapshot is layered over the theme project's own installed kit
dictionary when readable.

## Liquid rules

A theme written in Liquid (`layout/`, `sections/`, `snippets/`, `templates/`, `assets/`, `config/settings_schema.json`) is checked by the `liquid/*` rules. They run on every `checkTheme()` and are silent on a theme with no Liquid files, so a React theme sees no difference. A rule marked *error* blocks submission; *warning* is advice a project can turn off or promote in `.queek-theme.yml`.

`checkTheme(dir, { env: { firstParty: true } })` marks a theme as one of Queek's own. Only Queek's pipeline passes it; there is no command-line flag for it. It lifts the interim script ban of `liquid/js-boundary` and lets a repo theme's `liquid.ts` import its adapter in `theme/core-boundary`. A theme's own `author` is never read, and the option is read from the caller before any theme code runs.

**The checker runs a theme's `theme.config.ts` and `manifest.ts` in its own process**, so none of this holds against a theme whose code is hostile: code running in the same process can patch built-ins (`RegExp.prototype.test`, `Array.prototype.push`, iterators) and change any result, including this one. An uploaded theme is therefore never checked with `checkTheme`: it goes through `checkUploadedTheme` (below), which runs none of its code. Only Queek's own repo themes and a developer's own machine use `checkTheme`. The `liquid/*` rules themselves read nothing but the theme's files.

Liquid files are read with an MIT-licensed Liquid and HTML parser, in strict mode, so an error is reported at the line the renderer would fail on. Each finding names the file and line, says what is wrong and how to fix it, and links back to its heading here.

| Rule | Level | Scope | What it checks |
|---|---|---|---|
| `liquid/syntax-error` | error | file | every file parses: tags and HTML elements balance, and tag arguments are ones the strict renderer can read |
| `liquid/unsupported-tag-filter` | error | file | only tags and filters the renderer has |
| `liquid/reserved-word` | error | file | no variable named `empty`, `blank`, `true`, `false`, `nil` or `null` |
| `liquid/missing-snippet` | error | theme | `{% render %}` names a snippet that exists, as a quoted string |
| `liquid/missing-asset` | error | theme | `\| asset_url` names a file that exists under `assets/` |
| `liquid/schema-valid` | error, warning | theme | section `{% schema %}` blocks and `config/settings_schema.json` |
| `liquid/file-name` | error | theme | section and template file names, and the required cart files |
| `liquid/no-framework-section` | error | file | no section file for a block or variant Queek renders itself |
| `liquid/layout-single-root` | error | theme | the layout is one root element with `theme-<slug>` around `{{ content_for_layout }}`, or a full document around `{{ content_for_header }}` and `{{ content_for_layout }}` |
| `liquid/json-in-attribute` | error | file | `\| json` only where its quotes cannot break the markup |
| `liquid/no-inline-script` | error | file | no inline script, handler, `srcdoc` or `javascript:` link |
| `liquid/no-raw-text-in-foreign` | error | file | no raw-text element inside `<svg>`, `<math>` or `<noscript>` |
| `liquid/reserved-attribute` | error | file | no `data-qk-*` attributes |
| `liquid/island-known` | error, warning | file | every `{% island %}` names a real island and gives it what it reads |
| `liquid/island-placement` | error | file | no island inside an element the HTML parser moves |
| `liquid/announcement-class` | error | theme | the announcement bar keeps a class containing `announcement` |
| `liquid/product-marker` | error | theme | every `products--*` section marks each product it draws |
| `liquid/css-scoped` | error | theme | every CSS selector sits under `.theme-<slug>` |
| `liquid/style-vars` | error | file | `{% style %}` only in the layout, only `--custom: value` rules on the theme root |
| `liquid/no-core-flow-styles` | error | theme | no selector for checkout, sign-in or account markup |
| `liquid/js-boundary` | error, warning | file | theme scripts stay out of tokens, cookies, checkout and account |
| `liquid/cart-uses-api` | error | theme | the cart changes only through `Queek.cart` or `data-queek-action` |
| `liquid/cart-change-loop` | warning | file | a `cart:change` handler does not call `cart.get()` |
| `liquid/alternate-template-name` | error | theme | `<type>.<suffix>.liquid` names, and the product fields on a product alternate |
| `liquid/reserved-page-templates` | error | file | no `page.returns`, `page.shipping`, `page.privacy` or `page.terms` |
| `liquid/page-kind-templates` | warning | file | a `page.about`, `page.contact`, `page.faq` or `page.landing` template styles every page of that kind |
| `liquid/max-file-size` | error | file | a Liquid file stays under 256 KB (its schema not counted) |
| `liquid/nesting-depth` | warning | file | control flow nested no deeper than 10 |
| `liquid/complexity` | warning | file | branches and loops in a file add up to at most 120 |
| `liquid/remote-asset` | warning | file | images, media and stylesheets come from the theme, not another host |
| `liquid/img-width-and-height` | warning | file | a literal `<img>` has `width` and `height` |
| `liquid/img-srcset` | error | file | a store photograph is drawn with `\| image_tag`, or its `<img>` carries `srcset` and `sizes` |
| `liquid/full-bleed-image-intent` | warning | file | an `image_tag` whose `sizes` is 1200 px or wider on a 1440 px desktop uses `intent: 'section'` |
| `liquid/asset-size` | warning | theme | scripts under 10 KB gzip each, CSS under 100 KB gzip in total |
| `liquid/logical-properties` | warning | theme | CSS uses logical properties so right-to-left languages mirror |
| `liquid/hardcoded-colour` | warning | file | a colour in the theme's CSS or markup reads a token (`var(--brand-…, #fallback)`), or is marked as kept on purpose |

**Scope.** Every rule declares what its findings are a function of. A `file` rule reads one file: its findings for a file are a function of that file's bytes, its path and the check's inputs (the theme's slug, how a file is named in a finding), so they are the same until that file changes. A `theme` rule reads the whole tree (a name that must exist, a render graph, a total) and runs again on every check. A rule that does not say is run as `theme`; a test fails one that is not declared. The incremental check below relies on this.

The renderer is Liquid 5.14 in strict mode with `include` removed, plus the `schema` and `island` tags and these filters on top of the standard ones: `asset_url`, `benefit_icon`, `handle`, `handleize`, `h`, `image_tag`, `image_url`, `inline_markdown`, `json`, `link_to`, `markdown`, `money`, `money_with_currency`, `money_without_currency`, `placeholder_svg_tag`, `strip_markdown`, `t`, `video_embed_url`. The lists the rules use are in `src/liquid/registry.ts`.

### `liquid/syntax-error`

The renderer parses in strict mode and fails the whole section on a syntax error. The rule reports files that do not parse (an unclosed `{% if %}`, an element closed in the wrong place), `{{ }}` outputs that are not an expression (`{{ a b }}`, `{{ x | | upcase }}`), and tags whose arguments the parser cannot read: a filter inside `{% render %}` arguments (assign the filtered value first), or a condition that chains `and`/`or` with `contains` and a comparison (nest the `if` tags).

### `liquid/unsupported-tag-filter`

A tag or filter the renderer does not have fails the page. Tags there is no equivalent of: `include` (use `render`), `section`, `sections`, `content_for`, `form`, `paginate`, `layout`, `stylesheet`, `javascript`. Whole filter families that are not available: `color_*`, `font_*`, `payment_*`, `customer_*`. The finding suggests the nearest filter that exists.

### `liquid/reserved-word`

Liquid reads `empty`, `blank`, `true`, `false`, `nil` and `null` as values. A variable, capture, loop variable or `render` argument with one of those names can never be read back: `{% if empty %}` tests the value `empty`, not your variable.

### `liquid/missing-snippet`

`{% render 'name' %}` needs `snippets/name.liquid`, and the name must be a quoted string, never a variable.

### `liquid/missing-asset`

`{{ 'file.css' | asset_url }}` needs `assets/file.css`. The name is a plain file name directly under `assets/` (letters, digits, `.`, `_`, `-`): a folder or `..` is an error, and such a stylesheet is never read.

### `liquid/schema-valid`

Every `sections/<type>--<variant>.liquid` has one `{% schema %}` of valid JSON: a `name`, an ordered `settings` list where every setting has an `id` (lowercase, digits, underscores, unique) and a `type`, enums with `options`, defaults that match their type, `editable` design-token paths, `best_for` business buckets, and `shape` only on products, categories and gallery sections. The types are `string`, `text`, `markdown`, `image`, `video`, `url`, `int`, `number`, `boolean`, `color`, `string[]`, `image[]`, `object`, `object[]` and `enum`; `bool` and `menu` are read by the editor and accepted with a warning. A scope has at most one `"default": true`, counting `core_variants`.

`config/settings_schema.json` needs a `theme_info` entry (`theme_name`, `theme_slug` matching the theme's slug, `theme_version`), and `core_variants` may declare only what Queek renders itself: `content/default` and `subscribe/inline|floating|modal`.

### `liquid/file-name`

Sections are `<type>--<variant>.liquid` with a type of `header`, `footer`, `subscribe`, `gallery`, `products`, `categories`, `content`, `contact` or `blog`, or one of the standalone sections `cart-drawer`, `cart-items`, `predictive-search`, `quick-view`. Templates are the page types Queek renders (`index`, `page`, `product`, `collection`, `blog`, `article`, `gallery`, `cart`, `search`, `list-collections`, `shop`, `policies`, `metaobject`, `404`, `password`) with `<suffix>` alternates. `sections/cart-drawer.liquid`, `sections/cart-items.liquid`, `sections/predictive-search.liquid` and `templates/cart.liquid` are required.

### `liquid/no-framework-section`

Queek draws these block types on every theme: `divider`, `embed`, `video`, `table`, `button`, `image`, `reviews`, `faq`, `callout`, `quote`, `product_qa`, `metaobjects`; and these variants: `content/default`, `subscribe/inline`, `subscribe/floating`, `subscribe/modal`. A section file for one would never be used. Style them with `.theme-<slug> .core-block-<type>`.

### `liquid/layout-single-root`

`layout/theme.liquid` renders exactly one root element around exactly one `{{ content_for_layout }}`, with `class="theme-<slug>"` on it. Queek keeps only the root's `class`, `id` and `data-*` attributes and adds its own markers to it, so other attributes are dropped, and the root cannot be `<html>`, `<head>` or `<body>`.

A layout whose first output is `<!doctype html>` (only space, tab, line breaks, comments, `{% assign %}`, `{% capture %}` and `{% doc %}` before it: `{% liquid %}` can print, and `&nbsp;` or U+FEFF is text) is a **full layout**: the theme writes the whole document, and Queek puts the page into it. A doctype anywhere else is an error.

```liquid
<!doctype html>
<html class="no-js">
  <head>
    <link rel="icon" href="{{ 'favicon.png' | asset_url }}">
    {{ content_for_header }}
  </head>
  <body class="theme-<slug>">
    {{ content_for_layout }}
  </body>
</html>
```

- `{{ content_for_header }}` is printed exactly once, as a direct child of `<head>`: not inside another element (`<noscript>` and `<template>` make it inert), a Liquid tag or an attribute. `<head>` holds only `<meta>`, `<link>`, `<style>`, data `<script>`, comments, and Liquid that prints nothing else (`{% if %}` branches and rendered snippets are read the same way): text (any character but space, tab or a line break, `&nbsp;` included) or any other element makes the browser close `<head>` early and move the platform head into `<body>`. A `<script>` whose text holds `<!--` or `<script` is an error: it keeps the browser inside the script past `</script>`; write `<` as `\u003c`. It is the platform's head: charset and viewport, the title, description, canonical, robots, hreflang, Open Graph and Twitter tags from the store's own settings, the consent and platform scripts, the platform and theme stylesheets and the theme's `{% style %}` variables.
- `{{ content_for_layout }}` is printed exactly once, inside `<body>`, as markup (not in an attribute, `<template>`, `<noscript>` or `<textarea>`): the header section, the page and the footer section.
- `<body>` carries `class="theme-<slug>"`.
- Queek writes `lang`, `dir` and `data-mode` on `<html>`, and `data-brand-root` and `style` (the store's brand variables) on `<body>`. A layout that sets any of them is an error.
- `<title>`, `<meta charset>`, `<meta name="viewport">`, `<meta name="description">` (names and properties read trimmed, in any case), the crawler directives (`robots`, `googlebot`, `googlebot-news`, `bingbot`, any name ending in `bot`), `og:*` and `twitter:*` meta, `<link rel="canonical">` and `<link rel="alternate" hreflang>` are errors anywhere in `<head>` or `<body>` (an SVG's own `<title>` is fine): `content_for_header` prints them. A `<meta>` or `<link>` in `<head>` whose `name`, `rel`, `property`, `http-equiv`, `charset` or `hreflang` is built with Liquid is an error, since it cannot be checked. `<meta http-equiv>` is an error anywhere (`liquid/no-inline-script`).
- A full layout may add: attributes on `<html>` and `<body>` (other than the ones above), a favicon, font preloads, its own `assets/*.css` stylesheets (loaded after the platform's), other `<meta>` tags, and markup in `<body>` around `{{ content_for_layout }}`.

### `liquid/json-in-attribute`

`{{ x | json }}` prints JSON, whose own `"` ends a double-quoted attribute. It is allowed inside `<script>` (for example `<script type="application/json">`), inside a single-quoted attribute, or when the last filter is `escape`: `data-x="{{ x | json | escape }}"`. Anywhere else it is an error. The rule follows a variable assigned from `| json` (through trimming and joining filters), or captured around JSON output, to where it is printed, and reads `{% echo %}` like `{{ }}`. In an unquoted attribute JSON is always an error, escaped or not, because its first space ends the value.

### `liquid/no-inline-script`

Pages are served under a strict script policy. A theme's markup has no `<script>` other than `type="application/json"` (the type written on the tag itself), no `on*` event attributes, no `srcdoc`, and no `javascript:` URLs (entities, Liquid and a printed literal that spell the scheme are read as it). Element names are written out, never built with Liquid. An attribute name may have a fixed start before its Liquid (`aria-{{ k }}`, `data-al-{{ k }}`) but not one that could spell `on…` or `data-qk-…` (`on{{ k }}`, `data-{{ k }}`, `{{ k }}`), and Liquid output may not sit between attributes, since that hides handlers from the check. `<base>`, `<meta http-equiv>`, an `<animate>` or `<set>` of `href`, a `style` attribute with a script URL or `expression()`, and an `<object>` or `<embed>` loading a `data:` document are errors too. The contents of `{% raw %}` blocks and inline `<svg>` (any case) are read as markup. Behaviour goes in `assets/theme.js`; data for it goes in `<script type="application/json" data-queek-json>`.

### `liquid/no-raw-text-in-foreign`

Browsers read `<style>`, `<script>`, `<title>`, `<textarea>`, `<xmp>`, `<iframe>`, `<noembed>`, `<noframes>` and `<noscript>` as raw text in HTML but as ordinary elements inside `<svg>`, `<math>` and `<noscript>`, so the same markup means two things. They are not allowed inside those three, and an attribute inside `<noscript>` may not contain `</noscript`. Name an svg with `role="img"` and `aria-label`, not a `<title>` child. Inline `<svg>` content is read like any other markup.

### `liquid/reserved-attribute`

`data-qk-*` attributes belong to Queek's own markup (section wrappers, the engine marker, pending state, the paths of islands). A theme's copy is removed from its output, and a `data-` name built with Liquid is an error because it hides the reserved names. Use another prefix, or a `data-queek-*` binding such as `data-queek-action`.

### `liquid/island-known`

`{% island 'name', key: value %}` places a Queek component. The name is a quoted string naming one of: `powered-by`, `variant-picker`, `add-to-cart`, `product-metafields` (`exclude`), `size-guide`, `negotiable-tag`, `make-offer`, `enquire`, `product-data`, `app-blocks`, `language-switcher`, `market-switcher`, `follow-card`, `subscribe-form`, `page-blocks`, `post-meta` (`class_name`), `post-categories` (`class_name`, `item_class`), `blog-share` (`class_name`), `blog-related` (`heading`, `class_name`), `blog-category-filter` (`variant`, `class_name`), `blog-pagination` (`class_name`). The name cannot come from a variable, because the server resolves it before the page renders. Arguments are strings, numbers, booleans or variables holding them, never filters or lists. The product islands need `product: product.p_id`, and `app-blocks` needs `target: 'product'`. An argument an island does not read is dropped, which is reported as a warning, as is an island the runtime documents but does not render yet (`quantity`, `product-addons`, `line-text`, `variant-metafields`, `collection-metafields`, `post-metafields`, `password-form`).

### `liquid/island-placement`

The HTML parser moves block content out of `p`, `a`, `button`, `label`, headings, table parts and `select`, so an island placed inside one lands elsewhere. Put it next to the element, in a `div`.

### `liquid/announcement-class`

The merchant editor finds the announcement bar by a class containing `announcement`. A file that draws `header.announcement` (or carries `data-queek-announcement`) needs an element with such a class in the file, in a snippet it renders, or on the section or snippet that renders it.

### `liquid/product-marker`

Queek counts the products a `products--*` section draws by counting `data-queek-product` attributes, so every such section (or a snippet it renders) puts `data-queek-product="{{ product.p_id }}"` on each product.

### `liquid/css-scoped`

Theme CSS loads on every page, checkout and sign-in included. Every selector must therefore sit under `.theme-<slug>`, directly or inside `:where()` / `:is()`, so it cannot match outside the theme. The CSS read is what the repo entry `liquid.ts` imports (or else every file under `assets/`), every stylesheet a `<link rel="stylesheet" href="{{ 'x.css' | asset_url }}">` loads (a `rel` built with Liquid is read as `stylesheet`), and the text of every `<style>` element, with Liquid left out. A sibling combinator (`~`, `+`) right after the theme root reaches outside it, so it is an error. Nested rules are read as the browser reads them (`.a { body:has(&) {} }` styles `body`), and `@scope (.theme-x)` counts as the scope. `@import`, and a stylesheet loaded from a remote or computed address, load CSS the checker cannot see, so they are errors. Keyframes and font faces have no selectors of their own.

### `liquid/style-vars`

`{% style %}` is how the layout sets CSS variables from the store's settings; Queek puts the block in the head before first paint. It may appear in `layout/theme.liquid` only, and holds nothing but rules whose selector is `.theme-<slug>` and whose declarations are custom properties: `{% style %}.theme-x { --logo-h: {{ settings.header.logo_height | at_least: 16 | at_most: 120 }}px; }{% endstyle %}`. A value is letters, digits, spaces and `# % . , ( ) + - * /`: a number, a colour, a keyword, `calc()` or `var(--other)`; no `url()`, `image-set()`, `attr()`, quote, `;`, `:`, brace, `<`, `&`, backslash, `@` or comment, so a setting a merchant types cannot fetch anything, close the element or open another rule. Liquid tags such as `{% if %}` may shape the block. Queek rebuilds the block from the parts it recognises and drops the rest, so a hostile value costs only its own variable.

### `liquid/no-core-flow-styles`

Checkout, sign-in and account are drawn by Queek in the store's brand colours and fonts. A selector naming `.core-checkout*`, `.core-auth*`, `.core-account*`, `.core-login*` or `.core-signup*` is an error, including an escaped spelling (`.core\2d checkout`) and a `class` attribute pattern that reaches them (`[class^="core-ch"]`). The cart is the theme's own and is not part of this.

### `liquid/js-boundary`

Theme scripts (`assets/**/*.js`) may use the catalogue, `Queek.cart` and `Queek.sections`. They may not read or write sign-in tokens (the `queek_client_*` keys, any storage key that names a token or credential, `document.cookie`, walking all of `localStorage`), call checkout, sign-in or account API paths, or import server-only modules (`fs`, `child_process`, `next/server`, `node:*`…). A request to another host is a warning. Until scripts from outside authors are served from their own host, a theme that Queek's pipeline has not marked first-party (`env.firstParty`) ships no browser script at all: every script-like file under `assets/` (`.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.tsx`, `.mts`, `.cts`, `.wasm`, any case) is an error. The script checks read the code, not its intent: a key or path built at run time is not seen.

### `liquid/cart-uses-api`

The cart changes through `Queek.cart.add/change/update/clear` or a `data-queek-action` binding, so prices, add-ons and checkout stay in step. Scripts may not post to cart URLs, write the cart's storage keys or import the cart store; the cart template, drawer and cart items (and the snippets they render) may not use `<form method="post">` or links like `/cart/change?…`.

### `liquid/cart-change-loop`

`Queek.cart.get()` fires `cart:change`. A `cart:change` handler that calls `get()` fires itself forever and freezes the page. Use the cart the event carries.

### `liquid/alternate-template-name`

`product.<suffix>.liquid`, `page.<suffix>.liquid`, `collection.<suffix>.liquid` and `article.<suffix>.liquid` take a suffix of lowercase words joined by hyphens, at most 40 characters. A product alternate places `{% island 'product-metafields', product: product.p_id %}` itself or in a snippet.

### `liquid/reserved-page-templates`

The page template values `returns`, `shipping`, `privacy` and `terms` already mean store policies, so `page.returns.liquid` and the like are not allowed.

### `liquid/page-kind-templates`

A theme that ships `page.about.liquid`, `page.contact.liquid`, `page.faq.liquid` or `page.landing.liquid` styles every page of that kind, including the pages a merchant's AI assistant builds. That is the point of a kind template, so this is a warning to make sure it is meant.

### `liquid/max-file-size`

A layout, section, snippet or template over 256 KB (its `{% schema %}` not counted) is rejected. Split it into snippets.

### `liquid/nesting-depth`

A warning when `if`, `unless`, `for`, `case` or `tablerow` nest more than 10 deep.

### `liquid/complexity`

A warning when a file's branches, loops and `and`/`or` conditions score more than 120. Move parts into snippets.

### `liquid/remote-asset`

A warning for `<img>`, `<source>`, `<video>`, `<audio>`, `<script>` and stylesheet `<link>` loading from another host. Put the file under `assets/`.

### `liquid/img-width-and-height`

A warning for a literal `<img>` without `width` and `height`, which makes the page shift as it loads. `| image_tag` writes both.

### `liquid/img-srcset`

An error for a literal `<img>` (or a lazy one's `data-src`) showing a store photograph without both `srcset` and `sizes` (`data-srcset`/`data-sizes` count). A store photograph is an output that picks one of an Image's sources (`image.sources.card.src`), reads an image's `.url` (`c.image.url`, `product.images[1].url`) or runs `| image_url`, or an address naming a sized copy such as `-card.webp`; a setting holding a plain address and the theme's own files (`| asset_url`) are not judged. One fixed copy is soft on a sharp screen and heavy on a small one. Draw it with `{{ image | image_tag: intent: 'card' }}`, naming the intent for the box, and pass `sizes:` when the box is not the intent's: the kit's `card` sizes assume a two-column phone grid, so a one-column tile needs its own.

### `liquid/full-bleed-image-intent`

A warning for an `image_tag` whose literal `sizes` gives the photograph 1200 CSS px or more on a 1440 px desktop (a slideshow, a banner, a cropped hero; the first entry whose `min-width`/`max-width` condition holds there) with an intent other than `section`. Every other intent's srcset stops at 1600 px, and a 1440 px desktop at DPR 2 draws 2880; `section` runs w1200, w1600 and the original when that is wider.

### `liquid/asset-size`

A warning when a script is over 10 KB gzip, or the theme's CSS is over 100 KB gzip in total. Load heavy parts on interaction with a dynamic `import()`.

### `liquid/logical-properties`

A warning, once per CSS file, for physical `left`/`right` declarations (`margin-left`, `padding-right`, `text-align: left`, `float: right`, `left`, `right`…). Use `margin-inline-start`, `padding-inline-end`, `inset-inline-start` and `text-align: start` where the layout should mirror in right-to-left languages.


### `liquid/hardcoded-colour`

A warning for each colour a theme writes out that the merchant's colours cannot reach: a hex, `rgb()`, `hsl()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`, `color()` or named colour in a colour-bearing declaration (`color`, `background`, `border`, `outline`, `box-shadow`, `fill`, `stroke`…), in a custom property's definition (`--x: #hex`), in a `<style>` or `{% style %}` block, in a `style=""` attribute or in an SVG `fill`, `stroke` or `stop-color` attribute. A see-through colour is a colour too, a light one (lightness over 85%) used as a `background` included. It reads every stylesheet the theme ships and every Liquid file outside `{% schema %}`.

Not reported:

- the fallback of a token, `var(--brand-danger, #D43F1F)` (on a Queek page every `--brand-*` token is set, so the fallback is never drawn);
- a partner of a token in `color-mix()`, `color-mix(in oklab, var(--brand-accent) 30%, #C99068)`;
- `#fff`, `#000`, `white`, `black`, `transparent`, `currentColor`, and pure white or black at any alpha;
- a dark see-through scrim (lightness 25% or under) in `background`, `box-shadow`, `text-shadow`, `filter`, `backdrop-filter`, `mask`, or a custom property named for a shadow, scrim, overlay, backdrop or shade;
- a colour inside a `url(data:…)` image (listed apart by `hardcodedColourSites`, never a warning);
- `{% schema %}` defaults.

Read the colour from the token that plays its role (the twelve colour settings reach a page as `--brand-bg`, `--brand-surface`, `--brand-surface-muted`, `--brand-text`, `--brand-text-muted`, `--brand-primary`, `--brand-accent`, `--brand-on-accent`, `--brand-border`, `--brand-success`, `--brand-warning`, `--brand-danger`), keeping today's colour as the fallback. A colour no token fits (a hairline, a backdrop behind photographs) stays, marked with its reason right before its rule:

```css
/*! hardcoded-colour: intentional - the hairline between two bands has no colour setting */
.theme-roast .rs-band { border-color: #9B6D4A; }
```

Write the marker as a legal comment (`/*!`) before the rule: a packaged theme's `assets/theme.css` is minified into one line, and the minifier keeps a `/*!` comment there, before its rule, and drops every other comment and any comment inside a rule (it also keeps one copy of identical legal comments, so `queek theme package` numbers a repeated reason, ` (2)`, before minifying). A marker before a rule covers every declaration of that rule and nothing else, in the source and in the packaged sheet alike, so give the colours you keep a rule of their own when the rest should still be checked. A marker inside a rule (`/*` or `/*!`) covers that rule's declarations on its line and the line after, but only in an unminified sheet. In markup, an HTML or Liquid comment holding the marker covers a `style=""` or SVG colour attribute on its line or the line after. A marker with no reason marks nothing and is itself a warning. `hardcodedColourSites(context)` lists every site, the marked ones with their reasons.

## Uploaded themes

```ts
import { checkUploadedTheme, rejects } from '@usequeek/theme-check';

const { findings } = await checkUploadedTheme('upload');   // the unpacked upload
const accepted = rejects(findings).length === 0;
```

`checkUploadedTheme` checks a theme from its files with **none of its code executed**: no `theme.config.ts`, `manifest.ts`, `liquid.ts`, package or kit module is imported, so code in an upload cannot patch a built-in a rule relies on. The theme describes itself in `theme.config.json`, the JSON twin of `theme.config.ts` (`{ "name": "…", "slug": "…", "version": "1.0.0", … }`), and its theme-level manifest is `config/settings_schema.json`. An upload is always an outside theme: a `firstParty` option is ignored, so it ships no browser script until Queek's locked shopper pages are live.

It runs `upload/files`, every `liquid/*` rule and the locale rules that read only JSON (`UPLOAD_RULES`). When the tree is unsafe to read (a link, a special file, a file or a total past the limits) only `upload/files` runs, so no rule ever opens a file through a link. It reads untrusted files: run it in a process of its own with no secrets and no network.

### Incremental check

```ts
import { checkUploadedFiles, createCheckMemo } from '@usequeek/theme-check';

const memo = createCheckMemo();
await checkUploadedFiles('upload', [], memo);                          // a fresh memo is a cold check, and fills it
await checkUploadedFiles('upload', ['sections/hero--a.liquid'], memo); // after one save
```

`checkUploadedFiles(dir, changed, memo, options)` returns what `checkUploadedTheme` returns, in the same order, from less work. It reads every file once, in that run, and hashes those bytes (sha256): the sha and the findings for a file come from one snapshot. `file` rules run only on a file whose bytes the memo holds no findings for; every other file's findings come from the memo. Every `theme` rule runs again over the whole tree, reading parse trees from `memo.parsed`, so a run parses only the files that changed.

`changed` (the paths added, edited or deleted since the last run) is a hint the result never depends on: a wrong or empty list gives the same findings as a cold check. The result adds `fileRuns` (`{ made, reused }`).

The memo is plain data (`inputs`, `files`) except `parsed`, which holds parse trees in memory: store the rest, leave `parsed` out. It empties itself when its `inputs` differ: this package's version and rule set, the theme's slug, or how a file is named in a finding. Its findings are returned as they are, so **a memo is trusted data**: a service builds the tree and the memo itself, from the files it received, and never accepts a memo, a findings list or a sha map from a client. One memo serves one run at a time; checks that overlap each get their own memo, or are queued.

A test holds the two checks equal on every Queek theme and a set of single-file edits, with a wrong `changed` list, and across a stored memo (`test/incremental-parity.test.ts`).

No rule reads the bytes of an image or a font, only its name and size (`BINARY_ASSET` lists the extensions): a tree that keeps those files as zeros of the same size checks the same. `liquid/css-scoped` reads a stylesheet only when its name ends in `.css`, and reports a `<link rel="stylesheet">` to any other file as one it cannot read.

### `upload/files`

An uploaded theme holds only theme files, in flat folders:

| Where | What |
|---|---|
| top level | `theme.config.json` (required); `demo.json`, `theme.jpg`, `screenshots.json` are optional dev-only files, still accepted from older CLIs |
| `layout/`, `templates/`, `sections/`, `snippets/` | `.liquid` |
| `config/` | `settings_schema.json` |
| `locales/` | `.json` |
| `assets/` | `.css`, `.js`, `.mjs`, images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.svg`, `.ico`), `.woff2`, `.woff` |
| `fonts/` | `.woff2`, `fonts.css` (`@font-face` rules, and rules under `.theme-<slug>` that only set custom properties; checked like every stylesheet) |
| `demos/` | `<id>.json`, `<id>.jpg` |

No TypeScript, packages (`package.json`, `node_modules/`) or server code, no hidden files, no links, and names of letters, digits, `.`, `_` and `-`. At most 1,000 files and folders, 5 MB per file and 50 MB in total.

`theme.config.json` needs a `name`, a `slug` (lowercase letters, digits and `-`, the same as `theme_info.theme_slug`) and a semver `version` equal to `theme_info.theme_version`: the upload is published as that version.

## Project config

`loadProjectConfig(root)` reads `.queek-theme.yml` at the project root (`null` when there
is no file; `ConfigError` when invalid), and `applyProjectConfig(findings, config)` applies
it. The config changes warnings only. Errors are the contract Queek checks when you submit,
so nothing turns them off. If an error is wrong for your theme, open an issue:
https://github.com/usequeek/theme-tools/issues

`rules.<id>` is `off` (drop that rule's warnings), `warning` (the default) or `error` (turn
them into rejects); `ignore` globs, relative to the project root, drop warnings in those
files. Reject findings are never changed. `checkTheme()` never reads the config.

## Machine-readable report

`jsonReport(result)` builds the object `formatJson(result)` prints (same bytes):
`{ theme, summary, vocabulary, findings, atSubmission }`.

## License

MIT
