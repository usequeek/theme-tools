import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll } from 'vitest';
import { checkTheme } from '../src/run.js';
import { LIQUID_RULES } from '../src/rules/liquid.js';
import type { Finding } from '../src/types.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'liquid-theme');
const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

export const LIQUID_IDS = LIQUID_RULES.map((rule) => rule.id);

/** A copy of the clean fixture theme with files replaced (a string) or removed (null). The folder is named `demo`, the theme's slug. */
export function theme(overrides: Record<string, string | null> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'liquid-theme-'));
  made.push(root);
  const dir = join(root, 'demo');
  cpSync(FIXTURE, dir, { recursive: true });
  for (const [path, content] of Object.entries(overrides)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  return dir;
}

/** What Queek's own pipeline passes for its own themes; every other check is an outside theme's. */
export const FIRST_PARTY = { firstParty: true } as const;

/** The findings of one rule (or every `liquid/*` rule) on the fixture theme with the overrides applied (first-party unless `env` says otherwise). */
export async function check(overrides: Record<string, string | null> = {}, rule?: string, env: { firstParty?: boolean } = FIRST_PARTY): Promise<Finding[]> {
  const { findings } = await checkTheme(theme(overrides), { only: rule ? [rule] : LIQUID_IDS, env });
  return findings;
}

export const found = (findings: Finding[]): string[] => findings.map((finding) => finding.found);
export const errors = (findings: Finding[]): Finding[] => findings.filter((finding) => finding.severity === 'reject');
export const warnings = (findings: Finding[]): Finding[] => findings.filter((finding) => finding.severity === 'warn');

/** Rewrite every text file under `dir` with CRLF line endings, as a Windows checkout writes them. */
export function toCrlf(dir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) toCrlf(full);
    else writeFileSync(full, readFileSync(full, 'utf8').replace(/\r?\n/g, '\r\n'));
  }
}
