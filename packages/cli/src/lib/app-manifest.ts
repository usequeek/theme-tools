import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';

/**
 * `queek.app.toml` — the local source of truth for an app's manifest, mapped
 * EXACTLY to the 31 top-level manifest keys the Queek API accepts (`payment_provider` and `store` are for
 * private payment-gateway apps: the CLI checks only their TOML structure — the server owns their rules).
 * The server never fetches a live manifest URL; `deploy` pushes this file.
 *
 * Secrets NEVER live here: the registration secret (`whsec_…`) goes to
 * `.queek/.env.local` (gitignored), `type=secret` settings declare a slot
 * only. Anything secret-shaped in the toml is refused before it can ship.
 */

export const APP_TOML = 'queek.app.toml';
export const APP_TOML_VARIANT = (name: string): string => `queek.app.${name}.toml`;

/** The 31 manifest keys the CLI sends — nothing else is sent (the API's AppManifestValidator::topLevelKeys; manifest-parity.json pins both). */
export const MANIFEST_KEYS = [
  'slug', 'name', 'description', 'icon', 'developer', 'version', 'distribution',
  'category', 'tagline', 'description_long', 'highlights', 'logo_url', 'pricing',
  'developer_url', 'privacy_url', 'support_url', 'demo_url', 'video_url', 'scopes', 'optional_scopes', 'webhook_topics',
  'settings', 'install_url', 'uninstall_url', 'settings_url', 'webhook_url',
  'extensions', 'dashboard', 'ai', 'payment_provider', 'store',
] as const;

/** The closed lists of a `link-button` embed (the server's config apps.embeds.link_button_icons, and the fields it accepts). */
const LINK_BUTTON_ICONS = ['whatsapp', 'telegram', 'messenger', 'chat'];
const LINK_BUTTON_EMBED_KEYS = ['key', 'title', 'target', 'capabilities', 'label', 'icon', 'link', 'position'];

/**
 * The `extensions` sub-keys the API accepts: nothing else is sent under
 * `extensions`.
 */
export const EXTENSION_KEYS = ['proxy', 'blocks', 'merchant_page_url', 'nav', 'embeds'] as const;

export type ManifestKey = (typeof MANIFEST_KEYS)[number];
export type AppManifest = Partial<Record<ManifestKey, unknown>> & { slug: string; name: string; scopes: string[]; optional_scopes?: string[]; install_url: string; uninstall_url: string };

export class TomlError extends Error {
  readonly exitCode = 2;
}

/** `Unknown field 'x' in manifest.` — byte-identical to the API's own message. */
export const unknownField = (key: string, where = 'manifest'): string => `Unknown field '${key}' in ${where}.`;

const TOP_LEVEL_TOML_KEYS = new Set([
  'slug', 'handle', 'name', 'version', 'distribution', 'icon', 'developer', 'category',
  'listing', 'access', 'webhooks', 'app', 'settings', 'extensions', 'dashboard', 'ai', 'dev',
  'store', 'payment_provider',
]);

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ICON_RE = /^[a-z0-9_-]+$/;
const SETTING_KEY_RE = /^[a-z0-9_]{1,64}$/;
/** Hosts of first-party app pages. */
const TEMPORARY_PAGE_SUFFIXES = ['.apps.queek.app'];

/** Scopes the CLI refuses without asking the server (never `merchant-apps-*`). */
const NON_DELEGABLE_PREFIXES = ['merchant-apps-', 'merchant-api_keys-', 'merchant-roles-', 'merchant-users-', 'merchant-employees-', 'merchant-pos-'];

const DASHBOARD_BLOCK_TARGETS = ['order-details', 'product-details'];
const DASHBOARD_ACTION_TARGETS = ['order-details'];
const DASHBOARD_PRINT_TARGETS = ['order-print'];
const DASHBOARD_PRIMITIVES = ['date', 'time', 'select', 'text', 'slot-list'];
const DASHBOARD_WHEN_FIELDS = ['order.has_appointment', 'order.is_paid', 'product.has_files'];
/** Closed visibility conditions for an extension block. */
const BLOCK_AVAILABLE_IF = ['declared_products'];
const EXTENSION_BLOCK_TARGETS = ['product'];
/**
 * Shopper account extensions (mirror of the API): one `app_page` (a full page
 * in the account chrome) and one block on the account order page. `account-profile`
 * is not a v1 target.
 */
const ACCOUNT_PAGE_TARGET = 'account-page';
const ACCOUNT_BLOCK_TARGETS = ['account-order'];
const ACCOUNT_PAGE_TYPE = 'app_page';
const STOREFRONT_BLOCK_TARGETS = [...EXTENSION_BLOCK_TARGETS, ACCOUNT_PAGE_TARGET, ...ACCOUNT_BLOCK_TARGETS];
/** One account page and one account order block per manifest. */
const ACCOUNT_PAGES_MAX = 1;
const ACCOUNT_BLOCKS_MAX = 1;
/** Longest shopper-facing label: an account page or block title, an add-to-cart button label and its block title. */
const SHOPPER_TEXT_MAX = 40;
/**
 * Parity constant, mirrors the API's shopper text rule (PCRE, flags `uD`; the account title
 * and the add-to-cart label and block title share it):
 * 1-40 code points; no control (Cc), line or paragraph separator (Zl, Zp) or
 * format (Cf) character, U+180E or the tag block, EXCEPT ZWNJ and ZWJ (Persian
 * and other scripts need them); a title of only whitespace or ZWNJ/ZWJ is
 * refused. The `u` flag counts code points and makes `\p{..}` Unicode-aware;
 * JavaScript `$` (no `m` flag) matches only at the very end, which is what
 * PCRE's `D` flag gives, so a trailing newline is refused.
 */
const SHOPPER_TEXT_RE = new RegExp(
  `^(?![\\p{Z}\\u200C\\u200D]+$)(?:[^\\p{Cc}\\p{Zl}\\p{Zp}\\p{Cf}\\u180E\\u{E0000}-\\u{E007F}]|[\\u200C\\u200D]){1,${SHOPPER_TEXT_MAX}}$`,
  'u',
);
const EXTENSION_PRIMITIVES = ['date', 'time', 'select'];
/** The block's write action: needs extensions.proxy.allow_post, one per block. */
const EXTENSION_SUBMIT_PRIMITIVE = 'submit';
/**
 * The shopper text input on a product page. Extension blocks only (never the
 * dashboard), and deliberately outside `EXTENSION_PRIMITIVES`.
 */
const EXTENSION_LINE_INPUT_PRIMITIVE = 'line_text';
/**
 * The add-to-cart button on a product page: one field in a block of its own, the
 * block's signed proxy read names the products. Extension blocks only, outside
 * `EXTENSION_PRIMITIVES`. The API accepts it whatever its platform switch says (the
 * switch gates installs, not the manifest), so the type is accepted here always.
 */
const EXTENSION_ADD_TO_CART_PRIMITIVE = 'add_to_cart';
/** Blocks with an `add_to_cart` field one manifest may declare. */
const ADD_TO_CART_BLOCKS_PER_MANIFEST = 2;
/** Largest `max_length` a `line_text` field may declare. */
const LINE_TEXT_MAX_LENGTH = 500;
/** `line_text` fields one manifest may declare, across all of its blocks. */
const LINE_TEXT_FIELDS_PER_MANIFEST = 3;
/** Longest derived order-line property key (`app.<namespace>.<field key>`). */
const LINE_TEXT_DERIVED_KEY_MAX = 64;
/**
 * Parity constant, mirrors the API: the shape every derived property key must
 * match (the first segment is always `app`).
 */
const LINE_PROPERTY_KEY_RE = /^(queek|[a-z][a-z0-9_]{1,31})(\.[a-z0-9_]+)+$/;
/**
 * Parity constant: a label that is blank after PHP `trim()` (space, tab, newline,
 * carriage return, NUL, vertical tab) counts as empty, exactly as the API does.
 * Deliberately not JavaScript `trim()`, which also strips no-break and
 * zero-width spaces that the API accepts.
 */
const PHP_TRIM_CHARACTERS = ' \t\n\r\0\x0B';
const isPhpBlank = (value: string): boolean => [...value].every((character) => PHP_TRIM_CHARACTERS.includes(character));
/**
 * Parity constant: the derived property key must not end in a bearer suffix
 * (`.claim`, `.reschedule_url`, `.cancel_url`, `.download_url`). A field key can hold no dot, so
 * that happens only when the field key is exactly one of these four strings.
 */
const LINE_TEXT_BEARER_KEYS = ['claim', 'reschedule_url', 'cancel_url', 'download_url'];
const EXTENSION_BLOCK_TYPES = ['app_block', 'app_embed', ACCOUNT_PAGE_TYPE];

/** Key/value shapes that smell like a secret and are refused in the toml. */
function secretProblem(path: string, key: string, value: unknown): string | null {
  const lower = key.toLowerCase();
  if (lower.includes('secret') || lower.includes('private_key') || lower === 'kid' || lower === 'database_url' || lower === 'app_encryption_key') {
    return `${path}: '${key}' looks like a secret — secrets never live in ${APP_TOML}; deploy writes them to .queek/.env.local instead.`;
  }
  if (typeof value === 'string' && (value.startsWith('whsec_') || /sk-(live|test)-/.test(value))) {
    return `${path}: '${key}' holds a secret value — secrets never live in ${APP_TOML}.`;
  }
  return null;
}

function scanSecrets(node: unknown, path: string, problems: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => scanSecrets(item, `${path}[${index}]`, problems));
    return;
  }
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const hit = secretProblem(path || 'manifest', key, value);
      if (hit) problems.push(hit);
      scanSecrets(value, path ? `${path}.${key}` : key, problems);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parity constants, mirror the API. A URL is unsafe when it carries a control
 * character, any whitespace or separator, or an invisible format character
 * anywhere (tested on the RAW string), or a backslash in its authority (the text
 * after `scheme:` and any slashes, up to the first `/`, `?` or `#`). WHATWG
 * `new URL` strips tabs and newlines and reads `\` as `/`, so a host that looks
 * unrelated to a Queek domain here could resolve to one in a browser. A backslash
 * in the path, query or fragment cannot move the origin and stays accepted.
 */
const UNSAFE_URL_CHARACTER_RE = /[\p{Cc}\p{Z}\p{Cf}]/u;
const URL_AUTHORITY_RE = /^[a-z][a-z0-9+.-]*:\/*([^/?#]*)/i;
const hasUnsafeUrlCharacter = (url: string): boolean => UNSAFE_URL_CHARACTER_RE.test(url) || (URL_AUTHORITY_RE.exec(url)?.[1] ?? '').includes('\\');
const unsafeUrlProblem = (field: string): string => `The ${field} must not contain control characters, whitespace, invisible characters or a backslash in the host.`;

/**
 * Characters the API's request middleware strips from both ends of every
 * string (Laravel `Str::trim`): Unicode whitespace plus the invisible set
 * (zero-width and bidi marks, BOM, soft hyphen...), U+0085 and NUL. Verified
 * against the real middleware over every code point.
 */
const SERVER_TRIM_CHARACTERS =
  '\\s\\u0009\\u0020\\u0085\\u00A0\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180E\\u2000-\\u200F\\u202F\\u205F-\\u2065\\u206A-\\u206F\\u3000\\u2800\\u3164\\uFEFF\\uFFA0\\u{1D159}\\u{1D173}-\\u{1D17A}\\u{E0020}\\0';
// The class lists combining and joining characters on purpose: that is the exact set the API strips.
// eslint-disable-next-line no-misleading-character-class
const SERVER_TRIM_RE = new RegExp(`^[${SERVER_TRIM_CHARACTERS}]+|[${SERVER_TRIM_CHARACTERS}]+$`, 'gu');

/**
 * What the API sees of a string: trimmed, and an empty result is null (absent).
 * The API runs this on the whole request BEFORE it validates, so a url field
 * written as "", " " or " https://x.example.com/ " reads as absent or trimmed
 * there. Non-strings pass through untouched. Interior whitespace is kept (and
 * refused by the url check).
 */
export function serverString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.replace(SERVER_TRIM_RE, '');
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Fields the API declares `sometimes` and not `nullable`: written empty they read
 * as null there, and the field's own type rule refuses null ("must be a string",
 * "must be an array", "must be true or false"). Patterns use `*` for a list index.
 * Every other empty value is dropped: nullable fields read as unset, required ones
 * as missing.
 */
const NOT_NULLABLE_WHEN_PRESENT = new Map<string, 'string' | 'array' | 'boolean'>([
  ['distribution', 'string'],
  ['extensions.blocks.*.type', 'string'],
  ['extensions.blocks.*.url', 'string'],
  ['extensions.blocks.*.available_if', 'string'],
  ['extensions.blocks.*.image.url', 'string'],
  ['extensions.blocks.*.image.media_id', 'string'],
  ['extensions.blocks.*.schema.*.max_length', 'string'],
  ['dashboard.blocks.*.image.url', 'string'],
  ['dashboard.blocks.*.image.media_id', 'string'],
  ['access.optional_scopes', 'array'],
  ['webhooks.topics', 'array'],
  ['settings', 'array'],
  ['extensions', 'array'],
  ['extensions.proxy', 'array'],
  ['extensions.nav', 'array'],
  ['extensions.embeds', 'array'],
  ['extensions.embeds.*.settings', 'array'],
  ['extensions.blocks', 'array'],
  ['extensions.blocks.*.schema', 'array'],
  ['extensions.blocks.*.image', 'array'],
  ['dashboard', 'array'],
  ['dashboard.blocks', 'array'],
  ['dashboard.blocks.*.schema', 'array'],
  ['dashboard.blocks.*.when', 'array'],
  ['dashboard.blocks.*.image', 'array'],
  ['dashboard.actions', 'array'],
  ['dashboard.actions.*.schema', 'array'],
  ['dashboard.actions.*.when', 'array'],
  ['dashboard.print', 'array'],
  ['dashboard.print.*.fields', 'array'],
  ['settings.*.required', 'boolean'],
  ['extensions.proxy.share_customer_id', 'boolean'],
  ['extensions.proxy.allow_post', 'boolean'],
  ['extensions.blocks.*.schema.*.required', 'boolean'],
  ['dashboard.blocks.*.schema.*.required', 'boolean'],
  ['dashboard.actions.*.schema.*.required', 'boolean'],
]);
/** Lists the API's `array` rule also accepts as a keyed table (read as its values). */
const LIST_PATTERNS = new Set([
  'access.scopes', 'access.optional_scopes', 'webhooks.topics', 'listing.highlights', 'settings', 'settings.*.options',
  'extensions.nav', 'extensions.embeds', 'extensions.embeds.*.capabilities', 'extensions.embeds.*.settings',
  'extensions.blocks', 'extensions.blocks.*.targets', 'extensions.blocks.*.schema', 'extensions.blocks.*.schema.*.options',
  'dashboard.blocks', 'dashboard.blocks.*.schema', 'dashboard.blocks.*.schema.*.options', 'dashboard.blocks.*.when',
  'dashboard.actions', 'dashboard.actions.*.schema', 'dashboard.actions.*.schema.*.options', 'dashboard.actions.*.when',
  'dashboard.print', 'dashboard.print.*.fields',
]);
/** Tables the API also accepts written as an empty list. */
const TABLE_PATTERNS = new Set(['extensions', 'extensions.proxy', 'extensions.blocks.*.image', 'dashboard', 'dashboard.blocks.*.image']);
const NOT_NULLABLE_MESSAGE = { string: 'must be a string', array: 'must be an array', boolean: 'must be true or false' } as const;

/** Length as the API counts it: code points, not UTF-16 units (an emoji is one). */
const charCount = (value: string): number => [...value].length;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

/**
 * The ONE place the toml is read the way the API reads a request: every string
 * is trimmed (the same character set as the API) and an empty one reads as not
 * set, before any rule runs, so every length cap, pattern and url check sees
 * what the server sees. An empty optional value is dropped; an empty required
 * one is therefore reported as missing; an empty `sometimes` + `string` field or
 * list entry is refused like the API does. Interior whitespace is untouched.
 * Returns a copy; `dev` (CLI-only, never sent) is left as written.
 */
function normalizeStrings(node: unknown, display: string): unknown {
  const pattern = display.replace(/\[\d+\]/g, '.*');
  if (Array.isArray(node)) {
    // The API reads an empty list and an empty table alike (`[]`), so an empty list stands for an empty table.
    if (node.length === 0 && TABLE_PATTERNS.has(pattern)) return {};
    return node.map((item, index) => {
      const at = `${display}[${index}]`;
      const value = normalizeStrings(item, at);
      if (value === undefined) throw new TomlError(`The ${at} field is required.`);
      return value;
    });
  }
  // The API's `array` rule accepts a keyed table too and reads its values as the list.
  if (isPlainObject(node) && LIST_PATTERNS.has(pattern)) return normalizeStrings(Object.values(node), display);
  if (isPlainObject(node)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node)) {
      if (display === '' && key === 'dev') {
        out[key] = child;
        continue;
      }
      const at = display === '' ? key : `${display}.${key}`;
      const childPattern = at.replace(/\[\d+\]/g, '.*');
      const value = normalizeStrings(child, at);
      if (value === undefined && typeof child === 'string') {
        // The key stays (as undefined): the API sees it present with a null value, so an unknown
        // field is still refused and a nullable one reads as unset. A field that cannot be null is refused.
        const url = childPattern === 'extensions.blocks.*.url';
        const kind = NOT_NULLABLE_WHEN_PRESENT.get(childPattern);
        if (kind !== undefined && (!url || node.type === ACCOUNT_PAGE_TYPE)) {
          throw new TomlError(`The ${at} field ${NOT_NULLABLE_MESSAGE[kind]}.`);
        }
        // A blank schema label keeps its own message (and is refused either way).
        out[key] = KEEP_EMPTY_FOR_MESSAGE.test(childPattern) ? '' : undefined;
      } else {
        out[key] = value;
      }
    }
    return out;
  }
  // A TOML datetime written where text is expected travels as its ISO string (JSON.stringify), so that is what the API sees.
  return serverString(node instanceof Date ? node.toISOString() : node);
}

/** `schema[].label`: blank is refused with its own message ("must not be empty"). */
const KEEP_EMPTY_FOR_MESSAGE = /^(extensions\.blocks|dashboard\.blocks|dashboard\.actions)\.\*\.schema\.\*\.label$/;

function httpsProblem(field: string, value: unknown): string | null {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value)) {
    return `The ${field} must be an https URL.`;
  }
  if (hasUnsafeUrlCharacter(value)) return unsafeUrlProblem(field);
  return null;
}

/**
 * One grantable scope entry: a `merchant-*` permission a key may actually
 * hold (the `merchant-apps-*` family and friends can never be granted).
 * Shared by `scopes` and `optional_scopes` — the API applies the same rule
 * to both tiers.
 */
function checkScope(scope: unknown, fail: (message: string) => never): void {
  if (typeof scope !== 'string' || scope === '') throw fail('Each scope must be a permission name (a merchant-… scope).');
  if (NON_DELEGABLE_PREFIXES.some((prefix) => scope.startsWith(prefix))) {
    throw fail(`The '${scope}' scope can never be granted to an app: an installation key must never install apps, manage keys or read the team directory.`);
  }
}

/**
 * The order-line property namespace for an app handle, mirroring the API's
 * slug rule: lowercase alphanumeric runs joined by one dash, trimmed, then
 * dashes become underscores (`a--b` -> `a_b`).
 */
export function lineTextNamespace(slug: string): string {
  return slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-/g, '_');
}

/**
 * `lineInput` is true only for extension blocks: it is the one place the
 * `line_text` primitive (listed in `primitives`) and its `max_length` are
 * accepted. Dashboard blocks and actions leave it false and refuse `max_length`
 * as an unknown field.
 */
function checkSchemaFields(list: unknown, where: string, primitives: string[], problems: string[], lineInput = false): void {
  if (!Array.isArray(list)) {
    problems.push(`The ${where} schema must be a list.`);
    return;
  }
  if (list.length > 12) problems.push(`The ${where} schema must not have more than 12 fields.`);
  list.forEach((field, index) => {
    if (!isRecord(field)) {
      problems.push(`Unknown field '${index}' in ${where}.schema.`);
      return;
    }
    for (const key of Object.keys(field)) {
      if (!['key', 'label', 'type', 'required', 'options', ...(lineInput ? ['max_length'] : [])].includes(key)) problems.push(unknownField(key, `${where}.schema[${index}]`));
    }
    if (typeof field.key !== 'string' || !SETTING_KEY_RE.test(field.key)) problems.push(`The ${where}.schema[${index}].key must match [a-z0-9_]{1,64}.`);
    if (typeof field.label !== 'string' || charCount(field.label) > 120) problems.push(`The ${where}.schema[${index}].label is required (max 120).`);
    // The add-to-cart type is accepted but not named in the message, as the API words it while its platform switch is off.
    if (!primitives.includes(field.type as string) && !(lineInput && field.type === EXTENSION_ADD_TO_CART_PRIMITIVE)) {
      problems.push(`The schema primitive must be one of: ${primitives.join(', ')}.`);
    }
    if (typeof field.label === 'string' && isPhpBlank(field.label)) problems.push(`The ${where}.schema[${index}].label must not be empty.`);
    // `line_text` is strict (a real boolean); every other primitive follows Laravel's `boolean` rule.
    if (field.required !== undefined && (lineInput && field.type === EXTENSION_LINE_INPUT_PRIMITIVE ? typeof field.required !== 'boolean' : !isLaravelBoolean(field.required))) {
      problems.push(`The ${where}.schema[${index}].required must be true or false.`);
    }
    if (lineInput && field.max_length !== undefined) {
      if (field.type !== EXTENSION_LINE_INPUT_PRIMITIVE) {
        problems.push(`The ${where}.schema[${index}].max_length is only valid on a ${EXTENSION_LINE_INPUT_PRIMITIVE} field.`);
      } else if (typeof field.max_length !== 'number' || !Number.isInteger(field.max_length) || field.max_length < 1 || field.max_length > LINE_TEXT_MAX_LENGTH) {
        problems.push(`The ${where}.schema[${index}].max_length must be a whole number from 1 to ${LINE_TEXT_MAX_LENGTH}.`);
      }
    }
    if (field.type === 'select') {
      if (!Array.isArray(field.options) || field.options.length < 1) {
        problems.push('A select primitive needs at least one option.');
      } else {
        if (field.options.length > 50) problems.push(`The ${where}.schema[${index}].options must not have more than 50 options.`);
        field.options.forEach((option: unknown, optionIndex: number) => {
          if (typeof option !== 'string' || charCount(option) > 120) {
            problems.push(`The ${where}.schema[${index}].options[${optionIndex}] must be a string (max 120).`);
          }
        });
      }
    }
  });
}

/**
 * Resolve which toml file to read: `-c/--config <name>` picks
 * `queek.app.<name>.toml`, otherwise `queek.app.toml`,
 * looked up in `dir`.
 */
export function resolveTomlPath(dir: string, variant?: string): string {
  const file = variant ? APP_TOML_VARIANT(variant) : APP_TOML;
  const full = resolve(dir, file);
  if (!existsSync(full)) {
    throw new TomlError(variant ? `No ${file} in ${dir} (from --config ${variant}).` : `No ${APP_TOML} in ${dir} — run \`queek app init\` first or pass --path.`);
  }
  return full;
}

export interface LoadedToml {
  path: string;
  doc: Record<string, unknown>;
}

/** Parse (but do not validate) a toml file. */
export function loadTomlFile(path: string): LoadedToml {
  let doc: unknown;
  try {
    doc = parseToml(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new TomlError(`Cannot parse ${path}: ${(error as Error).message}`);
  }
  if (!isRecord(doc)) throw new TomlError(`Cannot parse ${path}: the top level must be a table.`);
  return { path, doc };
}

/**
 * Map the grouped toml onto the flat 31-key manifest the API takes.
 * Throws `TomlError` (exit 2) on anything the API would refuse —
 * the same names, the same limits, the same error text where it matters.
 */
export interface TomlManifest {
  manifest: AppManifest;
  /** Non-fatal notices (e.g. an ignored `version`) for the command to print once. */
  warnings: string[];
  /** The CLI-only `[dev]` table (how `queek app dev` starts the app) — never sent to the API, like `handle`. */
  dev?: DevTable;
}

/**
 * `[dev]` in queek.app.toml: the command that serves the app + the port it
 * listens on. CLI-only: `toManifest`
 * validates it but never maps it onto the manifest.
 */
export interface DevTable {
  command: string;
  port: number;
}

/** Default local app port when neither `[dev].port` nor `--port` names one. */
export const DEFAULT_DEV_PORT = 3000;

/**
 * Map the grouped toml onto the flat manifest the API takes. `version` is
 * deliberately NOT mapped: queek.app.toml carries no version — the API
 * assigns the next patch, or `--version` names one. A leftover `version`
 * warns once instead of failing old checkouts.
 */
export function toManifest(source: Record<string, unknown>): TomlManifest {
  const problems: string[] = [];
  const warnings: string[] = [];

  for (const key of Object.keys(source)) {
    if (!TOP_LEVEL_TOML_KEYS.has(key)) problems.push(unknownField(key));
  }
  const doc = normalizeStrings(source, '') as Record<string, unknown>;
  scanSecrets(doc, '', problems);
  if (problems.length > 0) throw new TomlError(problems.join('\n'));

  // `handle` is CLI-only sugar, translated to `slug` before POST (the
  // the API rejects unknown keys including `handle`).
  const handle = doc.handle as unknown;
  const slug = doc.slug as unknown;
  if (handle !== undefined && slug !== undefined) {
    throw new TomlError("Use either 'slug' or 'handle', not both — they mean the same thing.");
  }
  const resolvedSlug = (handle ?? slug) as unknown;
  if (typeof resolvedSlug !== 'string' || !SLUG_RE.test(resolvedSlug)) {
    throw new TomlError('The slug must be 2-64 lowercase letters, digits or dashes.');
  }

  const fail = (message: string): never => {
    throw new TomlError(message);
  };

  // `[dev]` is CLI-only: validated here,
  // never mapped onto the manifest below.
  let dev: DevTable | undefined;
  if (doc.dev !== undefined) {
    if (!isRecord(doc.dev)) throw fail('The dev section must be a table.');
    for (const key of Object.keys(doc.dev)) {
      if (!['command', 'port'].includes(key)) problems.push(unknownField(key, 'manifest.dev'));
    }
    if (problems.length > 0) throw new TomlError(problems.join('\n'));
    const table = doc.dev;
    if (typeof table.command !== 'string' || table.command.trim() === '') {
      throw fail('The dev.command field is required (how `queek app dev` starts the app, e.g. "node ./server.js").');
    }
    let port = DEFAULT_DEV_PORT;
    if (table.port !== undefined) {
      if (typeof table.port !== 'number' || !Number.isInteger(table.port) || table.port < 1 || table.port > 65535) {
        throw fail('The dev.port must be a port number (1-65535).');
      }
      port = table.port;
    }
    dev = { command: table.command, port };
  }

  const str = (value: unknown, field: string, max: number, required: boolean): string | undefined => {
    if (value === undefined) {
      if (required) throw fail(`The ${field} field is required.`);
      return undefined;
    }
    if (typeof value !== 'string' || charCount(value) > max) throw fail(`The ${field} field is required (max ${max}).`);
    return value as string;
  };

  const name = str(doc.name, 'name', 120, true) as string;
  if (doc.version !== undefined) {
    warnings.push('`version` in queek.app.toml is ignored — the API assigns the next patch; name one with `queek app deploy --version X.Y.Z` instead.');
  }
  const distribution = doc.distribution === undefined ? 'public' : (doc.distribution as string);
  if (!['public', 'development', 'private'].includes(distribution as string)) throw fail('The distribution must be one of: public, development, private.');
  // A private app (a store's own payment gateway): structure only here —
  // which store, the provider contract and what a private app may declare
  // are the API's rules, and its messages are the truth.
  if (doc.store !== undefined && (typeof doc.store !== 'number' || !Number.isInteger(doc.store) || doc.store < 1)) {
    throw fail('The store must be the store p_id (a positive integer).');
  }
  if (doc.payment_provider !== undefined && !isRecord(doc.payment_provider)) throw fail('The payment_provider section must be a table.');
  if (doc.icon !== undefined && (typeof doc.icon !== 'string' || doc.icon.length > 64 || !ICON_RE.test(doc.icon))) {
    throw fail('The icon must be an icon name (letters, digits, dash, underscore) — never a URL or image.');
  }

  checkOptionalText(doc.developer, 'developer', 120, fail);
  if (doc.category !== undefined) {
    if (typeof doc.category !== 'string') throw fail('The category field must be a string.');
  }

  const listing = (doc.listing ?? {}) as Record<string, unknown>;
  const access = (doc.access ?? {}) as Record<string, unknown>;
  const webhooks = (doc.webhooks ?? {}) as Record<string, unknown>;
  const app = (doc.app ?? {}) as Record<string, unknown>;
  for (const [group, allowed, where] of [
    [listing, ['description', 'tagline', 'description_long', 'highlights', 'logo_url', 'pricing', 'developer_url', 'privacy_url', 'support_url', 'demo_url', 'video_url'], 'manifest.listing'],
    [access, ['scopes', 'optional_scopes'], 'manifest.access'],
    [webhooks, ['topics', 'url'], 'manifest.webhooks'],
    [app, ['install_url', 'uninstall_url', 'settings_url'], 'manifest.app'],
  ] as const) {
    if (!isRecord(group)) throw fail(`The ${where} section must be a table.`);
    for (const key of Object.keys(group)) {
      if (!(allowed as readonly string[]).includes(key)) problems.push(unknownField(key, where));
    }
  }
  if (problems.length > 0) throw new TomlError(problems.join('\n'));

  // `scopes` must be present but may be empty (`scopes = []`). Each entry
  // follows the grantable-scope rule, same as `optional_scopes` below.
  const scopes = access.scopes as unknown;
  if (!Array.isArray(scopes)) throw fail('The scopes field is required (a list, possibly empty).');
  for (const scope of scopes as unknown[]) checkScope(scope, fail);
  // Optional scopes: requested post-install, never granted at install. Same
  // grantable-scope rule; disjointness from `scopes` is checked below (a
  // scope belongs to one tier only).
  const optionalScopes = access.optional_scopes as unknown;
  if (optionalScopes !== undefined) {
    if (!Array.isArray(optionalScopes)) throw fail('The optional_scopes field must be a list.');
    for (const scope of optionalScopes as unknown[]) checkScope(scope, fail);
    const overlap = (optionalScopes as unknown[]).filter((scope) => (scopes as unknown[]).includes(scope));
    if (overlap.length > 0) {
      throw fail(`Optional scopes must not repeat required scopes: ${(overlap as string[]).join(', ')}.`);
    }
  }

  const topics = (webhooks.topics ?? []) as unknown;
  if (!Array.isArray(topics)) throw fail('The webhooks.topics field must be a list.');
  // Type only: whether a topic exists is the API's catalogue to answer.
  topics.forEach((topic: unknown, index) => {
    if (typeof topic !== 'string') throw fail(`The webhooks.topics[${index}] field must be a string.`);
  });
  const webhookUrl = webhooks.url as unknown;
  if ((topics as unknown[]).length > 0 && webhookUrl === undefined) throw fail('webhook_topics needs webhook_url: topics without a receiver URL are refused.');
  for (const urlField of [['install_url', app.install_url], ['uninstall_url', app.uninstall_url], ['settings_url', app.settings_url], ['webhook_url', webhookUrl]] as const) {
    if (urlField[1] === undefined) {
      if (urlField[0] === 'install_url' || urlField[0] === 'uninstall_url') throw fail(`The ${urlField[0]} field is required.`);
      continue;
    }
    const problem = httpsProblem(urlField[0], urlField[1]);
    if (problem) throw fail(problem);
  }

  const settings = (doc.settings ?? []) as unknown;
  if (!Array.isArray(settings)) throw fail('The settings section must be a list of [[settings]] tables.');
  (settings as unknown[]).forEach((field, index) => {
    if (!isRecord(field)) throw fail(unknownField(String(index), 'manifest.settings'));
    for (const key of Object.keys(field)) {
      if (!['key', 'label', 'type', 'required', 'options', 'help'].includes(key)) problems.push(unknownField(key, `manifest.settings[${index}]`));
    }
    if (typeof field.key !== 'string' || !SETTING_KEY_RE.test(field.key)) throw fail(`The settings[${index}].key must match [a-z0-9_]{1,64}.`);
    if (typeof field.label !== 'string' || charCount(field.label) > 120) throw fail(`The settings[${index}].label is required (max 120).`);
    if (!['string', 'secret', 'number', 'boolean', 'select'].includes(field.type as string)) {
      throw fail(`The settings[${index}].type must be one of: string, secret, number, boolean, select.`);
    }
    if (field.type === 'select') {
      if (!Array.isArray(field.options) || (field.options as unknown[]).length < 1) {
        throw fail('A select setting needs at least one option.');
      }
      for (const [optionIndex, option] of (field.options as unknown[]).entries()) {
        if (typeof option !== 'string' || charCount(option as string) > 120) {
          throw fail(`The settings[${index}].options[${optionIndex}] must be a string (max 120).`);
        }
      }
    }
    if (field.required !== undefined && !isLaravelBoolean(field.required)) throw fail(`The settings[${index}].required field must be true or false.`);
    if (field.help !== undefined && field.help !== null && (typeof field.help !== 'string' || charCount(field.help as string) > 500)) {
      throw fail(`The settings[${index}].help field must be a string (max 500).`);
    }
  });

  const manifest: AppManifest = { slug: resolvedSlug, name, scopes: scopes as string[], install_url: app.install_url as string, uninstall_url: app.uninstall_url as string };
  // Absent when undeclared: an app without `optional_scopes` re-registers
  // byte-identical to its pre-optional versions, or the registry mints a
  // phantom version.
  if (optionalScopes !== undefined) manifest.optional_scopes = optionalScopes as string[];
  if (distribution !== 'public') manifest.distribution = distribution;
  for (const key of ['icon', 'developer', 'category', 'store', 'payment_provider'] as const) {
    if (doc[key] !== undefined) manifest[key] = doc[key];
  }
  const listingOut: Record<string, unknown> = {};
  for (const key of ['description', 'tagline', 'description_long', 'highlights', 'logo_url', 'pricing', 'developer_url', 'privacy_url', 'support_url', 'demo_url', 'video_url']) {
    if (listing[key] !== undefined) listingOut[key] = listing[key];
  }
  checkOptionalText(listingOut.description, 'description', 2000, fail);
  checkOptionalText(listingOut.tagline, 'tagline', 80, fail);
  if (listingOut.description_long !== undefined && typeof listingOut.description_long !== 'string') throw fail('The description_long field must be a string.');
  if (typeof listingOut.description_long === 'string' && charCount(listingOut.description_long) > 2000) throw fail('The description_long field must be plain text (max 2000).');
  checkHighlights(listingOut.highlights, fail);
  checkPricing(listingOut.pricing, problems, fail);
  // Listing promo URLs must be https and at most 2048 characters; the video
  // host is a NAMED allowlist (YouTube/Vimeo — the store page embeds it).
  // Checked here too so a mistake fails on the developer's machine, with the
  // same error text.
  // logo_url and the three link fields: a plain string the API never caps, but
  // runs through the same https and unsafe-character guard as every app url.
  for (const key of ['logo_url', 'developer_url', 'privacy_url', 'support_url']) {
    if (listingOut[key] === undefined) continue;
    if (typeof listingOut[key] !== 'string') throw fail(`The ${key} field must be a string.`);
    checkUrl(listingOut[key], key, fail);
  }
  if (listingOut.demo_url !== undefined) checkCappedUrl(listingOut.demo_url, 'demo_url', fail);
  if (listingOut.video_url !== undefined) {
    checkCappedUrl(listingOut.video_url, 'video_url', fail);
    if (!isAllowedVideoHost(listingOut.video_url as string)) throw fail('The video_url must be a YouTube or Vimeo URL.');
  }
  Object.assign(manifest, listingOut);
  manifest.webhook_topics = topics as string[];
  if (webhookUrl !== undefined) manifest.webhook_url = webhookUrl as string;
  if (app.settings_url !== undefined) manifest.settings_url = app.settings_url as string;
  if ((settings as unknown[]).length > 0) manifest.settings = settings as AppManifest['settings'];

  checkExtensions(doc.extensions, manifest, fail);
  // Declared means either tier: an optional-scope action
  // registers, and the grant-based submit check passes it once approved.
  checkDashboard(doc.dashboard, manifest, fail, [...manifest.scopes, ...(manifest.optional_scopes ?? [])]);
  checkAi(doc.ai, manifest, fail);

  if (problems.length > 0) throw new TomlError(problems.join('\n'));

  // Closed-world guard: the mapped object carries only the 31 keys, so a
  // typo can never smuggle an unknown field past this point.
  for (const key of Object.keys(manifest)) {
    if (!(MANIFEST_KEYS as readonly string[]).includes(key)) throw new TomlError(unknownField(key));
  }
  return { manifest, warnings, ...(dev !== undefined ? { dev } : {}) };
}

/** Strict X.Y.Z for `deploy --version` (the API assigns one when absent). */
export function assertSemver(version: string): void {
  if (!SEMVER_RE.test(version)) throw new TomlError('The --version must be strict X.Y.Z (e.g. 1.2.0).');
}

/**
 * The promo-video host allowlist (YouTube/Vimeo — the store page embeds
 * it): exact host or any subdomain,
 * case-insensitive. Anything else is refused at deploy, so refuse it here.
 */
function isAllowedVideoHost(value: string): boolean {
  let host = '';
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    return false;
  }
  return ['youtube.com', 'youtu.be', 'vimeo.com'].some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** Offline https check (the server also resolves the host, which stays server-side). */
function checkUrl(value: unknown, field: string, fail: (message: string) => never): void {
  const problem = httpsProblem(field, value);
  if (problem) throw fail(problem);
}

function checkImage(image: unknown, where: string, problems: string[], fail: (message: string) => never): void {
  // The container key's own allow-list lives with the caller.
  if (image === undefined) return;
  if (!isRecord(image)) throw fail(`The ${where}.image field must be an array.`);
  for (const key of Object.keys(image)) {
    if (!['media_id', 'url'].includes(key)) problems.push(unknownField(key, `${where}.image`));
  }
  checkOptionalText(image.media_id, `${where}.image.media_id`, IMAGE_MEDIA_ID_MAX, fail);
  if (image.url !== undefined && image.url !== null) checkCappedUrl(image.url, `${where}.image.url`, fail);
}

/**
 * https URL the API caps at 2048 characters (proxy.url, merchant_page_url,
 * block link_url/image.url, dashboard link_url/notify_url). Fields the API
 * leaves uncapped (install_url and friends) keep the plain scheme check:
 * refusing locally what the server accepts would be a lie.
 */
function checkCappedUrl(value: unknown, field: string, fail: (message: string) => never): void {
  checkUrl(value, field, fail);
  if (typeof value === 'string' && charCount(value) > 2048) throw fail(`The ${field} must not be longer than 2048 characters.`);
}

/**
 * Mirror of the API's `AppManifestValidator::PRICING_MODELS` (a code constant there).
 * `category` has no list here on purpose: the API reads it from configuration that can change.
 */
const PRICING_MODELS = ['free', 'free_trial', 'paid'];
const HIGHLIGHTS_MAX = 5;
/** `image.media_id`: `string|max:64` on the API. */
const IMAGE_MEDIA_ID_MAX = 64;
const HIGHLIGHT_MAX = 90;

/** `nullable|string|max:N`: absent is fine, otherwise a string of at most N characters (code points). */
function checkOptionalText(value: unknown, field: string, max: number, fail: (message: string) => never): void {
  if (value === undefined) return;
  if (typeof value !== 'string') throw fail(`The ${field} field must be a string.`);
  if (charCount(value) > max) throw fail(`The ${field} field must not be greater than ${max} characters.`);
}

function checkHighlights(value: unknown, fail: (message: string) => never): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw fail('The highlights field must be an array.');
  if (value.length > HIGHLIGHTS_MAX) throw fail(`The highlights field must not have more than ${HIGHLIGHTS_MAX} items.`);
  value.forEach((entry: unknown, index) => checkOptionalText(entry, `highlights[${index}]`, HIGHLIGHT_MAX, fail));
}

/** `pricing`: an empty table is accepted as the API accepts it; otherwise `model` is required and `note` is capped. */
function checkPricing(value: unknown, problems: string[], fail: (message: string) => never): void {
  if (value === undefined) return;
  if (Array.isArray(value)) {
    if (value.length > 0) throw fail('The pricing.model field is required when pricing is present.');
    return;
  }
  if (!isRecord(value)) throw fail('The pricing field must be an array.');
  if (Object.keys(value).length === 0) return;
  if (value.model === undefined) throw fail('The pricing.model field is required when pricing is present.');
  if (typeof value.model !== 'string') throw fail('The pricing.model field must be a string.');
  if (!PRICING_MODELS.includes(value.model)) throw fail(`The pricing model must be one of: ${PRICING_MODELS.join(', ')}.`);
  checkOptionalText(value.note, 'pricing.note', 80, fail);
  for (const key of Object.keys(value)) {
    if (!['model', 'note'].includes(key)) problems.push(unknownField(key, 'manifest.pricing'));
  }
}

function checkExtensions(extensions: unknown, manifest: AppManifest, fail: (message: string) => never): void {
  if (extensions === undefined) return;
  if (!isRecord(extensions)) throw fail('The extensions section must be a table.');
  const problems: string[] = [];
  for (const key of Object.keys(extensions)) {
    if (!(EXTENSION_KEYS as readonly string[]).includes(key)) problems.push(unknownField(key, 'manifest.extensions'));
  }
  if (problems.length > 0) throw new TomlError(problems.join('\n'));
  const out: Record<string, unknown> = {};
  if (extensions.proxy !== undefined) {
    if (!isRecord(extensions.proxy)) throw fail('The extensions.proxy section must be a table.');
    for (const key of Object.keys(extensions.proxy)) {
      if (!['url', 'subpath', 'share_customer_id', 'allow_post'].includes(key)) problems.push(unknownField(key, 'manifest.extensions.proxy'));
    }
    if (problems.length > 0) throw new TomlError(problems.join('\n'));
    const proxy = extensions.proxy;
    if (typeof proxy.url !== 'string') throw fail('The extensions.proxy.url field is required.');
    checkCappedUrl(proxy.url, 'extensions.proxy.url', fail);
    if (typeof proxy.subpath !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(proxy.subpath)) {
      throw fail('The proxy subpath must be 2-40 lowercase letters, digits or dashes.');
    }
    if (proxy.allow_post !== undefined && !isLaravelBoolean(proxy.allow_post)) {
      throw fail('The extensions.proxy.allow_post field must be true or false.');
    }
    if (proxy.share_customer_id !== undefined && !isLaravelBoolean(proxy.share_customer_id)) {
      throw fail('The extensions.proxy.share_customer_id field must be true or false.');
    }
    out.proxy = {
      url: proxy.url,
      subpath: proxy.subpath,
      ...(proxy.share_customer_id !== undefined ? { share_customer_id: proxy.share_customer_id } : {}),
      // Absent when false: the backend stores allow_post only when true.
      ...(isLaravelTrue(proxy.allow_post) ? { allow_post: true } : {}),
    };
  }
  if (extensions.merchant_page_url !== undefined) {
    checkCappedUrl(extensions.merchant_page_url, 'extensions.merchant_page_url', fail);
    out.merchant_page_url = extensions.merchant_page_url;
  }
  if (extensions.nav !== undefined) {
    out.nav = checkNav(extensions.nav, extensions.merchant_page_url, fail);
  }
  const embeds = (extensions.embeds ?? []) as unknown;
  if (!Array.isArray(embeds)) throw fail('The extensions.embeds section must be a list of [[extensions.embeds]] tables.');
  if (embeds.length > 3) throw fail('The extensions.embeds list must not have more than 3 embeds.');
  const settingRows = Array.isArray(manifest.settings) ? manifest.settings as Record<string, unknown>[] : [];
  const settingsByKey = new Map(settingRows.filter(isRecord).map((setting) => [setting.key, setting]));
  const embedKeys = new Set<string>();
  const checkedEmbeds = embeds.map((embed, index) => {
    const where = `manifest.extensions.embeds[${index}]`;
    if (!isRecord(embed)) throw fail(`The ${where} entry must be a table.`);
    // A link-button frames no page: Queek draws it and the app supplies only the link (an installation metafield).
    const linkButton = Array.isArray(embed.capabilities) && embed.capabilities.length === 1 && embed.capabilities[0] === 'link-button';
    for (const key of Object.keys(embed)) {
      if (!(linkButton ? LINK_BUTTON_EMBED_KEYS : ['key', 'title', 'target', 'url', 'capabilities', 'settings']).includes(key)) problems.push(unknownField(key, where));
    }
    if (typeof embed.key !== 'string' || !SETTING_KEY_RE.test(embed.key)) throw fail(`The ${where}.key must match [a-z0-9_]{1,64}.`);
    if (embedKeys.has(embed.key)) throw fail('Storefront embed keys must be unique.');
    embedKeys.add(embed.key);
    if (typeof embed.title !== 'string' || embed.title.trim() === '' || [...embed.title].length > 80 || hasControlCharacter(embed.title)) throw fail(`The ${where}.title is required (max 80, no control characters).`);
    if (embed.target !== 'body') throw fail(`The ${where}.target must be "body".`);
    if (linkButton) {
      if (typeof embed.label !== 'string' || embed.label === '' || [...embed.label].length > 40 || hasControlCharacter(embed.label)) throw fail(`The ${where}.label is required for a link-button (max 40, no control characters).`);
      if (!LINK_BUTTON_ICONS.includes(String(embed.icon))) throw fail(`The ${where}.icon must be one of: ${LINK_BUTTON_ICONS.join(', ')}.`);
      if (typeof embed.link !== 'string' || !SETTING_KEY_RE.test(embed.link)) throw fail(`The ${where}.link must name an installation metafield key matching [a-z0-9_]{1,64}.`);
      if (embed.position !== undefined && !['bottom-left', 'bottom-right'].includes(String(embed.position))) throw fail(`The ${where}.position must be "bottom-left" or "bottom-right".`);
      if (problems.length > 0) throw new TomlError(problems.join('\n'));
      const checkedLink = { key: embed.key, title: embed.title, target: embed.target, capabilities: embed.capabilities,
        label: embed.label, icon: embed.icon, link: embed.link, ...(embed.position !== undefined ? { position: embed.position } : {}) };
      if (!isEmbedDescriptorWithinLimit(checkedLink)) throw fail(`The ${where} exceeds the descriptor byte limit (4096 bytes).`);
      return checkedLink;
    }
    if (typeof embed.url !== 'string' || !embed.url.toLowerCase().startsWith('https://')) throw fail(`The ${where}.url must be an https URL.`);
    if (embed.url.includes('#')) throw fail(`The ${where}.url must not contain a fragment.`);
    checkCappedUrl(embed.url, `${where}.url`, fail);
    if (sharesKnownQueekOrigin(embed.url)) throw fail(`The ${where}.url must not share a Queek origin.`);
    if (!Array.isArray(embed.capabilities) || embed.capabilities.length !== 1 || !['chat-bubble', 'banner', 'popup', 'scroll-top'].includes(String(embed.capabilities[0]))) {
      throw fail(`The ${where}.capabilities must contain exactly one of: chat-bubble, banner, popup, scroll-top, link-button.`);
    }
    if (embed.settings !== undefined && !Array.isArray(embed.settings)) throw fail(`The ${where}.settings must be a list of setting keys.`);
    const embedSettings = (embed.settings ?? []) as unknown[];
    if (embedSettings.length > 12) throw fail(`The ${where}.settings must not have more than 12 entries.`);
    for (const settingKey of embedSettings) {
      const setting = settingsByKey.get(settingKey);
      if (typeof settingKey !== 'string' || !setting) throw fail(`The ${where} settings keys must exist in [[settings]] (unknown key '${String(settingKey)}').`);
      if (setting.type === 'secret') throw fail(`The ${where} cannot expose secret setting '${settingKey}'.`);
    }
    const normalized = { key: embed.key, title: embed.title, target: embed.target, url: embed.url,
      capabilities: embed.capabilities, settings: [...new Set(embedSettings)] };
    if (!isEmbedDescriptorWithinLimit(normalized)) throw fail(`The ${where} exceeds the descriptor byte limit (4096 bytes).`);
    return normalized;
  });
  const blocks = (extensions.blocks ?? []) as unknown;
  if (!Array.isArray(blocks)) throw fail('The extensions.blocks section must be a list of [[extensions.blocks]] tables.');
  if ((blocks as unknown[]).length > 10) throw fail('The extensions.blocks list must not have more than 10 blocks.');
  const checked: unknown[] = [];
  const lineTextKeys = new Set<string>();
  (blocks as Record<string, unknown>[]).forEach((block, index) => {
    const where = `manifest.extensions.blocks[${index}]`;
    if (!isRecord(block)) throw fail(unknownField(String(index), 'manifest.extensions.blocks'));
    for (const key of Object.keys(block)) {
      // `url` belongs to the app_page block alone; on any other block it stays an unknown field.
      const allowed = ['key', 'type', 'title', 'description', 'targets', 'available_if', 'schema', 'link_url', 'image', ...(block.type === ACCOUNT_PAGE_TYPE ? ['url'] : [])];
      if (!allowed.includes(key)) problems.push(unknownField(key, where));
    }
    if (typeof block.key !== 'string' || !SETTING_KEY_RE.test(block.key)) throw fail(`The ${where}.key must match [a-z0-9_]{1,64}.`);
    if (typeof block.title !== 'string' || isPhpBlank(block.title) || [...block.title].length > 80) throw fail(`The ${where}.title field is required (max 80).`);
    if (block.description !== undefined && block.description !== null && (typeof block.description !== 'string' || charCount(block.description) > 500)) {
      throw fail(`The ${where}.description field must be a string (max 500).`);
    }
    if (block.type === ACCOUNT_PAGE_TYPE && block.url !== undefined) {
      if (typeof block.url !== 'string') throw fail(`The ${where}.url field must be a string.`);
      if (charCount(block.url) > 2048) throw fail(`The ${where}.url must not be longer than 2048 characters.`);
    }
    if (block.type !== undefined && !EXTENSION_BLOCK_TYPES.includes(block.type as string)) {
      throw fail(`The block type must be one of: ${EXTENSION_BLOCK_TYPES.join(', ')}.`);
    }
    if (!Array.isArray(block.targets) || (block.targets as unknown[]).length < 1) throw fail(`The ${where}.targets field is required (at least one).`);
    for (const target of block.targets as unknown[]) {
      if (!STOREFRONT_BLOCK_TARGETS.includes(target as string)) throw fail(`The block target must be one of: ${STOREFRONT_BLOCK_TARGETS.join(', ')}.`);
    }
    if (block.available_if !== undefined && !BLOCK_AVAILABLE_IF.includes(block.available_if as string)) {
      throw fail(`The block visibility condition must be one of: ${BLOCK_AVAILABLE_IF.join(', ')}.`);
    }
    if (block.schema !== undefined) {
      checkSchemaFields(block.schema, where, [...EXTENSION_PRIMITIVES, EXTENSION_SUBMIT_PRIMITIVE, EXTENSION_LINE_INPUT_PRIMITIVE], problems, true);
      checkLineTextBlock(block, where, manifest.slug, lineTextKeys, problems);
      checkAddToCartBlock(block, where, problems);
      const submits = Array.isArray(block.schema) ? block.schema.filter((field) => isRecord(field) && field.type === EXTENSION_SUBMIT_PRIMITIVE) : [];
      if (submits.length > 0 && !(isRecord(extensions.proxy) && isLaravelTrue(extensions.proxy.allow_post))) {
        throw fail(`The ${where}.schema declares a submit primitive, which needs extensions.proxy.allow_post: true.`);
      }
      if (submits.length > 1) throw fail(`The ${where}.schema may declare at most one submit primitive.`);
    }
    if (block.link_url !== undefined && block.link_url !== null) checkCappedUrl(block.link_url, `${where}.link_url`, fail);
    checkImage(block.image, where, problems, fail);
    checked.push(block);
  });
  checkAddToCartManifest(extensions, blocks as unknown[], problems);
  // The API reaches the account rules only once every earlier refusal is clear.
  if (problems.length === 0) problems.push(...accountExtensionProblems(extensions, checked as Record<string, unknown>[]));
  // Then block keys, the API's order: account refusals first, uniqueness after.
  if (problems.length === 0 && new Set((checked as Record<string, unknown>[]).map((block) => block.key)).size !== checked.length) {
    problems.push('Extension block keys must be unique.');
  }
  if (problems.length > 0) throw new TomlError(problems.join('\n'));
  if (Object.keys(out).length > 0 || (blocks as unknown[]).length > 0 || embeds.length > 0) {
    manifest.extensions = { ...out, ...(((blocks as unknown[]).length > 0) ? { blocks: checked } : {}), ...(embeds.length > 0 ? { embeds: checkedEmbeds } : {}) };
  }
}

/** Laravel's `boolean` rule: true, false, 1, 0, "1", "0". */
const isLaravelBoolean = (value: unknown): boolean => [true, false, 1, 0, '1', '0'].includes(value as boolean | number | string);
/** The truthy half of Laravel's `boolean` rule (the API casts the validated value with (bool)). */
const isLaravelTrue = (value: unknown): boolean => [true, 1, '1'].includes(value as boolean | number | string);

/**
 * Shopper account rules (mirrors the API): an `app_page` and an `account-order`
 * block both put the shopper's store customer id in front of the app, so the
 * manifest must opt into extensions.proxy.share_customer_id; a block never mixes
 * product and account targets, and an account entry carries none of the product
 * block's data fields. Collects every problem of every account block.
 */
function accountExtensionProblems(extensions: Record<string, unknown>, blocks: Record<string, unknown>[]): string[] {
  const problems: string[] = [];
  let pages = 0;
  let accountBlocks = 0;
  let needsCustomerId = false;
  blocks.forEach((block, index) => {
    const where = `manifest.extensions.blocks[${index}]`;
    const targets = (block.targets as unknown[]).map(String);
    const isPage = block.type === ACCOUNT_PAGE_TYPE;
    const accountTargets = targets.filter((target) => target === ACCOUNT_PAGE_TARGET || ACCOUNT_BLOCK_TARGETS.includes(target));
    if (!isPage && accountTargets.length === 0) return;
    needsCustomerId = true;
    if (targets.some((target) => !accountTargets.includes(target))) problems.push(`The ${where}.targets may not mix product and account targets.`);
    if (!SHOPPER_TEXT_RE.test(String(block.title ?? ''))) {
      problems.push(`The ${where}.title must be 1-${SHOPPER_TEXT_MAX} characters with no control, zero-width or direction-override characters.`);
    }
    // Present means declared, whatever the value.
    for (const field of ['available_if', 'link_url', 'image']) {
      if (block[field] !== undefined && block[field] !== null) problems.push(`The ${where}.${field} is not available on an account page or account block.`);
    }
    if (block.schema !== undefined && block.schema !== null && !(Array.isArray(block.schema) && block.schema.length === 0)) {
      problems.push(`The ${where}.schema is not available on an account page or account block.`);
    }
    if (isPage) {
      pages += 1;
      problems.push(...accountPageProblems(block, targets, where));
      return;
    }
    if (targets.includes(ACCOUNT_PAGE_TARGET)) {
      problems.push(`The ${where} target ${ACCOUNT_PAGE_TARGET} needs the block type ${ACCOUNT_PAGE_TYPE}.`);
      return;
    }
    accountBlocks += 1;
    if ((block.type ?? 'app_block') !== 'app_block' || targets.join() !== ACCOUNT_BLOCK_TARGETS.join()) {
      problems.push(`The ${where} with the ${ACCOUNT_BLOCK_TARGETS.join(', ')} target must be an app_block with exactly that target.`);
    }
  });
  if (pages > ACCOUNT_PAGES_MAX) problems.push(`A manifest may declare at most ${ACCOUNT_PAGES_MAX} account page.`);
  if (accountBlocks > ACCOUNT_BLOCKS_MAX) problems.push(`A manifest may declare at most ${ACCOUNT_BLOCKS_MAX} account order block.`);
  const share = isRecord(extensions.proxy) ? extensions.proxy.share_customer_id : undefined;
  if (needsCustomerId && ![true, 1, '1'].includes(share as boolean | number | string)) {
    problems.push('An account page or account block needs extensions.proxy with share_customer_id: true.');
  }
  return problems;
}

/**
 * The `app_page` block: exactly the account-page target and an own-domain https
 * url with no fragment or credentials. The API also resolves the host (SSRF
 * guard), which stays server-side; the Queek-origin check uses the same static
 * host list as the storefront embed url.
 */
function accountPageProblems(block: Record<string, unknown>, targets: string[], where: string): string[] {
  const problems: string[] = [];
  if (targets.length !== 1 || targets[0] !== ACCOUNT_PAGE_TARGET) problems.push(`The ${where} app_page must have exactly the ${ACCOUNT_PAGE_TARGET} target.`);
  const url = typeof block.url === 'string' ? block.url : '';
  if (url === '') return [...problems, `The ${where}.url is required on an app_page.`];
  if (hasUnsafeUrlCharacter(url)) return [...problems, unsafeUrlProblem(`${where}.url`)];
  if (url.includes('#')) problems.push(`The ${where}.url must not contain a fragment.`);
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(url)) problems.push(`The ${where}.url must not contain credentials.`);
  if (!url.toLowerCase().startsWith('https://')) return [...problems, `The ${where}.url must be an https URL.`];
  if (sharesKnownQueekOrigin(url)) problems.push(`The ${where}.url must be on the app's own domain — never a Queek domain or one that shares its cookies.`);
  return problems;
}

/**
 * Block rules for `line_text` fields (mirrors the API): a block holding one
 * holds only `line_text` fields, is shown only on declared products, and every
 * field key is unique across the manifest, at most three in all, and derives a
 * property key of at most 64 characters that is not a bearer key.
 */
function checkLineTextBlock(block: Record<string, unknown>, where: string, slug: string, seenKeys: Set<string>, problems: string[]): void {
  if (!Array.isArray(block.schema)) return;
  const fields = block.schema as unknown[];
  const isLineText = (field: unknown): field is Record<string, unknown> => isRecord(field) && field.type === EXTENSION_LINE_INPUT_PRIMITIVE;
  if (!fields.some(isLineText)) return;
  if (!fields.every(isLineText)) problems.push(`The ${where}.schema may not mix ${EXTENSION_LINE_INPUT_PRIMITIVE} fields with other primitives.`);
  if (block.available_if !== 'declared_products') problems.push(`The ${where} with ${EXTENSION_LINE_INPUT_PRIMITIVE} fields must set available_if to declared_products.`);
  const prefix = `app.${lineTextNamespace(slug)}.`;
  const maxKeyLength = LINE_TEXT_DERIVED_KEY_MAX - prefix.length;
  fields.forEach((field, fieldIndex) => {
    if (!isLineText(field) || typeof field.key !== 'string' || !SETTING_KEY_RE.test(field.key)) return;
    const key = field.key;
    const at = `${where}.schema[${fieldIndex}].key`;
    if (seenKeys.has(key)) problems.push(`The ${at} '${key}' is already used by another ${EXTENSION_LINE_INPUT_PRIMITIVE} field.`);
    seenKeys.add(key);
    if (seenKeys.size === LINE_TEXT_FIELDS_PER_MANIFEST + 1) problems.push(`A manifest may declare at most ${LINE_TEXT_FIELDS_PER_MANIFEST} ${EXTENSION_LINE_INPUT_PRIMITIVE} fields.`);
    if (maxKeyLength < 1) {
      problems.push(`The app slug is too long to declare a ${EXTENSION_LINE_INPUT_PRIMITIVE} field (the derived property key would pass ${LINE_TEXT_DERIVED_KEY_MAX} characters).`);
    } else if (key.length > maxKeyLength) {
      problems.push(`The ${at} may be at most ${maxKeyLength} characters for this app (the derived property key is limited to ${LINE_TEXT_DERIVED_KEY_MAX}).`);
    }
    if (!LINE_PROPERTY_KEY_RE.test(`${prefix}${key}`)) problems.push(`The ${at} does not derive a valid property key.`);
    if (LINE_TEXT_BEARER_KEYS.includes(key)) {
      problems.push(`The ${at} may not be ${LINE_TEXT_BEARER_KEYS.join(', ')}.`);
    }
  });
}

const declaresAddToCart = (block: unknown): boolean =>
  isRecord(block) && Array.isArray(block.schema) && block.schema.some((field) => isRecord(field) && field.type === EXTENSION_ADD_TO_CART_PRIMITIVE);

/**
 * Block rules for an `add_to_cart` field (mirrors the API): the block holds exactly that
 * one field, is a plain app_block on the product target alone, takes no `required` or
 * `options` on the field, and the button label and the block title are 1-40 characters of
 * visible text. The products come from the app's proxy read, so none are declared here.
 */
function checkAddToCartBlock(block: Record<string, unknown>, where: string, problems: string[]): void {
  if (!declaresAddToCart(block)) return;
  const primitive = EXTENSION_ADD_TO_CART_PRIMITIVE;
  const fields = block.schema as unknown[];
  const labelProblem = (at: string): string => `The ${at} must be 1-${SHOPPER_TEXT_MAX} characters with no control, zero-width or direction-override characters.`;
  if (fields.length !== 1) problems.push(`The ${where}.schema must hold exactly one ${primitive} field and nothing else.`);
  const targets = block.targets as unknown[];
  if ((block.type ?? 'app_block') !== 'app_block' || targets.length !== 1 || targets[0] !== EXTENSION_BLOCK_TARGETS[0]) {
    problems.push(`The ${where} with an ${primitive} field must be an app_block with exactly the ${EXTENSION_BLOCK_TARGETS.join(', ')} target.`);
  }
  fields.forEach((field, index) => {
    if (!isRecord(field) || field.type !== primitive) return;
    // Present means declared, whatever the value; a `required` that is not a boolean is already refused by the type rule.
    if (isLaravelBoolean(field.required)) problems.push(`The ${where}.schema[${index}].required is not valid on an ${primitive} field.`);
    if ('options' in field) problems.push(`The ${where}.schema[${index}].options is not valid on an ${primitive} field.`);
    // A blank or over-long (120) label is refused with its own message already: the API reaches this rule only past those.
    if (typeof field.label === 'string' && field.label !== '' && charCount(field.label) <= 120 && !SHOPPER_TEXT_RE.test(field.label)) problems.push(labelProblem(`${where}.schema[${index}].label`));
  });
  if (typeof block.title === 'string' && !SHOPPER_TEXT_RE.test(block.title)) problems.push(labelProblem(`${where}.title`));
}

/** Manifest-wide `add_to_cart` rules: the products come from the signed proxy read, and the blocks are capped. */
function checkAddToCartManifest(extensions: Record<string, unknown>, blocks: unknown[], problems: string[]): void {
  const count = blocks.filter(declaresAddToCart).length;
  if (count === 0) return;
  if (!isRecord(extensions.proxy)) problems.push(`A block with an ${EXTENSION_ADD_TO_CART_PRIMITIVE} field needs extensions.proxy: the products come from its signed read.`);
  if (count > ADD_TO_CART_BLOCKS_PER_MANIFEST) problems.push(`A manifest may declare at most ${ADD_TO_CART_BLOCKS_PER_MANIFEST} blocks with an ${EXTENSION_ADD_TO_CART_PRIMITIVE} field.`);
}

/** Backend descriptor accounting uses UTF-8 bytes of normalized JSON. */
export function isEmbedDescriptorWithinLimit(descriptor: Record<string, unknown>): boolean {
  return new TextEncoder().encode(JSON.stringify(descriptor)).byteLength <= 4096;
}

/**
 * The API's Queek-origin guard (AppManifestValidator::sharesQueekOrigin) over
 * the public Queek hosts, applied to normalized URL hostnames. `queek.app` is
 * the storefront domain: only the first-party page subtree `{app}.apps.queek.app`
 * is allowed under it. manifest-parity.json pins the verdicts against the API.
 */
export function sharesKnownQueekOrigin(value: string): boolean {
  let host: string;
  try { host = new URL(value).hostname.toLowerCase().replace(/\.$/, ''); } catch { return true; }
  const scopes = ['queek.com.ng', 'usequeek.com', 'on-queek.name.ng', 'apps.usequeek.com', 'queek.app'];
  const temporary = TEMPORARY_PAGE_SUFFIXES.some((suffix) => {
    const suffixHost = suffix.slice(1);
    return host !== suffixHost && host.endsWith(suffix);
  });
  return scopes.some((scope) => host === scope || (!temporary && host.endsWith(`.${scope}`)) || scope.endsWith(`.${host}`));
}

function checkDashboard(dashboard: unknown, manifest: AppManifest, fail: (message: string) => never, scopes: string[]): void {
  if (dashboard === undefined) return;
  if (!isRecord(dashboard)) throw fail('The dashboard section must be a table.');
  const problems: string[] = [];
  for (const key of Object.keys(dashboard)) {
    if (!['blocks', 'actions', 'print'].includes(key)) problems.push(unknownField(key, 'manifest.dashboard'));
  }
  if (problems.length > 0) throw new TomlError(problems.join('\n'));
  const out: Record<string, unknown> = {};
  const checkList = (key: 'blocks' | 'actions' | 'print', max: number): Record<string, unknown>[] => {
    const list = (dashboard[key] ?? []) as unknown;
    if (!Array.isArray(list)) throw fail(`The dashboard.${key} section must be a list.`);
    if ((list as unknown[]).length > max) throw fail(`The dashboard.${key} list must not have more than ${max} entries.`);
    return list as Record<string, unknown>[];
  };
  for (const [index, block] of checkList('blocks', 10).entries()) {
    const where = 'manifest.dashboard.blocks';
    const row = `${where}[${index}]`;
    for (const key of Object.keys(block)) {
      if (!['key', 'title', 'target', 'schema', 'when', 'link_url', 'image'].includes(key)) problems.push(unknownField(key, where));
    }
    if (typeof block.key !== 'string' || !SETTING_KEY_RE.test(block.key)) throw fail(`The ${row}.key must match [a-z0-9_]{1,64}.`);
    if (typeof block.title !== 'string' || charCount(block.title) > 80) throw fail(`The ${row}.title field is required (max 80).`);
    if (!DASHBOARD_BLOCK_TARGETS.includes(block.target as string)) {
      throw fail(`The dashboard block target must be one of: ${DASHBOARD_BLOCK_TARGETS.join(', ')}.`);
    }
    if (block.schema !== undefined) checkSchemaFields(block.schema, where, DASHBOARD_PRIMITIVES, problems);
    if (block.when !== undefined) {
      if (!Array.isArray(block.when)) throw fail(`The ${where}.when field must be an array.`);
      for (const when of block.when as unknown[]) {
        if (!DASHBOARD_WHEN_FIELDS.includes(when as string)) throw fail(`The dashboard \`when\` field must be one of: ${DASHBOARD_WHEN_FIELDS.join(', ')}.`);
      }
    }
    if (block.link_url !== undefined && block.link_url !== null) checkCappedUrl(block.link_url, `${where}.link_url`, fail);
    checkImage(block.image, where, problems, fail);
  }
  for (const [index, action] of checkList('actions', 10).entries()) {
    const where = 'manifest.dashboard.actions';
    const row = `${where}[${index}]`;
    for (const key of Object.keys(action)) {
      if (!['key', 'title', 'target', 'scope', 'effect', 'schema', 'when', 'notify_url'].includes(key)) problems.push(unknownField(key, where));
    }
    if (typeof action.key !== 'string' || !SETTING_KEY_RE.test(action.key)) throw fail(`The ${row}.key must match [a-z0-9_]{1,64}.`);
    if (typeof action.title !== 'string' || charCount(action.title) > 80) throw fail(`The ${row}.title field is required (max 80).`);
    if (!DASHBOARD_ACTION_TARGETS.includes(action.target as string)) {
      throw fail(`The dashboard action target must be one of: ${DASHBOARD_ACTION_TARGETS.join(', ')}.`);
    }
    if (typeof action.scope !== 'string' || action.scope === '') throw fail(`The ${where} scope field is required.`);
    if (action.effect !== 'order_appointment') throw fail('The dashboard action effect must be one of: order_appointment.');
    if (typeof action.notify_url !== 'string') throw fail(`The ${where} notify_url field is required.`);
    checkCappedUrl(action.notify_url, `${where}.notify_url`, fail);
    checkImage(action.image, where, problems, fail);
    if (!scopes.includes(action.scope)) {
      throw fail(`Dashboard action '${action.key}' declares scope '${action.scope}' the manifest never grants.`);
    }
    if (action.schema !== undefined) checkSchemaFields(action.schema, where, DASHBOARD_PRIMITIVES, problems);
    if (action.when !== undefined) {
      if (!Array.isArray(action.when)) throw fail(`The ${where}.when field must be an array.`);
      for (const when of action.when as unknown[]) {
        if (!DASHBOARD_WHEN_FIELDS.includes(when as string)) throw fail(`The dashboard \`when\` field must be one of: ${DASHBOARD_WHEN_FIELDS.join(', ')}.`);
      }
    }
  }
  checkList('print', 5).forEach((row, index) => {
    const where = `manifest.dashboard.print[${index}]`;
    if (!isRecord(row)) {
      problems.push(unknownField(String(index), 'manifest.dashboard.print'));
      return;
    }
    for (const key of Object.keys(row)) {
      if (!['key', 'title', 'target', 'fields'].includes(key)) problems.push(unknownField(key, where));
    }
    if (typeof row.key !== 'string' || !SETTING_KEY_RE.test(row.key)) throw fail(`The ${where}.key must match [a-z0-9_]{1,64}.`);
    if (typeof row.title !== 'string' || charCount(row.title) > 80) throw fail(`The ${where}.title field is required (max 80).`);
    if (!DASHBOARD_PRINT_TARGETS.includes(row.target as string)) {
      throw fail(`The dashboard print target must be one of: ${DASHBOARD_PRINT_TARGETS.join(', ')}.`);
    }
    if (row.fields !== undefined && !Array.isArray(row.fields)) throw fail(`The ${where}.fields field must be an array.`);
    if (Array.isArray(row.fields) && row.fields.length > 20) throw fail(`The ${where}.fields must not have more than 20 fields.`);
    for (const [fieldIndex, field] of ((row.fields ?? []) as unknown[]).entries()) {
      if (!isRecord(field)) {
        problems.push(unknownField(String(fieldIndex), `${where}.fields`));
        continue;
      }
      for (const key of Object.keys(field)) {
        if (!['key', 'label'].includes(key)) problems.push(unknownField(key, `${where}.fields[${fieldIndex}]`));
      }
      if (typeof field.key !== 'string' || !SETTING_KEY_RE.test(field.key)) throw fail(`The ${where}.fields[${fieldIndex}].key must match [a-z0-9_]{1,64}.`);
      if (typeof field.label !== 'string' || charCount(field.label) > 80) throw fail(`The ${where}.fields[${fieldIndex}].label field is required (max 80).`);
    }
  });
  if (problems.length > 0) throw new TomlError(problems.join('\n'));
  const blocks = dashboard.blocks as unknown[] | undefined;
  const actions = dashboard.actions as unknown[] | undefined;
  const print = dashboard.print as unknown[] | undefined;
  // Absent when undeclared: no [dashboard] tables, no dashboard key.
  if ((blocks?.length ?? 0) + (actions?.length ?? 0) + (print?.length ?? 0) > 0) {
    out.blocks = blocks ?? [];
    out.actions = actions ?? [];
    out.print = print ?? [];
    // Keep only the original row objects (already shape-checked above).
    manifest.dashboard = { blocks: blocks ?? [], actions: actions ?? [], print: print ?? [] };
  }
}

/**
 * The `ai` section (what Queek AI may do with the app): `summary`, `[[ai.tools]]`, `[[ai.actions]]`. The toml
 * table IS the server's shape, so it is sent as written (strings trimmed by `normalizeStrings`, like every field).
 * Structural checks only, with the server's own wording: the keys, caps, types and the action pages are validated
 * authoritatively by the API (`AppAiManifest`), and its message is printed as it comes.
 */
const AI_KEYS = ['summary', 'tools', 'actions'];

function checkAi(ai: unknown, manifest: AppManifest, fail: (message: string) => never): void {
  if (ai === undefined) return;
  if (!isRecord(ai)) throw fail('The ai section must be a table.');
  const problems: string[] = [];
  for (const key of Object.keys(ai)) {
    if (!AI_KEYS.includes(key)) problems.push(unknownField(key, 'ai'));
  }
  // An empty summary reads as null on the API, which refuses it; dropping it here would let it through.
  if ('summary' in ai && (typeof ai.summary !== 'string' || charCount(ai.summary) > 1000)) {
    problems.push('ai.summary must be a non-empty string of at most 1000 characters.');
  }
  for (const section of ['tools', 'actions'] as const) {
    const list = ai[section];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      problems.push(`ai.${section} must be a list.`);
      continue;
    }
    list.forEach((entry: unknown, index) => {
      if (!isRecord(entry)) problems.push(`ai.${section}[${index}] must be an object.`);
    });
  }
  if (problems.length > 0) throw new TomlError(problems.join('\n'));
  manifest.ai = ai;
}

/** The server stores an absent value as null (`summary: null`), which toml cannot hold: leave it out. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, child]) => child !== null).map(([key, child]) => [key, withoutNulls(child)]));
}

/**
 * Render a server manifest back to grouped toml (`app config link`).
 * The inverse of `toManifest` — same groups, same names.
 */
export function fromManifest(manifest: Record<string, unknown>): string {
  const doc: Record<string, unknown> = {};
  // No `version`: the toml never carries one — the linked
  // version is printed by `config link` itself.
  for (const key of ['slug', 'name', 'distribution', 'store', 'icon', 'developer', 'category']) {
    if (manifest[key] !== undefined) doc[key] = manifest[key];
  }
  const listing: Record<string, unknown> = {};
  for (const key of ['description', 'tagline', 'description_long', 'highlights', 'logo_url', 'pricing', 'developer_url', 'privacy_url', 'support_url', 'demo_url', 'video_url']) {
    if (manifest[key] !== undefined) listing[key] = manifest[key];
  }
  if (Object.keys(listing).length > 0) doc.listing = listing;
  doc.access = {
    scopes: manifest.scopes ?? [],
    ...(manifest.optional_scopes !== undefined ? { optional_scopes: manifest.optional_scopes } : {}),
  };
  const webhooks: Record<string, unknown> = {};
  if (manifest.webhook_topics !== undefined) webhooks.topics = manifest.webhook_topics;
  if (manifest.webhook_url !== undefined) webhooks.url = manifest.webhook_url;
  if (Object.keys(webhooks).length > 0) doc.webhooks = webhooks;
  const app: Record<string, unknown> = {};
  for (const [tomlKey, manifestKey] of [['install_url', 'install_url'], ['uninstall_url', 'uninstall_url'], ['settings_url', 'settings_url']] as const) {
    if (manifest[manifestKey] !== undefined) app[tomlKey] = manifest[manifestKey];
  }
  if (Object.keys(app).length > 0) doc.app = app;
  if (manifest.settings !== undefined) doc.settings = manifest.settings;
  if (manifest.extensions !== undefined) doc.extensions = manifest.extensions;
  if (manifest.dashboard !== undefined) doc.dashboard = manifest.dashboard;
  if (manifest.ai !== undefined) doc.ai = withoutNulls(manifest.ai);
  if (manifest.payment_provider !== undefined && manifest.payment_provider !== null) doc.payment_provider = withoutNulls(manifest.payment_provider);
  return `# queek.app.toml — local source of truth for \`queek app deploy\`. Secrets never live here.\n${stringifyToml(doc)}`;
}

/** Load + validate in one step: what every `app` command starts from. */
export function loadApp(dir: string, variant?: string): { path: string; manifest: AppManifest; warnings: string[]; dev?: DevTable } {
  const path = resolveTomlPath(dir, variant);
  const { doc } = loadTomlFile(path);
  const { manifest, warnings, dev } = toManifest(doc);
  return { path, manifest, warnings, ...(dev !== undefined ? { dev } : {}) };
}

/**
 * Keep the CLI-only `[dev]` table across `app config link --force`: link
 * rewrites the toml from the server manifest (which has no dev), so a
 * recorded table would otherwise be wiped. Returns the linked text with the
 * recorded `[dev]` appended, or the text unchanged when there is none.
 */
export function preserveDevTable(existingToml: string, linkedToml: string): string {
  let doc: unknown;
  try {
    doc = parseToml(existingToml);
  } catch {
    return linkedToml;
  }
  if (!isRecord(doc) || !isRecord(doc.dev)) return linkedToml;
  return `${linkedToml.trimEnd()}\n\n[dev]\n${stringifyToml(doc.dev as Record<string, unknown>).trimEnd()}\n`;
}

export function tomlFileName(variant?: string): string {
  return variant ? APP_TOML_VARIANT(variant) : APP_TOML;
}

/** Where `app dev`/`deploy` keep local-only state (never committed). */
export function queekDir(dir: string): string {
  return join(resolve(dir), '.queek');
}

/**
 * `[[extensions.nav]]` — the app's own menu, shown under the app in the
 * dashboard sidebar. Same rules the API applies, checked here so a mistake fails on the developer's machine: at
 * most 10 items, label 1–40 characters, path a relative "/…" inside the
 * merchant page's path (no "//", "\\", "..", scheme or encoded variants).
 */
function checkNav(nav: unknown, pageUrl: unknown, fail: (message: string) => never): Array<{ label: string; path: string }> {
  if (!Array.isArray(nav)) throw fail('The extensions.nav section must be a list of [[extensions.nav]] tables.');
  if (nav.length > 10) throw fail('The extensions.nav list must not have more than 10 items.');
  if (typeof pageUrl !== 'string') throw fail('extensions.nav needs extensions.merchant_page_url (the menu lives inside the merchant page).');
  let prefix = '';
  try {
    prefix = new URL(pageUrl).pathname.replace(/\/+$/, '');
  } catch {
    throw fail('extensions.merchant_page_url must be a valid https URL.');
  }
  return (nav as unknown[]).map((item, index) => {
    const where = `extensions.nav[${index}]`;
    if (!isRecord(item)) throw fail(`The ${where} entry must be a table with label and path.`);
    for (const key of Object.keys(item)) {
      if (!['label', 'path'].includes(key)) throw fail(`The ${where}.${key} field is not allowed (label, path).`);
    }
    const label = item.label;
    if (typeof label !== 'string' || label.trim() === '' || charCount(label) > 40 || hasControlCharacter(label)) {
      throw fail(`The ${where}.label must be 1-40 characters.`);
    }
    const path = item.path;
    let decoded = typeof path === 'string' ? path : '';
    for (let round = 0; round < 5; round += 1) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      } catch {
        break;
      }
    }
    const bad =
      typeof path !== 'string' ||
      !decoded.startsWith('/') ||
      decoded.startsWith('//') ||
      decoded.includes('\\') ||
      hasControlCharacter(decoded) ||
      /(^|\/)\.\.(\/|$)/.test(decoded) ||
      /^[a-z][a-z0-9+.-]*:/i.test(decoded);
    if (bad) throw fail(`The ${where}.path must be a relative path starting with "/" (no "//", "\\", "..", scheme or encoded variants).`);
    const pathOnly = decoded.split(/[?#]/)[0] ?? '';
    if (prefix !== '' && pathOnly !== prefix && !pathOnly.startsWith(`${prefix}/`)) {
      throw fail(`The ${where}.path must stay inside the merchant page (${prefix}).`);
    }
    return { label: label.trim(), path };
  });
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
