import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkUploadedTheme, readLiquidTheme, rejects, type CheckResult, type Finding } from '@usequeek/theme-check';
import { isLiquidProject, packageLiquidTheme, type LiquidPackage, type LiquidPackageOptions } from './liquid-package.js';

/**
 * The theme folder when `path` is a Liquid theme project, else null: a React theme, or a repo theme that carries a Liquid
 * build beside its `manifest.ts`, keeps the repo-mode check on its source.
 */
export function liquidProjectDir(path: string): string | null {
  const dir = resolve(path);
  return isLiquidProject(dir) && !existsSync(join(dir, 'manifest.ts')) ? dir : null;
}

/**
 * The service reads the theme's registry entry once the rules pass (`readLiquidTheme`), and rejects the upload when that
 * fails. The same read, as a finding with the service's reason.
 */
export function registryFinding(dir: string, slug: string): Finding | null {
  try {
    readLiquidTheme(dir, slug);
    return null;
  } catch (error) {
    return {
      rule: 'upload/registry',
      severity: 'reject',
      theme: slug,
      found: `the theme's settings could not be read: ${(error as Error).message}`,
      fix: 'Fix the file the message names; Queek reads every section schema and config/settings_schema.json when you upload.',
    };
  }
}

/**
 * Packages the theme and runs, on the packaged tree (never the source), what Queek's check service runs on an upload:
 * `checkUploadedTheme` as an outside theme with the files named from the theme's root, the bundled vocabulary and no
 * project config, then, when no rule rejects, the registry read (`registryFinding`).
 *
 * Not the same as the service in three ways, so a pass here is not a promise:
 * - the service also rejects an upload whose `theme.config.json` slug or version differs from the record the backend holds
 *   for that upload; the CLI cannot know that record;
 * - the service pins one `@usequeek/theme-check` version and this CLI uses its own dependency, so a rule added or changed in
 *   between can answer differently;
 * - a theme Queek marks first-party is exempt from the browser-script ban on the service; here every theme is an outside one.
 */
export async function packageAndCheck(options: LiquidPackageOptions): Promise<{ packaged: LiquidPackage; result: CheckResult }> {
  const packaged = await packageLiquidTheme(options);
  const checked = await checkUploadedTheme(packaged.dir, { env: { root: '' } });
  const problem = rejects(checked.findings).length === 0 ? registryFinding(packaged.dir, packaged.slug) : null;
  const result = problem ? { ...checked, findings: [...checked.findings, problem] } : checked;
  return { packaged, result };
}
