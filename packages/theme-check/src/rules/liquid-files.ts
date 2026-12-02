import type { Finding, Rule, ThemeContext } from '../types.js';
import { closestRuleId } from '../utils/closest-id.js';
import {
  ALTERNATE_SUFFIX, ALTERNATE_SUFFIX_MAX, ALTERNATE_TEMPLATE_TYPES, BEST_FOR, BUILDER_PAGE_KINDS, CORE_VARIANTS, EDITABLE_PATHS,
  FIELD_ID, FIELD_TYPE_ALIASES, FIELD_TYPES, FRAMEWORK_SECTION_TYPES, POLICY_PAGE_KINDS, REQUIRED_STANDALONE_SECTIONS, SECTION_SCOPES,
  SHAPE_SCOPES, STANDALONE_SECTIONS, TEMPLATES,
} from '../liquid/registry.js';
import { liquidFileRule } from '../liquid/file-rule.js';
import { at, lineOf, liquidTheme, reaches, themeSlug, walkFile, type LiquidFile, type Node } from '../liquid/source.js';

const SECTION_FILE = /^([a-z0-9_]+)--([a-z0-9-]+)$/;

/** The `{% schema %}` blocks of a section file. */
function schemasOf(file: LiquidFile): Node[] {
  const blocks: Node[] = [];
  walkFile(file, (node) => {
    if (node.type === 'LiquidRawTag' && node.name === 'schema') blocks.push(node);
  });
  return blocks;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const noun = (value: unknown): string => (Array.isArray(value) ? 'a list' : value === null ? 'null' : typeof value === 'object' ? 'an object' : `a ${typeof value}`);

const SCHEMA_KEYS = ['name', 'default', 'purpose', 'settings', 'editable', 'best_for', 'auto_pick', 'min_images', 'supports_overlay_header', 'requires_overlay_hero', 'shape', 'cart'];
const SETTING_KEYS = ['id', 'type', 'note', 'default', 'required', 'options', 'of'];

type Report = (found: string, fix: string, severity?: 'reject' | 'warn') => void;

function checkSettings(settings: unknown, report: Report, owner: string): void {
  if (settings === undefined) return;
  if (!Array.isArray(settings)) {
    report(`${owner}: \`settings\` must be a list, not ${noun(settings)}`, 'Write `"settings": [ { "id": "title", "type": "string" } ]`.');
    return;
  }
  const seen = new Set<string>();
  settings.forEach((setting, index) => {
    const label = isObject(setting) && typeof setting.id === 'string' ? `${owner}: setting \`${setting.id}\`` : `${owner}: setting #${index + 1}`;
    if (!isObject(setting)) {
      report(`${label} must be an object`, 'Write `{ "id": "title", "type": "string" }`.');
      return;
    }
    for (const key of Object.keys(setting)) {
      if (!SETTING_KEYS.includes(key)) report(`${label} has an unknown key \`${key}\`, which Queek ignores`, `The keys are ${SETTING_KEYS.join(', ')}.`);
    }
    if (typeof setting.id !== 'string' || !FIELD_ID.test(setting.id)) {
      report(`${label} needs an \`id\` in lowercase letters, digits and underscores`, 'Rename it: `cta_label`.');
    } else if (seen.has(setting.id)) {
      report(`${label} is declared twice`, 'Give each setting its own id.');
    } else seen.add(setting.id);

    const type = setting.type;
    if (typeof type !== 'string') {
      report(`${label} has no \`type\`: image fields are resolved and links are checked by type`, `Add one of ${[...FIELD_TYPES].join(', ')}.`);
      return;
    }
    const alias = FIELD_TYPE_ALIASES[type];
    if (alias) {
      report(`${label} uses the type \`${type}\`, which the kit does not list; the editor reads it as \`${alias}\``, `Use \`${alias}\`.`, 'warn');
    } else if (!FIELD_TYPES.has(type)) {
      report(`${label} has the unknown type \`${type}\``, `Did you mean \`${closestRuleId(type, FIELD_TYPES)}\`? The types are ${[...FIELD_TYPES].join(', ')}.`);
      return;
    }
    const resolved = alias ?? type;
    if (resolved === 'enum') {
      const options = setting.options;
      if (!Array.isArray(options) || options.length === 0 || options.some((option) => typeof option !== 'string' || option === '')) {
        report(`${label} is an \`enum\` without a list of option strings`, 'Add `"options": ["inline", "overlay"]`.');
      } else if (setting.default !== undefined && !options.includes(setting.default)) {
        report(`${label}'s default \`${String(setting.default)}\` is not one of its options`, `Use one of ${options.join(', ')}.`);
      }
    } else if (setting.options !== undefined) {
      report(`${label} has \`options\` but is not an \`enum\``, 'Remove `options`, or make the type `enum`.');
    }
    if (setting.of !== undefined) {
      if (resolved !== 'object' && resolved !== 'object[]') report(`${label} has \`of\` but is not an \`object\` or \`object[]\``, 'Remove `of`.');
      else checkSettings(setting.of, report, label);
    }
    if (setting.default !== undefined && resolved !== 'enum') {
      const wanted = resolved === 'boolean' ? 'boolean' : resolved === 'int' || resolved === 'number' ? 'number' : ['string', 'text', 'markdown', 'url', 'image', 'video', 'color'].includes(resolved) ? 'string' : null;
      if (wanted && typeof setting.default !== wanted) report(`${label}'s default must be a ${wanted} for the type \`${resolved}\``, 'Fix the default.');
      if (resolved === 'int' && typeof setting.default === 'number' && !Number.isInteger(setting.default)) report(`${label}'s default must be a whole number`, 'Fix the default.');
    }
    if (setting.required !== undefined && typeof setting.required !== 'boolean') report(`${label}'s \`required\` must be true or false`, 'Fix `required`.');
    if (setting.note !== undefined && typeof setting.note !== 'string') report(`${label}'s \`note\` must be a string`, 'Fix `note`.');
  });
}

/** Everything a section schema (or a `core_variants` entry) may say. */
function checkSchema(schema: unknown, report: Report, scope: string | null, owner: string): void {
  if (!isObject(schema)) {
    report(`${owner}: the schema must be a JSON object, not ${noun(schema)}`, 'Write `{ "name": "…", "settings": [ … ] }`.');
    return;
  }
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYS.includes(key) && !(owner.startsWith('core_variants') && key === 'id')) {
      const near = closestRuleId(key, SCHEMA_KEYS);
      report(`${owner}: unknown key \`${key}\`, which Queek ignores`, `Did you mean \`${near}\`? The keys are ${SCHEMA_KEYS.join(', ')}.`);
    }
  }
  if (typeof schema.name !== 'string' || schema.name.trim() === '') report(`${owner}: \`name\` is missing; it is the variant's label in the editor`, 'Add `"name": "Editorial Grid"`.');
  for (const key of ['default', 'auto_pick', 'supports_overlay_header', 'requires_overlay_hero', 'cart'] as const) {
    if (schema[key] !== undefined && typeof schema[key] !== 'boolean') report(`${owner}: \`${key}\` must be true or false`, `Fix \`${key}\`.`);
  }
  if (schema.purpose !== undefined && typeof schema.purpose !== 'string') report(`${owner}: \`purpose\` must be a string`, 'Fix `purpose`.');
  if (schema.min_images !== undefined && (!Number.isInteger(schema.min_images) || (schema.min_images as number) < 1)) report(`${owner}: \`min_images\` must be a whole number of at least 1`, 'Fix `min_images`.');
  if (schema.editable !== undefined) {
    if (!Array.isArray(schema.editable)) report(`${owner}: \`editable\` must be a list`, 'Write `"editable": ["type", "space.density"]`.');
    else {
      for (const path of schema.editable) {
        if (typeof path !== 'string' || !EDITABLE_PATHS.has(path)) {
          report(`${owner}: \`editable\` names \`${String(path)}\`, which is not a design token the editor can change`, `Use ${[...EDITABLE_PATHS].join(', ')}.`);
        }
      }
    }
  }
  if (schema.best_for !== undefined) {
    if (!Array.isArray(schema.best_for)) report(`${owner}: \`best_for\` must be a list`, 'Write `"best_for": ["product"]`.');
    else {
      for (const bucket of schema.best_for) {
        if (typeof bucket !== 'string' || !BEST_FOR.has(bucket.replace(/_/g, '-'))) report(`${owner}: \`best_for\` names \`${String(bucket)}\`, which is not a business bucket`, `Use ${[...BEST_FOR].join(', ')}.`);
      }
    }
  }
  if (schema.shape !== undefined) {
    if (typeof schema.shape !== 'string') report(`${owner}: \`shape\` must be a string`, 'Write `"shape": "grid"`.');
    else if (scope && !SHAPE_SCOPES.has(scope)) report(`${owner}: \`shape\` only applies to products, categories and gallery sections`, 'Remove `shape`.');
  }
  checkSettings(schema.settings, report, owner);
}

function sectionScope(file: LiquidFile): string | null {
  const match = SECTION_FILE.exec(file.name);
  return match && SECTION_SCOPES.has(match[1] ?? '') ? (match[1] ?? null) : null;
}

export const schemaValidRule: Rule = {
  id: 'liquid/schema-valid',
  summary: 'every section has one valid {% schema %}, and config/settings_schema.json declares theme_info and core_variants',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    if (!theme.present) return [];
    const findings: Finding[] = [];
    const defaults = new Map<string, string[]>();
    const note = (scope: string, owner: string, schema: unknown): void => {
      if (isObject(schema) && schema.default === true) defaults.set(scope, [...(defaults.get(scope) ?? []), owner]);
    };

    for (const file of theme.files.filter((candidate) => candidate.dir === 'sections' && candidate.ast)) {
      const scope = sectionScope(file);
      const blocks = schemasOf(file);
      const report = (found: string, fix: string, severity: 'reject' | 'warn' = 'reject'): void => {
        findings.push(at(context, 'liquid/schema-valid', severity, file.path, blocks[0] ? lineOf(file.source, blocks[0].position?.start ?? 0) : null, found, fix));
      };
      if (blocks.length === 0) {
        if (scope) report('the section has no `{% schema %}`; a variant needs one to be listed in the editor', 'Add `{% schema %}{ "name": "…", "settings": [ … ] }{% endschema %}` at the end of the file.');
        continue;
      }
      if (blocks.length > 1) report('the section has more than one `{% schema %}`', 'Keep one.');
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(blocks[0]?.body?.value ?? ''));
      } catch (error) {
        report(`the \`{% schema %}\` is not valid JSON (${(error as Error).message})`, 'Fix the JSON: double quotes, no trailing commas, no comments.');
        continue;
      }
      checkSchema(parsed, report, scope, 'the schema');
      if (scope) note(scope, file.path, parsed);
    }

    const settingsFile = 'config/settings_schema.json';
    const raw = context.read(settingsFile);
    if (raw === null) {
      findings.push(at(context, 'liquid/schema-valid', 'reject', settingsFile, null, 'the theme has Liquid files but no `config/settings_schema.json`', 'Add it: `[ { "name": "theme_info", "theme_name": "…", "theme_slug": "…", "theme_version": "1.0.0" } ]`.'));
    } else {
      const report = (found: string, fix: string, severity: 'reject' | 'warn' = 'reject'): void => {
        findings.push(at(context, 'liquid/schema-valid', severity, settingsFile, null, found, fix));
      };
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        report(`the file is not valid JSON (${(error as Error).message})`, 'Fix the JSON.');
        return findings;
      }
      if (!Array.isArray(parsed)) {
        report(`the file must be a list of entries, not ${noun(parsed)}`, 'Write `[ { "name": "theme_info", … } ]`.');
        return findings;
      }
      const info = parsed.find((entry) => isObject(entry) && entry.name === 'theme_info');
      if (!isObject(info)) {
        report('there is no `theme_info` entry', 'Add `{ "name": "theme_info", "theme_name": "…", "theme_slug": "…", "theme_version": "1.0.0" }`.');
      } else {
        for (const key of ['theme_name', 'theme_slug', 'theme_version']) {
          if (typeof info[key] !== 'string' || info[key] === '') report(`\`theme_info.${key}\` is missing`, `Add \`${key}\`.`);
        }
        if (typeof info.theme_slug === 'string' && info.theme_slug !== context.slug && context.themeConfig !== null) {
          report(`\`theme_info.theme_slug\` is "${info.theme_slug}" but the theme's slug is "${context.slug}"`, 'Make them the same.');
        }
      }
      const core = parsed.find((entry) => isObject(entry) && entry.name === 'core_variants');
      if (isObject(core)) {
        for (const [scope, entries] of Object.entries(core)) {
          if (scope === 'name') continue;
          const allowed = CORE_VARIANTS[scope];
          if (!allowed || !Array.isArray(entries)) {
            report(`\`core_variants.${scope}\` is not a scope Queek renders variants for itself`, `Only ${Object.entries(CORE_VARIANTS).map(([name, ids]) => `${name} (${ids.join(', ')})`).join(' and ')} belong here.`);
            continue;
          }
          for (const entry of entries) {
            const id = isObject(entry) ? entry.id : undefined;
            if (typeof id !== 'string' || !allowed.includes(id)) {
              report(`\`core_variants.${scope}\` declares \`${String(id)}\`, which Queek does not render`, `Declare only ${allowed.join(', ')}; any other variant is a section file.`);
              continue;
            }
            checkSchema(entry, report, scope, `core_variants.${scope}.${id}`);
            note(scope, `core_variants.${scope}.${id}`, entry);
          }
        }
      }
    }

    for (const [scope, owners] of defaults) {
      if (owners.length > 1) {
        findings.push(at(context, 'liquid/schema-valid', 'reject', owners[1] ?? settingsFile, null, `${owners.length} ${scope} variants are marked \`"default": true\` (${owners.join(', ')}); a scope has one default`, 'Keep `"default": true` on one.'));
      }
    }
    return findings;
  },
};

export const noFrameworkSectionRule = liquidFileRule(
  'liquid/no-framework-section',
  'no section file for a block type or variant Queek renders itself',
  (context, file) => {
    const match = file.dir === 'sections' ? SECTION_FILE.exec(file.name) : null;
    if (!match) return [];
    const [, scope = '', variant = ''] = match;
    if (FRAMEWORK_SECTION_TYPES.has(scope)) {
      return [at(context, 'liquid/no-framework-section', 'reject', file.path, null, `\`${scope}\` blocks are drawn by Queek on every theme, so this file would never be used`, `Delete the file. Style the block with \`.theme-${themeSlug(context)} .core-block-${scope.replace(/_/g, '-')}\`.`)];
    }
    if (CORE_VARIANTS[scope]?.includes(variant)) {
      return [at(context, 'liquid/no-framework-section', 'reject', file.path, null, `\`${scope}/${variant}\` is a variant Queek renders itself, so this file would never be used`, `Delete the file and declare the variant under \`core_variants.${scope}\` in \`config/settings_schema.json\` if the theme wants it listed.`)];
    }
    return [];
  },
  false,
);

export const fileNameRule: Rule = {
  id: 'liquid/file-name',
  summary: 'sections are <type>--<variant>.liquid, templates are the page types Queek knows, and the required cart files exist',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    if (!theme.present) return [];
    const findings: Finding[] = [];
    for (const file of theme.files) {
      if (file.dir === 'sections') {
        const match = SECTION_FILE.exec(file.name);
        if (match) {
          const scope = match[1] ?? '';
          if (!SECTION_SCOPES.has(scope) && !FRAMEWORK_SECTION_TYPES.has(scope)) {
            findings.push(at(context, 'liquid/file-name', 'reject', file.path, null, `\`${scope}\` is not a section type, so no page ever uses this file`, `Name it \`<type>--<variant>.liquid\` with a type of ${[...SECTION_SCOPES].join(', ')}.`));
          }
        } else if (!STANDALONE_SECTIONS.has(file.name)) {
          findings.push(at(context, 'liquid/file-name', 'reject', file.path, null, 'the name is not `<type>--<variant>.liquid` (lowercase, digits, hyphens) or one of the standalone sections, so no page ever uses this file', `Name it like \`products--grid.liquid\`. The standalone sections are ${[...STANDALONE_SECTIONS].join(', ')}.`));
        }
      }
      if (file.dir === 'templates') {
        const [type = '', ...rest] = file.name.split('.');
        const suffix = rest.join('.');
        const known = suffix === '' ? TEMPLATES.has(type) : ALTERNATE_TEMPLATE_TYPES.has(type) || type === 'metaobject';
        if (!known) {
          findings.push(at(context, 'liquid/file-name', 'reject', file.path, null, `\`templates/${file.name}.liquid\` is not a template Queek renders`, `The templates are ${[...TEMPLATES].join(', ')}, with \`<suffix>\` alternates for ${[...ALTERNATE_TEMPLATE_TYPES].join(', ')}.`));
        }
      }
    }
    for (const name of REQUIRED_STANDALONE_SECTIONS) {
      if (!theme.byPath.has(`sections/${name}.liquid`)) findings.push(at(context, 'liquid/file-name', 'reject', `sections/${name}.liquid`, null, `\`sections/${name}.liquid\` is missing; every theme draws its own cart drawer, cart lines and search`, `Add \`sections/${name}.liquid\`.`));
    }
    if (!theme.byPath.has('templates/cart.liquid')) findings.push(at(context, 'liquid/file-name', 'reject', 'templates/cart.liquid', null, '`templates/cart.liquid` is missing; the cart page is the theme\'s', 'Add `templates/cart.liquid`.'));
    return findings;
  },
};

/** A template named `<type>.<suffix>` for a type that takes alternates; null for any other file. */
function alternateOf(file: LiquidFile): { type: string; suffix: string } | null {
  if (file.dir !== 'templates') return null;
  const [type = '', ...rest] = file.name.split('.');
  return rest.length > 0 && ALTERNATE_TEMPLATE_TYPES.has(type) ? { type, suffix: rest.join('.') } : null;
}

const alternates = (context: ThemeContext): Array<{ file: LiquidFile; type: string; suffix: string }> => liquidTheme(context).files
  .flatMap((file) => {
    const alternate = alternateOf(file);
    return alternate ? [{ file, ...alternate }] : [];
  });

export const reservedPageTemplatesRule = liquidFileRule(
  'liquid/reserved-page-templates',
  'no page.returns, page.shipping, page.privacy or page.terms template: those values mean store policies',
  (context, file) => {
    const alternate = alternateOf(file);
    return alternate?.type === 'page' && POLICY_PAGE_KINDS.has(alternate.suffix)
      ? [at(context, 'liquid/reserved-page-templates', 'reject', file.path, null, `\`page.${alternate.suffix}\` would be chosen for every store policy page, because \`${alternate.suffix}\` is the value those pages carry`, 'Rename the template, for example `page.policy-long.liquid`.')]
      : [];
  },
  false,
);

export const pageKindTemplatesRule = liquidFileRule(
  'liquid/page-kind-templates',
  'a page.about, page.contact, page.faq or page.landing template styles every page of that kind, builders\' pages included',
  (context, file) => {
    const alternate = alternateOf(file);
    return alternate?.type === 'page' && BUILDER_PAGE_KINDS.has(alternate.suffix)
      ? [at(context, 'liquid/page-kind-templates', 'warn', file.path, null, `\`page.${alternate.suffix}\` styles every page whose kind is \`${alternate.suffix}\`, including the ones a merchant's AI assistant builds`, 'That is the point of a kind template; keep it if you mean it, or rename it to a style name such as `page.about-long.liquid`.')]
      : [];
  },
  false,
);

export const alternateTemplateNameRule: Rule = {
  id: 'liquid/alternate-template-name',
  summary: 'alternate templates are <type>.<suffix>.liquid with a lowercase kebab suffix of at most 40 characters, and a product alternate places product-metafields',
  kind: 'static',
  scope: 'theme',
  run(context) {
    const theme = liquidTheme(context);
    const findings: Finding[] = [];
    for (const { file, type, suffix } of alternates(context)) {
      if (!ALTERNATE_SUFFIX.test(suffix) || suffix.length > ALTERNATE_SUFFIX_MAX) {
        findings.push(at(context, 'liquid/alternate-template-name', 'reject', file.path, null, `the suffix \`${suffix}\` must be lowercase words joined by hyphens, at most ${ALTERNATE_SUFFIX_MAX} characters`, `Rename it, for example \`${type}.${suffix.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, ALTERNATE_SUFFIX_MAX)}.liquid\`.`));
      }
      if (type === 'product' && file.ast && !reaches(theme, file, hasProductMetafields)) {
        findings.push(at(context, 'liquid/alternate-template-name', 'reject', file.path, null, 'a product template must place the merchant\'s product fields, and this one does not', "Add `{% island 'product-metafields', product: product.p_id %}` (here or in a snippet it renders)."));
      }
    }
    return findings;
  },
};

const hasProductMetafields = (file: LiquidFile): boolean => {
  let found = false;
  walkFile(file, (node) => {
    if (node.type === 'LiquidTag' && node.name === 'island' && typeof node.markup === 'string' && /^\s*['"]product-metafields['"]/.test(node.markup)) found = true;
  });
  return found;
};

export const LIQUID_FILE_RULES: Rule[] = [
  schemaValidRule, fileNameRule, noFrameworkSectionRule, reservedPageTemplatesRule, pageKindTemplatesRule, alternateTemplateNameRule,
];
