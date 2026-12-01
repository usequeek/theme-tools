import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir } from './app-auth.js';

/**
 * The store `queek call` and `queek tools` act on when `--store` is not given:
 * one small file next to the session. It holds a p_id and a name for display,
 * never a credential, and never decides access (the server checks the person
 * against the store on every call).
 */
export interface DefaultStore {
  p_id: string;
  name: string | null;
}

function configFile(): string {
  return join(configDir(), 'config.json');
}

function readConfig(): Record<string, unknown> {
  const file = configFile();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function readDefaultStore(): DefaultStore | null {
  const config = readConfig();
  const raw = config.store;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const p_id = String(raw).trim();
  if (p_id === '') return null;
  return { p_id, name: typeof config.store_name === 'string' && config.store_name !== '' ? config.store_name : null };
}

export function writeDefaultStore(store: DefaultStore): void {
  const file = configFile();
  mkdirSync(configDir(), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...readConfig(), store: store.p_id, store_name: store.name }, null, 2)}\n`);
  chmodSync(file, 0o600);
}
