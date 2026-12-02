import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll } from 'vitest';

export const LIQUID_FIXTURE = resolve(import.meta.dirname, 'fixtures/liquid-package');
const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A fresh folder that is removed when the test file ends. */
export function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'queek-liquid-'));
  made.push(dir);
  return dir;
}

/** A copy of the mini Liquid theme with files replaced (a string) or removed (null). */
export function miniTheme(overrides: Record<string, string | null> = {}): string {
  const dir = join(scratch(), 'mini');
  cpSync(LIQUID_FIXTURE, dir, { recursive: true });
  edit(dir, overrides);
  return dir;
}

export function edit(dir: string, overrides: Record<string, string | null>): void {
  for (const [path, content] of Object.entries(overrides)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}
