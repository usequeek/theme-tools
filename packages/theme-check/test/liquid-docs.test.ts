import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIQUID_RULES } from '../src/rules/liquid.js';
import { UPLOAD_RULES } from '../src/run.js';
import { LIQUID_DOCS } from '../src/liquid/source.js';

const README = readFileSync(resolve(import.meta.dirname, '../README.md'), 'utf8');

describe('the README documents the liquid rules', () => {
  it('has a table row and a heading for every rule, and none for a rule that does not exist', () => {
    const ids = LIQUID_RULES.map((rule) => rule.id);
    for (const id of ids) {
      expect(README, `table row for ${id}`).toContain(`| \`${id}\` |`);
      expect(README, `heading for ${id}`).toContain(`\n### \`${id}\`\n`);
    }
    const documented = [...README.matchAll(/^### `(liquid\/[a-z-]+)`$/gm)].map((match) => match[1]);
    expect(documented.sort()).toEqual([...ids].sort());
  });

  it('has a heading for every upload-only rule', () => {
    const ids = UPLOAD_RULES.map((rule) => rule.id).filter((id) => id.startsWith('upload/'));
    expect(ids).toEqual(['upload/files']);
    const documented = [...README.matchAll(/^### `(upload\/[a-z-]+)`$/gm)].map((match) => match[1]);
    expect(documented).toEqual(ids);
  });

  it('links each finding to the heading the README has', () => {
    expect(LIQUID_DOCS).toBe('https://github.com/usequeek/theme-tools/blob/main/packages/theme-check/README.md');
    expect(README).toContain('## Liquid rules');
  });
});
