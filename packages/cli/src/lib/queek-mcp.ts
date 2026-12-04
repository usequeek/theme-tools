import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LoginNeededError, type FetchImpl } from './app-api.js';

/**
 * The merchant MCP, called from the terminal: the same tools an AI connector
 * sees, with the person's CLI session as the bearer. Tools are defined once,
 * in the MCP host; nothing here knows what any tool does.
 */

export const ENV_MCP_URL = 'QUEEK_MCP_URL';
export const DEFAULT_MCP_URL = 'https://mcp.usequeek.com/merchant/';
export const STORE_HEADER = 'X-Queek-Store';

export function mcpUrl(): string {
  const url = process.env[ENV_MCP_URL];
  return url !== undefined && url.trim() !== '' ? url.trim() : DEFAULT_MCP_URL;
}

export interface McpTokens {
  token: () => Promise<string>;
  refresh: () => Promise<string>;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface ToolOutcome {
  /** The tool's JSON (structured result, else the text parsed as JSON, else the raw text). */
  payload: unknown;
  /** True when the host flagged the call as a tool error. */
  isError: boolean;
}

export interface Confirmation {
  url: string | null;
  code: string | null;
}

export interface McpOptions {
  tokens: McpTokens;
  url?: string;
  /** The store p_id sent as `X-Queek-Store` on every request. */
  store?: string;
  clientVersion?: string;
  /** The scopes the session was granted (space-separated), for hints only. */
  scope?: string;
  fetchImpl?: FetchImpl;
}

type RawResult = { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown; isError?: boolean };

export class QueekMcp {
  private client: Client | null = null;
  private store: string | undefined;

  constructor(private readonly options: McpOptions) {
    this.store = options.store;
  }

  /** Whether the session was granted the developer scope (dev stores, apps, themes). */
  isDeveloper(): boolean {
    return (this.options.scope ?? '').split(/\s+/).includes('developer-cli');
  }

  setStore(store: string | undefined): void {
    this.store = store;
  }

  /** Bearer + store header on every request; one refresh-and-retry on 401. */
  private readonly authedFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const send = async (token: string): Promise<Response> => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${token}`);
      if (this.store !== undefined) headers.set(STORE_HEADER, this.store);
      return (this.options.fetchImpl ?? fetch)(String(input), { ...init, headers });
    };
    const first = await send(await this.options.tokens.token());
    if (first.status !== 401) return first;
    await first.body?.cancel().catch(() => undefined);
    return send(await this.options.tokens.refresh());
  };

  async connect(): Promise<void> {
    if (this.client) return;
    const client = new Client({ name: 'queek-cli', version: this.options.clientVersion ?? '0.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(this.options.url ?? mcpUrl()), { fetch: this.authedFetch as typeof fetch });
    try {
      await client.connect(transport);
    } catch (error) {
      throw this.explain(error);
    }
    this.client = client;
  }

  async listTools(): Promise<McpTool[]> {
    const client = this.need();
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined).catch((error: unknown) => { throw this.explain(error); });
      for (const tool of page.tools) tools.push({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema });
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  /** The server's rules for an AI (`instructions` from the initialize result), or null when it sent none. */
  getInstructions(): string | null {
    const text = this.need().getInstructions();
    return typeof text === 'string' && text.trim() !== '' ? text.trim() : null;
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    const raw = (await this.need().callTool({ name, arguments: args }).catch((error: unknown) => { throw this.explain(error); })) as RawResult;
    return { payload: payloadOf(raw), isError: raw.isError === true };
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    await client?.close().catch(() => undefined);
  }

  private need(): Client {
    if (!this.client) throw new Error('Not connected to Queek.');
    return this.client;
  }

  private explain(error: unknown): Error {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 401) return new LoginNeededError('Queek did not accept this session — run `queek auth login` again.');
    if (code === 403) return new Error('Queek refused this session for your stores. Run `queek auth login` again and approve access to your stores.');
    return error instanceof Error ? error : new Error(String(error));
  }
}

function payloadOf(raw: RawResult): unknown {
  const structured = raw.structuredContent;
  if (structured !== undefined && structured !== null) {
    const keys = typeof structured === 'object' ? Object.keys(structured) : [];
    // FastMCP wraps a non-object return as {result: …}.
    return keys.length === 1 && keys[0] === 'result' ? (structured as { result: unknown }).result : structured;
  }
  const text = (raw.content ?? []).filter((part) => part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** A sensitive write that waits for the person: `{requires_confirmation, confirm_url, pending:{code}}`. */
export function confirmationOf(payload: unknown): Confirmation | null {
  const record = asRecord(payload);
  if (!record || record.requires_confirmation !== true) return null;
  const pending = asRecord(record.pending);
  return {
    url: typeof record.confirm_url === 'string' ? record.confirm_url : null,
    code: typeof pending?.code === 'string' || typeof pending?.code === 'number' ? String(pending.code) : null,
  };
}

export interface Business {
  p_id: string;
  name: string;
  /** `live` or `dev`; `unknown` only while a host does not send `kind`. */
  kind: 'live' | 'dev' | 'unknown';
  /** How the person holds the store (`owner`, `team`, `assigned`, `referred`, `admin`); absent while a host does not send it. */
  access?: string;
  /** The grant's role label (e.g. `Admin`), only when the host sends one. */
  role?: string;
}

const MANAGED_ACCESS = new Set(['team', 'assigned', 'referred', 'admin']);

/** `--owned` keeps `owner`; `--managed` keeps every other way of holding a store. */
export const isOwned = (store: Business): boolean => store.access === 'owner';
export const isManaged = (store: Business): boolean => store.access !== undefined && MANAGED_ACCESS.has(store.access);

/** Short plain words for how a store is held; null while the host sends no `access`. A word this CLI does not know is shown as sent. */
export function accessLabel(store: Business): string | null {
  switch (store.access) {
    case undefined:
      return null;
    case 'owner':
      return 'owner';
    case 'team':
      return 'team';
    case 'assigned':
      return store.role ? `managed: ${store.role}` : 'assigned (Queek staff)';
    case 'referred':
      return store.role ? `managed: ${store.role}` : 'referred (partner)';
    case 'admin':
      return 'picked as Queek staff';
    default:
      return store.access;
  }
}

export interface BusinessPage {
  stores: Business[];
  hasMore: boolean;
}

/** One page of `list_my_businesses`: `{data: [{p_id, name, kind, access, …}], meta: {has_more}}`. */
export function businessesOf(payload: unknown): BusinessPage {
  const record = asRecord(payload);
  const rows = Array.isArray(record?.data) ? (record.data as unknown[]) : [];
  const stores: Business[] = [];
  for (const entry of rows) {
    const row = asRecord(entry);
    if (!row || (typeof row.p_id !== 'number' && typeof row.p_id !== 'string')) continue;
    const business: Business = {
      p_id: String(row.p_id),
      name: typeof row.name === 'string' ? row.name : String(row.p_id),
      kind: row.kind === 'live' || row.kind === 'dev' ? row.kind : 'unknown',
    };
    if (typeof row.access === 'string' && row.access !== '') business.access = row.access;
    if (typeof row.role === 'string' && row.role !== '') business.role = row.role;
    stores.push(business);
  }
  return { stores, hasMore: asRecord(record?.meta)?.has_more === true };
}

export const EXIT_NEEDS_APPROVAL = 3;
export const EXIT_NOT_APPROVED = 4;

export interface WaitClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realClock: WaitClock = { now: () => Date.now(), sleep: (ms) => new Promise((done) => setTimeout(done, ms)) };

export const CONFIRM_POLL_MS = 3000;
export const CONFIRM_MAX_MS = 10 * 60_000;

export interface ConfirmationResult {
  outcome: 'approved' | 'needs_more' | 'not_approved' | 'timed_out';
  /** The final `confirmation_status` result. */
  payload: unknown;
  /** `status` when the host sent one; the word to print for a refusal. */
  status: string | null;
}

/**
 * Poll `confirmation_status` until the person has pressed (or refused) the
 * link, for at most ten minutes. `pending` and `executing` keep waiting;
 * `confirmed` is done; `needs_more` means a further approval is required
 * (its link is in `next_confirm_url`); anything else is a refusal. The
 * original tool is never called again: a second call would open a second
 * approval for the same action.
 */
export async function waitForConfirmation(
  poll: () => Promise<ToolOutcome>,
  clock: WaitClock = realClock,
  intervalMs: number = CONFIRM_POLL_MS,
  maxMs: number = CONFIRM_MAX_MS,
): Promise<ConfirmationResult> {
  const deadline = clock.now() + maxMs;
  for (;;) {
    const result = await poll();
    const record = asRecord(result.payload);
    const status = typeof record?.status === 'string' ? record.status : null;
    if (result.isError || record?.ok === false) return { outcome: 'not_approved', payload: result.payload, status };
    if (status === 'confirmed') return { outcome: 'approved', payload: result.payload, status };
    if (status === 'needs_more') return { outcome: 'needs_more', payload: result.payload, status };
    if (status !== 'pending' && status !== 'executing') return { outcome: 'not_approved', payload: result.payload, status };
    if (clock.now() + intervalMs > deadline) return { outcome: 'timed_out', payload: result.payload, status };
    await clock.sleep(intervalMs);
  }
}

/** Tool names close to a mistyped one: substring either way, or within a small edit distance. Best first. */
export function nearMatches(wanted: string, names: string[], limit = 5): string[] {
  const query = wanted.trim().toLowerCase();
  const scored: Array<{ name: string; score: number }> = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    const distance = editDistance(query, lower);
    if (query !== '' && (lower.includes(query) || query.includes(lower))) scored.push({ name, score: 0 });
    else if (distance <= Math.max(2, Math.floor(query.length / 3))) scored.push({ name, score: distance });
  }
  return scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name)).slice(0, limit).map((entry) => entry.name);
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[b.length];
}
