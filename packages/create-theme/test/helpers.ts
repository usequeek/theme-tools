import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const FIXTURE_THEME = resolve(import.meta.dirname, '../../../fixtures/starter/theme');

/** A starter checkout as create downloads it: the skeleton theme, package.json, docs and the AI files. */
export function starterProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'create-theme-test-'));
  cpSync(FIXTURE_THEME, join(dir, 'theme'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'queek-starter', private: true }, null, 2)}\n`);
  for (const file of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) writeFileSync(join(dir, file), file === 'AGENTS.md' ? '# Building a Queek theme\n' : '@AGENTS.md\n');
  mkdirSync(join(dir, '.claude/skills/queek'), { recursive: true });
  writeFileSync(join(dir, '.claude/skills/queek/SKILL.md'), '---\nname: queek\n---\n');
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs/THEME.md'), '# Contract\n');
  return dir;
}

export const FIXTURE_LIQUID = resolve(import.meta.dirname, '../../../fixtures/starter-liquid');

/** The Liquid starter checkout as create downloads it: the skeleton theme at its root, beside the files that are not the theme's. */
export function liquidStarterProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'create-theme-liquid-'));
  cpSync(FIXTURE_LIQUID, dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'queek-starter', private: true, scripts: { check: 'queek theme check', package: 'queek theme package' } }, null, 2)}\n`);
  writeFileSync(join(dir, 'SECURITY.md'), '# Security Policy\n');
  writeFileSync(join(dir, 'README.md'), '# Starter\n\nThe skeleton is called bare here, and that is the starter\'s own word.\n');
  for (const file of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) writeFileSync(join(dir, file), file === 'AGENTS.md' ? '# Building a Queek theme\n' : '@AGENTS.md\n');
  mkdirSync(join(dir, '.claude/skills/queek'), { recursive: true });
  writeFileSync(join(dir, '.claude/skills/queek/SKILL.md'), '---\nname: queek\n---\n');
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs/THEME.md'), '# Contract\n\nA theme called bare.\n');
  return dir;
}
