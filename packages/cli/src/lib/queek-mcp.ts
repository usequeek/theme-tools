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
  fetchImpl?: FetchImpl;
}

type RawResult = { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown; isError?: boolean };

export class QueekMcp {
  private client: Client | null = null;
  private store: string | undefined;

  constructor(private readonly options: McpOptions) {
    this.store = options.store;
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

const asRecord = (value: unknown): Record<string, unknown> | null =>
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
  /** `live`, `dev`, or `unknown` when the host does not say. */
  kind: 'live' | 'dev' | 'unknown';
}

const kindOf = (row: Record<string, unknown>): Business['kind'] => {
  const word = [row.kind, row.type, row.mode, row.environment, row.status_kind].find((value) => typeof value === 'string');
  if (typeof word === 'string') {
    const lower = word.toLowerCase();
    if (lower.includes('dev') || lower.includes('test')) return 'dev';
    if (lower.includes('live')) return 'live';
  }
  if (row.is_dev_store === true || row.is_test === true || row.dev_store === true || row.test === true) return 'dev';
  if (row.is_live === true || row.live === true) return 'live';
  if (row.is_dev_store === false || row.is_test === false) return 'live';
  return 'unknown';
};

/** The stores out of a `list_my_businesses` result, whichever envelope the host wraps them in. */
export function businessesOf(payload: unknown): Business[] {
  const record = asRecord(payload);
  const rows = Array.isArray(payload)
    ? payload
    : [record?.businesses, record?.stores, record?.data, record?.items, record?.vendors].find((value) => Array.isArray(value)) ?? [];
  const stores: Business[] = [];
  for (const entry of rows as unknown[]) {
    const row = asRecord(entry);
    const id = row?.p_id ?? row?.id;
    if (!row || (typeof id !== 'string' && typeof id !== 'number')) continue;
    stores.push({ p_id: String(id), name: typeof row.name === 'string' ? row.name : String(id), kind: kindOf(row) });
  }
  return stores;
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

const PENDING_WORDS = new Set(['pending', 'awaiting', 'awaiting_confirmation', 'waiting', 'open', 'created', 'queued', 'processing', 'running', 'in_progress']);
const DONE_WORDS = new Set(['approved', 'confirmed', 'completed', 'complete', 'done', 'executed', 'succeeded', 'success']);

export interface ConfirmationResult {
  outcome: 'approved' | 'not_approved' | 'timed_out';
  payload: unknown;
}

/**
 * Poll `confirmation_status` until the person has pressed (or refused) the
 * link, for at most ten minutes. The original tool is never called again: a
 * second call would open a second approval for the same action.
 */
export async function waitForConfirmation(
  poll: () => Promise<ToolOutcome>,
  tick: () => void,
  clock: WaitClock = realClock,
  intervalMs: number = CONFIRM_POLL_MS,
  maxMs: number = CONFIRM_MAX_MS,
): Promise<ConfirmationResult> {
  const deadline = clock.now() + maxMs;
  let last: unknown = null;
  for (;;) {
    const result = await poll();
    last = result.payload;
    if (result.isError) return { outcome: 'not_approved', payload: last };
    const record = asRecord(last);
    const word = [record?.status, record?.state, record?.outcome, asRecord(record?.pending)?.status].find((value) => typeof value === 'string');
    const state = typeof word === 'string' ? word.toLowerCase() : null;
    if (record?.done === true || record?.completed === true || (state !== null && DONE_WORDS.has(state))) return { outcome: 'approved', payload: last };
    if (state !== null && !PENDING_WORDS.has(state)) return { outcome: 'not_approved', payload: last };
    if (clock.now() + intervalMs > deadline) return { outcome: 'timed_out', payload: last };
    tick();
    await clock.sleep(intervalMs);
  }
}
