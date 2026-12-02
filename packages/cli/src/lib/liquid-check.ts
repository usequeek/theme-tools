import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkUploadedTheme, type CheckResult } from '@usequeek/theme-check';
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
 * Packages the theme and runs the check Queek's check service runs on an upload: `checkUploadedTheme` on the packaged
 * tree (never the source: the verdict is about what would be uploaded), as an outside theme, the files named from the
 * theme's root as the service names them, the bundled vocabulary, no project config. The service's verdict is the gate;
 * this one is the same rules on the same files, so it only differs for a theme Queek marks first-party.
 */
export async function packageAndCheck(options: LiquidPackageOptions): Promise<{ packaged: LiquidPackage; result: CheckResult }> {
  const packaged = await packageLiquidTheme(options);
  const result = await checkUploadedTheme(packaged.dir, { env: { root: '' } });
  return { packaged, result };
}
