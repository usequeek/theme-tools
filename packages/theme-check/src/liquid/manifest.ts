/**
 * A Liquid theme's manifest, read from its files (contract §1a.4): each `sections/<scope>--<id>.liquid` schema, plus
 * `config/settings_schema.json` (`theme_info`, `core_variants`). The result has the exact shape of a React theme's
 * `manifest.ts` (`variants[scope][]` with `fields` as a map), so the registry generator, the backend readers and the
 * editor take a Liquid theme without a change. Also the theme's meta for the adapter (`liquid-meta.json`): its
 * optional templates and the sections filled with the shopper's cart.
 *
 * Pure file reads (no TS execution, no renderer): the registry generator, the parity test and the storefront build use it,
 * and the G8 check service builds an uploaded theme's registry entry with it (the one reader: the storefront imports it
 * from this package).
 *
 * The keys the backend keeps on the theme's own row (tags, rank, categories, preview, variant_images) are emitted too
 * (`./row.ts`), read from the theme's own files, so a version carries everything its row needs.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VocabularyView } from '../utils/business-vocabulary.js';
import { readThemeConfig, themeRowKeys, type ThemeRowConfig } from './row.js';

// The image readers the registry's art keys come from: the one implementation, shared by everything that reads a demo store.
export { classifyRef, collectImageRefs, collectRefs, collectUnknownRefs, demoPages, foreignImageRefs, isOwnedImageRef, THEME_ASSET_PREFIX, variantImagesOf, type DemoPage, type DemoRef, type RefKind } from '../utils/theme-demo-images.js';

export interface LiquidSchemaSetting {
  id: string;
  type: string;
  of?: LiquidSchemaSetting[];
  [key: string]: unknown;
}

export interface LiquidSectionSchema {
  name: string;
  default?: boolean;
  purpose?: string;
  settings?: LiquidSchemaSetting[];
  cart?: boolean;
  [key: string]: unknown;
}

const SCHEMA = /{%-?\s*schema\s*-?%}([\s\S]*?){%-?\s*endschema\s*-?%}/;
const SECTION_FILE = /^([a-z0-9_]+)--([a-z0-9-]+)\.liquid$/;
/** Variant keys that follow `fields` in a manifest entry, in the order every React manifest writes them. */
const TAIL = ['editable', 'best_for', 'auto_pick', 'min_images', 'supports_overlay_header', 'requires_overlay_hero', 'shape'] as const;

/** `{% schema %}` JSON of a section source; throws on a schema that does not parse (theme-check reports it first). */
export function readSectionSchema(source: string, file: string): LiquidSectionSchema | null {
  const raw = SCHEMA.exec(source)?.[1];
  if (!raw) return null;
  try {
    return JSON.parse(raw) as LiquidSectionSchema;
  } catch (error) {
    throw new Error(`${file}: {% schema %} is not JSON (${(error as Error).message})`);
  }
}

/** An ordered settings array → today's `fields` map (`of` arrays recursively → maps), keys kept in declared order. */
export function fieldsOf(settings: LiquidSchemaSetting[] = []): Record<string, Record<string, unknown>> {
  return Object.fromEntries(settings.map(({ id, of, ...rest }) => [id, { ...rest, ...(of ? { of: fieldsOf(of) } : {}) }]));
}

/** One manifest variant from a section schema (or a `core_variants` entry): label, default, purpose, fields, tail keys. */
export function variantOf(id: string, schema: LiquidSectionSchema): Record<string, unknown> {
  const variant: Record<string, unknown> = { id, label: schema.name };
  if (schema.default !== undefined) variant.default = schema.default;
  if (schema.purpose !== undefined) variant.purpose = schema.purpose;
  variant.fields = fieldsOf(schema.settings);
  for (const key of TAIL) if (schema[key] !== undefined) variant[key] = schema[key];
  return variant;
}

export interface LiquidThemeFiles {
  slug: string;
  manifest: Record<string, unknown> & { variants: Record<string, Array<Record<string, unknown>>> };
  /** Optional page templates shipped (`templates/<name>.liquid`, names without the extension). */
  templates: string[];
  /** Standalone sections whose schema says `"cart": true` (filled with the shopper's cart after hydration, §1d.4). */
  cartSections: string[];
}

/** Whether a theme directory holds a Liquid build (contract §1a.1: `sections/` + `layout/theme.liquid`). */
export function isLiquidTheme(themeDir: string): boolean {
  return existsSync(join(themeDir, 'sections')) && existsSync(join(themeDir, 'layout', 'theme.liquid'));
}

export interface LiquidReadOptions {
  /** The theme config, when the folder holds `theme.config.ts` and no JSON twin (Queek's own repo themes). Default: `theme.config.json`. */
  config?: ThemeRowConfig | null;
  /** The business vocabulary the categories are derived from. Default: the bundled snapshot. */
  vocabulary?: VocabularyView;
}

/**
 * The manifest of a Liquid theme. Scopes and variants keep the order `theme_info` declares (`scope_order`,
 * `variant_order`: the registry and the editor list them in that order), then any others alphabetically. Core variants
 * (`core_variants`) sit in their scope like any other.
 */
export function readLiquidTheme(themeDir: string, slug: string, options: LiquidReadOptions = {}): LiquidThemeFiles {
  const settings = JSON.parse(readFileSync(join(themeDir, 'config', 'settings_schema.json'), 'utf8')) as Array<Record<string, unknown>>;
  const info = settings.find((entry) => entry.name === 'theme_info') ?? {};
  const core = (settings.find((entry) => entry.name === 'core_variants') ?? {}) as Record<string, unknown>;
  const scopeOrder = (info.scope_order as string[] | undefined) ?? [];
  const variantOrder = (info.variant_order as Record<string, string[]> | undefined) ?? {};
  const variants: Record<string, Array<Record<string, unknown>>> = {};
  const cartSections: string[] = [];

  for (const [scope, entries] of Object.entries(core)) {
    if (scope === 'name' || !Array.isArray(entries)) continue;
    for (const entry of entries as Array<LiquidSectionSchema & { id: string }>) (variants[scope] ??= []).push(variantOf(entry.id, entry));
  }
  for (const file of readdirSync(join(themeDir, 'sections')).filter((name) => name.endsWith('.liquid')).sort()) {
    const schema = readSectionSchema(readFileSync(join(themeDir, 'sections', file), 'utf8'), `sections/${file}`);
    const match = SECTION_FILE.exec(file);
    if (!match) {
      if (schema?.cart === true) cartSections.push(file.replace(/\.liquid$/, ''));
      continue;
    }
    if (!schema) throw new Error(`${slug}: sections/${file} has no {% schema %} (a variant section needs one, §1a.3)`);
    (variants[match[1]] ??= []).push(variantOf(match[2], schema));
  }
  const config = options.config === undefined ? readThemeConfig(themeDir) : options.config;
  const rank = (list: string[], key: string): number => (list.includes(key) ? list.indexOf(key) : list.length);
  for (const [scope, list] of Object.entries(variants)) {
    const wanted = variantOrder[scope] ?? [];
    list.sort((a, b) => rank(wanted, a.id as string) - rank(wanted, b.id as string) || String(a.id).localeCompare(String(b.id)));
  }
  const scoped = Object.fromEntries(Object.keys(variants).sort((a, b) => rank(scopeOrder, a) - rank(scopeOrder, b) || a.localeCompare(b)).map((scope) => [scope, variants[scope]]));

  const templates = existsSync(join(themeDir, 'templates'))
    ? readdirSync(join(themeDir, 'templates')).filter((file) => file.endsWith('.liquid')).map((file) => file.replace(/\.liquid$/, '')).sort()
    : [];
  // The variants a theme implements are the section files it ships (and the core variants it declares): the scopes and their ids, sorted.
  const implemented = Object.fromEntries(Object.keys(scoped).sort().map((scope) => [scope, scoped[scope].map((variant) => variant.id as string).sort()]));
  const manifest: LiquidThemeFiles['manifest'] = {
    name: info.theme_name as string,
    slug: (info.theme_slug as string) ?? slug,
    description: info.description as string,
    version: info.theme_version as string,
    variants: scoped,
    implemented_variants: implemented,
    ...(info.fields_contract ? { fields_contract: info.fields_contract } : {}),
    ...(info.features ? { features: info.features } : {}),
    ...(info.language_switcher ? { languageSwitcher: info.language_switcher } : {}),
    ...(info.market_switcher ? { marketSwitcher: info.market_switcher } : {}),
    ...(info.images ? { images: info.images } : {}),
    ...(info.tokens ? { tokens: info.tokens } : {}),
    ...(config ? themeRowKeys(themeDir, slug, config, options.vocabulary) : {}),
  };
  return { slug, manifest, templates, cartSections: cartSections.sort() };
}

/**
 * What the theme's client module needs (`liquid-meta.json`, imported by `liquid.ts`): the manifest's identity and the
 * flags VendorShell reads (`languageSwitcher`, `marketSwitcher`), the templates and the cart sections. The variants,
 * fields, tokens and images are the registry's (built from the files); shipping them to every shopper cost ~9 KB gz.
 */
export function liquidClientMeta(meta: LiquidThemeFiles): Omit<LiquidThemeFiles, 'manifest'> & { manifest: Record<string, unknown> } {
  const { name, slug, description, version, languageSwitcher, marketSwitcher } = meta.manifest;
  return {
    slug: meta.slug,
    manifest: { name, slug, description, version, ...(languageSwitcher ? { languageSwitcher } : {}), ...(marketSwitcher ? { marketSwitcher } : {}) },
    templates: meta.templates,
    cartSections: meta.cartSections,
  };
}
