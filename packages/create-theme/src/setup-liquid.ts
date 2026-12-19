import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SKELETON, renameTheme } from './rename.js';
import { THEME_DESCRIPTION, TEMPLATE_DESCRIPTION, keepAssistants, seedSkeletonStore, writeDemoStores, type Answers } from './setup.js';

/** The version a new theme starts at, in `theme.config.json` and `config/settings_schema.json` alike. */
export const STARTING_VERSION = '0.1.0';

/** The skeleton's theme paths: the project is the theme's root, and beside them sit files that are not the theme's (README, `docs/`, AI files). */
export const LIQUID_THEME_PATHS = ['layout', 'templates', 'sections', 'snippets', 'assets', 'config', 'locales', 'fonts', 'demo.json', 'demos', 'theme.config.json'] as const;

/** Whether the project holds the Liquid starter: its theme config is JSON and its layout is a Liquid file. */
export function isLiquidStarter(projectDir: string): boolean {
  return existsSync(join(projectDir, 'theme.config.json')) && existsSync(join(projectDir, 'layout/theme.liquid'));
}

/**
 * `theme.config.json`, the theme's identity and its templates and designs (docs/THEME.md#templates), from the answers.
 * Its `description` and each template's start with the text the check rejects, so none ships by accident.
 */
export function themeConfigJson(answers: Answers): Record<string, unknown> {
  const [primary, ...others] = answers.templates;
  return {
    name: answers.name,
    slug: answers.slug,
    author: '',
    description: THEME_DESCRIPTION,
    version: STARTING_VERSION,
    tags: answers.tags,
    categories: answers.categories,
    rank: 0,
    default_demo: { template: primary.template, label: primary.label, for: primary.for, description: TEMPLATE_DESCRIPTION },
    demos: others.map((plan) => ({ id: plan.id, template: plan.template, label: plan.label, for: plan.for, description: TEMPLATE_DESCRIPTION })),
  };
}

/** `config/settings_schema.json` with the theme's version and description as `theme.config.json` has them, so the two files agree from the first commit. */
function alignSettingsSchema(projectDir: string): void {
  const path = join(projectDir, 'config/settings_schema.json');
  const schema = JSON.parse(readFileSync(path, 'utf8')) as Array<Record<string, unknown>>;
  for (const entry of schema) {
    if (entry.name === 'theme_info') Object.assign(entry, { theme_version: STARTING_VERSION, description: THEME_DESCRIPTION });
  }
  writeFileSync(path, `${JSON.stringify(schema, null, 2)}\n`);
}

/** Turn a downloaded Liquid starter into the developer's theme. Pure file work: no network, no install. */
export function setupLiquidTheme(projectDir: string, answers: Answers): void {
  seedSkeletonStore(projectDir);
  renameTheme(projectDir, SKELETON, { slug: answers.slug, prefix: answers.prefix, name: answers.name }, LIQUID_THEME_PATHS);
  writeFileSync(join(projectDir, 'theme.config.json'), `${JSON.stringify(themeConfigJson(answers), null, 2)}\n`);
  alignSettingsSchema(projectDir);
  writeDemoStores(projectDir, answers);
  // The skeleton's screenshot (and the record of where it was uploaded) is the skeleton's: the developer captures their own.
  for (const file of ['theme.jpg', 'theme.png', 'screenshots.json']) rmSync(join(projectDir, file), { force: true });
  // The starter repository's own security policy is about the starter, not the developer's theme.
  rmSync(join(projectDir, 'SECURITY.md'), { force: true });
  keepAssistants(projectDir, answers.ai);
  const manifest = join(projectDir, 'package.json');
  if (existsSync(manifest)) {
    const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, unknown>;
    writeFileSync(manifest, `${JSON.stringify({ ...pkg, name: answers.slug }, null, 2)}\n`);
  }
}
