import type { Rule } from '../types.js';
import { LIQUID_ASSET_RULES } from './liquid-assets.js';
import { hardcodedColourRule } from './liquid-colour.js';
import { LIQUID_FILE_RULES } from './liquid-files.js';
import { LIQUID_MARKUP_RULES } from './liquid-markup.js';

/**
 * The `liquid/*` rules: what a Liquid theme (`layout/`, `sections/`, `snippets/`, `templates/`, `assets/`) is checked
 * against. Every one is silent on a theme with no Liquid files, so React themes are unaffected.
 */
export const LIQUID_RULES: Rule[] = [...LIQUID_FILE_RULES, ...LIQUID_MARKUP_RULES, ...LIQUID_ASSET_RULES, hardcodedColourRule];

/** The rules that can report a warning: the only `liquid/*` ids a project config may name. */
export const LIQUID_WARNING_RULE_IDS: readonly string[] = [
  'liquid/schema-valid', 'liquid/island-known', 'liquid/js-boundary', 'liquid/page-kind-templates', 'liquid/logical-properties',
  'liquid/asset-size', 'liquid/cart-change-loop', 'liquid/nesting-depth', 'liquid/complexity', 'liquid/remote-asset', 'liquid/img-width-and-height',
  'liquid/full-bleed-image-intent', 'liquid/hardcoded-colour',
];

export { LIQUID_ASSET_RULES, LIQUID_FILE_RULES, LIQUID_MARKUP_RULES };
