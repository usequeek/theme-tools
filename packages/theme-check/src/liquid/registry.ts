/**
 * What Queek's Liquid renderer accepts, as data the `liquid/*` rules check a theme against. The renderer is Liquid
 * 5.14 in strict mode with `include` removed, plus `schema` and `island` tags and a closed set of Queek filters, so a
 * tag or filter outside these lists fails the page at render time. Keep this file the one place the lists live.
 */

/**
 * A lookup table with no prototype. Theme-controlled names (`constructor`, `__proto__`, `toString`) are looked up in
 * these, and must find nothing rather than something inherited from `Object.prototype`.
 */
export function table<T>(entries: Record<string, T>): Readonly<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, T>, entries));
}

/** Tags the renderer parses (block tags by their opening name; `end…` closers and `else`/`elsif`/`when` branches belong to them). */
export const TAGS: ReadonlySet<string> = new Set([
  'assign', 'capture', 'case', 'comment', 'cycle', 'decrement', 'doc', 'echo', 'for', 'if', 'ifchanged', 'increment',
  'liquid', 'raw', 'render', 'tablerow', 'unless', 'break', 'continue', '#',
  'schema', 'island', 'style',
]);

/** Why a tag a theme author may know from elsewhere is not available here. */
export const UNSUPPORTED_TAG_REASONS = table<string>({
  include: 'Use `{% render \'snippet\' %}`: `include` shares the caller\'s variables and is switched off, so every snippet takes its inputs as arguments.',
  section: 'A theme does not place sections: Queek composes pages from the merchant\'s content blocks, and a theme only ships one file per section variant under `sections/`.',
  sections: 'A theme does not place section groups: the header and footer sections are rendered by Queek, not included from the layout.',
  content_for: 'Use `{{ content_for_layout }}` in the layout; there are no theme blocks to render.',
  form: 'There is no `form` tag. Cart changes go through `Queek.cart` or `data-queek-action`, and a plain `<form method="get">` works for search.',
  paginate: 'There is no `paginate` tag: the page object carries `pagination` with `next_url` and `previous_url` already worked out.',
  layout: 'A theme has one layout, `layout/theme.liquid`; there is no tag to pick another.',
  stylesheet: 'Write the CSS in a file under `assets/` (scoped to `.theme-<slug>`); there is no `stylesheet` tag.',
  javascript: 'Put the script in `assets/theme.js`; Queek loads it in the browser. There is no `javascript` tag and no inline script.',
});

/** Liquid 5.14's standard filters. */
const STANDARD_FILTERS = [
  'abs', 'append', 'at_least', 'at_most', 'base64_decode', 'base64_encode', 'base64_url_safe_decode', 'base64_url_safe_encode',
  'capitalize', 'ceil', 'compact', 'concat', 'date', 'default', 'divided_by', 'downcase', 'escape', 'escape_once', 'find',
  'find_index', 'first', 'floor', 'has', 'join', 'last', 'lstrip', 'map', 'minus', 'modulo', 'newline_to_br', 'plus', 'prepend',
  'reject', 'remove', 'remove_first', 'remove_last', 'replace', 'replace_first', 'replace_last', 'reverse', 'round', 'rstrip',
  'size', 'slice', 'sort', 'sort_natural', 'split', 'squish', 'strip', 'strip_html', 'strip_newlines', 'sum', 'times', 'truncate',
  'truncatewords', 'uniq', 'upcase', 'url_decode', 'url_encode', 'where',
];

/** Filters Queek adds (or overrides) in the renderer. */
const QUEEK_FILTERS = [
  'asset_url', 'benefit_icon', 'handle', 'handleize', 'h', 'image_tag', 'image_url', 'inline_markdown', 'json', 'link_to', 'markdown',
  'money', 'money_with_currency', 'money_without_currency', 'placeholder_svg_tag', 'strip_markdown', 't', 'video_embed_url',
];

export const FILTERS: ReadonlySet<string> = new Set([...STANDARD_FILTERS, ...QUEEK_FILTERS]);

/** Filters from other Liquid platforms that themes carry over, and what to use here. */
export const UNSUPPORTED_FILTER_REASONS = table<string>({
  img_url: 'Use `image_url` for the address or `image_tag` for the whole `<img>`.',
  img_tag: 'Use `image_tag`.',
  asset_img_url: 'Use `asset_url` for a file in `assets/`.',
  product_img_url: 'Use `image_url` or `image_tag` on the product image.',
  stylesheet_tag: 'Load CSS from a file under `assets/`; there is no tag to write.',
  script_tag: 'Load a script from `assets/theme.js`; Queek loads it in the browser.',
  file_url: 'Use `asset_url` for a file in `assets/`.',
  pluralize: 'Use the plural forms of a locale key: `{{ \'cart.items\' | t: count: n }}`.',
  within: 'There is no `within` filter.',
});

/** Prefixes of whole families the renderer does not have. */
export const UNSUPPORTED_FILTER_PREFIXES = ['color_', 'font_', 'payment_', 'customer_'];

/** The words Liquid reads as literals: assigning one makes a variable no later read can reach. */
export const RESERVED_WORDS: ReadonlySet<string> = new Set(['empty', 'blank', 'true', 'false', 'nil', 'null']);

/** The section scopes a theme owns, as `<scope>--<variant>.liquid`. */
export const SECTION_SCOPES: ReadonlySet<string> = new Set(['header', 'footer', 'subscribe', 'gallery', 'products', 'categories', 'content', 'contact', 'blog']);

/** Sections with no variant: overlays and cart sections the runtime places itself. */
export const STANDALONE_SECTIONS: ReadonlySet<string> = new Set(['cart-drawer', 'cart-items', 'predictive-search', 'quick-view']);
export const REQUIRED_STANDALONE_SECTIONS = ['cart-drawer', 'cart-items', 'predictive-search'];

/** Block types Queek renders itself on every theme: a section file for one would never be used. */
export const FRAMEWORK_SECTION_TYPES: ReadonlySet<string> = new Set([
  'divider', 'embed', 'video', 'table', 'button', 'image', 'reviews', 'faq', 'callout', 'quote', 'product_qa', 'metaobjects',
]);

/** Variants Queek renders itself inside a scope the theme otherwise owns (declared in `core_variants`, never as a file). */
export const CORE_VARIANTS = table<readonly string[]>({
  content: ['default'],
  subscribe: ['inline', 'floating', 'modal'],
});

/** Page templates a theme may ship, as `templates/<name>.liquid`. */
export const TEMPLATES: ReadonlySet<string> = new Set([
  'index', 'page', 'product', 'collection', 'blog', 'article', 'gallery', 'cart', 'search', 'list-collections', 'shop', 'policies',
  'metaobject', '404', 'password',
]);

/** Templates that take a `<suffix>` alternate chosen per resource. */
export const ALTERNATE_TEMPLATE_TYPES: ReadonlySet<string> = new Set(['product', 'page', 'collection', 'article']);
export const ALTERNATE_SUFFIX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ALTERNATE_SUFFIX_MAX = 40;

/** Page template values that already mean a store policy, so no theme page template may claim them. */
export const POLICY_PAGE_KINDS: ReadonlySet<string> = new Set(['returns', 'shipping', 'privacy', 'terms']);
/** Page kinds Queek's builders store; a template with one of these names styles every page of the kind. */
export const BUILDER_PAGE_KINDS: ReadonlySet<string> = new Set(['about', 'contact', 'faq', 'landing']);

/** What an island accepts: the arguments the server reads (others are dropped), and the ones it cannot run without. */
export interface IslandSpec {
  args: readonly string[];
  required?: readonly string[];
  /** Named in the docs but not rendered by the runtime yet: a theme may place it, and gets a warning. */
  planned?: boolean;
}

/** The arguments each island's server-side resolver reads (`createIslandResolver`); keep in step with it. */
export const ISLANDS = table<IslandSpec>({
  'powered-by': { args: [] },
  'variant-picker': { args: ['product'], required: ['product'] },
  'add-to-cart': { args: ['product', 'quantity'], required: ['product'] },
  'product-metafields': { args: ['product', 'exclude'], required: ['product'] },
  'size-guide': { args: ['product'], required: ['product'] },
  'negotiable-tag': { args: ['product'], required: ['product'] },
  'make-offer': { args: ['product'], required: ['product'] },
  'enquire': { args: ['product'], required: ['product'] },
  'product-data': { args: ['product'], required: ['product'] },
  'app-blocks': { args: ['target', 'product'], required: ['target'] },
  'language-switcher': { args: ['variant', 'side', 'class_name'] },
  'market-switcher': { args: ['variant', 'side', 'class_name'] },
  'follow-card': { args: ['display'] },
  'subscribe-form': { args: ['heading', 'tagline', 'cta', 'layout'] },
  'page-blocks': { args: [] },
  'post-meta': { args: ['class_name'] },
  'post-categories': { args: ['class_name', 'item_class'] },
  'blog-share': { args: ['class_name'] },
  'blog-related': { args: ['heading', 'class_name'] },
  'blog-category-filter': { args: ['variant', 'class_name'] },
  'blog-pagination': { args: ['class_name'] },
  quantity: { args: ['product'], required: ['product'], planned: true },
  'product-addons': { args: ['product'], required: ['product'], planned: true },
  'line-text': { args: ['product'], required: ['product'], planned: true },
  'variant-metafields': { args: ['product'], required: ['product'], planned: true },
  'collection-metafields': { args: [], planned: true },
  'post-metafields': { args: [], planned: true },
  'password-form': { args: [], planned: true },
});
export const ISLAND_NAME = /^[a-z][a-z0-9-]{0,63}$/;
export const ISLAND_ARG = /^[a-z_][a-z0-9_]{0,63}$/;

/** Elements the HTML parser re-parents or closes around block content: an island inside one lands somewhere else. */
export const REPARENTING_ELEMENTS: ReadonlySet<string> = new Set([
  'p', 'a', 'button', 'label', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup',
  'select', 'option', 'optgroup',
]);

/** Section schema field types: the kit's, plus the two the merchant editor and the API also read. */
export const FIELD_TYPES: ReadonlySet<string> = new Set([
  'string', 'text', 'markdown', 'image', 'video', 'url', 'int', 'number', 'boolean', 'color', 'string[]', 'image[]', 'object', 'object[]', 'enum',
]);
/** Accepted with a warning: the editor reads them, the kit's type list does not name them. */
export const FIELD_TYPE_ALIASES = table<string>({ bool: 'boolean', menu: 'object' });
export const EDITABLE_PATHS: ReadonlySet<string> = new Set([
  'color.primary', 'color.accent', 'type', 'space.density', 'shape.radius', 'shape.border_weight', 'elevation', 'motion',
  'image.radius', 'image.fit', 'image.filter',
]);
export const BEST_FOR: ReadonlySet<string> = new Set([
  'food', 'supermarket', 'product', 'pharmacy', 'laundry', 'delivery', 'service', 'gas-refill', 'local-market',
]);
export const SHAPE_SCOPES: ReadonlySet<string> = new Set(['products', 'categories', 'gallery']);
export const FIELD_ID = /^[a-z][a-z0-9_]*$/;

/** Sizes. Liquid files are capped per file; the asset warnings use compressed bytes. */
export const MAX_LIQUID_FILE_BYTES = 256 * 1024;
export const MAX_NESTING_DEPTH = 10;
export const MAX_COMPLEXITY = 120;
export const WARN_JS_GZIP_BYTES = 10_000;
export const WARN_CSS_GZIP_BYTES = 100_000;

/** Interim: until the secure origin ships, a theme not marked first-party by Queek's own pipeline ships no browser script. */
export const OUTSIDE_THEME_SCRIPTS_ALLOWED = false;

/**
 * An uploaded theme (G8) is files only: Liquid, JSON, CSS, browser JS, fonts and images, in the folders of the contract
 * (§1a.1), each folder flat. It declares itself in `theme.config.json`, the JSON twin of `theme.config.ts`, and ships
 * no TypeScript, package or server code: nothing of an upload is ever executed.
 */
export const UPLOAD_CONFIG_FILE = 'theme.config.json';
// demo.json, theme.jpg and screenshots.json (and demos/) are still accepted from older CLIs; a new CLI no longer packages them.
export const UPLOAD_ROOT_FILES: ReadonlySet<string> = new Set([UPLOAD_CONFIG_FILE, 'demo.json', 'theme.jpg', 'screenshots.json']);
export const UPLOAD_FOLDERS = table<RegExp>({
  layout: /\.liquid$/,
  templates: /\.liquid$/,
  sections: /\.liquid$/,
  snippets: /\.liquid$/,
  config: /^settings_schema\.json$/,
  locales: /\.json$/,
  assets: /\.(?:css|js|mjs|png|jpe?g|gif|webp|avif|svg|ico|woff2?)$/,
  fonts: /(?:\.woff2|^fonts\.css)$/,
  demos: /\.(?:json|jpg)$/,
});
/** A plain file or folder name: no leading dot (hidden), no space, slash or control character. Every upload entry, and every `asset_url` name of any theme. */
export const UPLOAD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** Every file of an upload together, uncompressed. */
export const UPLOAD_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
/** One file. Allure's largest Liquid-theme file is 297 KB (`demos/shoes.json`); a theme image belongs on the media CDN, not in the theme. */
export const UPLOAD_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Files and folders together. Allure's Liquid theme is 120 files in 9 folders. */
export const UPLOAD_MAX_FILES = 1000;

/** Every file a browser could run as a script, in any case. */
export const SCRIPT_EXTENSION = /\.(?:[cm]?jsx?|[cm]?tsx?|wasm)$/i;

/** The class prefixes of the markup the framework owns on the checkout, sign-in and account flows. */
export const CORE_FLOW_CLASSES = ['core-checkout', 'core-auth', 'core-account', 'core-login', 'core-signup'] as const;

/** Browser storage keys and API paths a theme script must never touch. */
export const TOKEN_KEY = /queek_client_|(?<![a-z0-9])(?:access|refresh|auth|bearer|session|id)[_-]?token|(?<![a-z0-9])jwt(?![a-z0-9])|credential/i;
export const SENSITIVE_API = /(?:^|\/)client\/(?:auth\b|store\/(?:order\/checkout|orders?\b|addresses\b|payment\b|wishlist-items\b|offers\b))|\/api\/storefront\/password/i;
export const FLOW_PATH = /^\/?(?:[a-z0-9-]+\/)?(?:checkout|account|auth)(?:[/?#]|$)/i;
export const SERVER_ONLY_MODULES: ReadonlySet<string> = new Set([
  'fs', 'fs/promises', 'child_process', 'net', 'tls', 'dns', 'http', 'https', 'http2', 'os', 'cluster', 'worker_threads',
  'next/server', 'next/headers', 'server-only',
]);
