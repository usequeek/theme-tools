import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { miniTheme, scratch } from './liquid-package-helpers.js';

/** A save that lands while esbuild is still running: the hook runs when the build ends, after every file was read. */
const hooks: { afterBuild: (() => void) | null } = { afterBuild: null };
vi.mock('esbuild', async (original) => {
  const real = await original<typeof import('esbuild')>();
  return {
    ...real,
    build: (options: import('esbuild').BuildOptions) => real.build({
      ...options,
      plugins: [...(options.plugins ?? []), { name: 'save-during-build', setup: (context) => context.onEnd(() => hooks.afterBuild?.()) }],
    }),
  };
});

const { packageLiquidTheme } = await import('../src/lib/liquid-package.js');

describe('packageLiquidTheme, a file saved while the script is bundling', () => {
  it('records the bytes it bundled, so the next run sees the save and rebuilds', async () => {
    const theme = miniTheme();
    const greet = join(theme, 'assets', 'js', 'greet.js');
    const bundled = readFileSync(greet);
    hooks.afterBuild = () => writeFileSync(greet, "export const greet = (name) => 'saved during the build ' + name;\n");
    const outDir = join(scratch(), 'out');
    const first = await packageLiquidTheme({ themeDir: theme, outDir });
    hooks.afterBuild = null;

    expect(first.state.js?.inputs[greet]).toBe(createHash('sha256').update(bundled).digest('hex'));
    expect(readFileSync(join(outDir, 'assets', 'theme.js'), 'utf8')).toContain('hello ');
    const second = await packageLiquidTheme({ themeDir: theme, outDir, previous: first.state });
    expect(second.rebuilt.js).toBe(true);
    expect(readFileSync(join(outDir, 'assets', 'theme.js'), 'utf8')).toContain('saved during the build');
  });
});
