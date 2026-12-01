import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeveloperApi, type FetchImpl } from '../src/lib/app-api.js';
import { LOGIN_SCOPE } from '../src/lib/app-auth.js';
import { canOpenBrowser } from '../src/lib/app-session.js';
import { chooseStore, runCall } from '../src/lib/mcp-command.js';
import { businessesOf, confirmationOf, QueekMcp, STORE_HEADER, type WaitClock } from '../src/lib/queek-mcp.js';
import { readDefaultStore, writeDefaultStore } from '../src/lib/store-config.js';

type Handler = (args: Record<string, unknown>, headers: IncomingHttpHeaders) => unknown;

/** A real MCP host on loopback: stateless streamable HTTP, tools answered by `handlers`. */
const state = {
  handlers: {} as Record<string, Handler>,
  seen: [] as Array<{ method: string; tool?: string; headers: IncomingHttpHeaders; args?: Record<string, unknown> }>,
  /** Number of requests to refuse with 401 before accepting any bearer that is not 'stale'. */
  rejectStale: false,
};
let http: HttpServer;
let url = '';

beforeAll(async () => {
  http = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        if (state.rejectStale && req.headers.authorization === 'Bearer stale') {
          res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}');
          return;
        }
        const server = new Server({ name: 'fake-queek', version: '1' }, { capabilities: { tools: {} } });
        server.setRequestHandler(ListToolsRequestSchema, async () => ({
          tools: Object.keys(state.handlers).map((name) => ({ name, description: `Does ${name}.\nSecond line.`, inputSchema: { type: 'object' as const, properties: { store: { type: 'string' } } } })),
        }));
        server.setRequestHandler(CallToolRequestSchema, async (request) => {
          const args = (request.params.arguments ?? {}) as Record<string, unknown>;
          state.seen.push({ method: 'tools/call', tool: request.params.name, headers: req.headers, args });
          const payload = state.handlers[request.params.name]?.(args, req.headers);
          return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }], structuredContent: payload as Record<string, unknown> };
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await server.connect(transport);
        await transport.handleRequest(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined);
      })();
    });
  });
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(http.address() as { port: number }).port}/merchant/`;
});

afterAll(() => new Promise<void>((done) => http.close(() => done())));

const originals = { ...process.env };
afterEach(() => {
  process.env = { ...originals };
  state.handlers = {};
  state.seen = [];
  state.rejectStale = false;
});

function isolatedHome(): void {
  process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'queek-mcp-home-'));
}

const tokens = (): { token: () => Promise<string>; refresh: () => Promise<string>; refreshed: () => number } => {
  let refreshed = 0;
  return { token: async () => 'tok-1', refresh: async () => { refreshed += 1; return 'tok-2'; }, refreshed: () => refreshed };
};

async function connect(store?: string, source = tokens()): Promise<QueekMcp> {
  const mcp = new QueekMcp({ url, tokens: source, store });
  await mcp.connect();
  return mcp;
}

const STORES = { businesses: [{ p_id: 1095, name: 'Mama Put', is_dev_store: false }, { p_id: 2200, name: 'Demo', is_dev_store: true }] };
const logs = (): { lines: string[]; io: { logError: (line: string) => void } } => {
  const lines: string[] = [];
  return { lines, io: { logError: (line) => lines.push(line) } };
};
const instantClock = (): WaitClock & { slept: number[] } => {
  let now = 0;
  const slept: number[] = [];
  return { now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; }, slept };
};

describe('stores', () => {
  it('reads the stores out of list_my_businesses: p_id, name, live or dev', async () => {
    expect(businessesOf(STORES)).toEqual([
      { p_id: '1095', name: 'Mama Put', kind: 'live' },
      { p_id: '2200', name: 'Demo', kind: 'dev' },
    ]);
    expect(businessesOf([{ id: 7, name: 'X', kind: 'dev' }])).toEqual([{ p_id: '7', name: 'X', kind: 'dev' }]);
    expect(businessesOf({ nothing: true })).toEqual([]);
  });

  it('auto-picks the only store, never a guess among several', async () => {
    isolatedHome();
    state.handlers.list_my_businesses = () => ({ businesses: [STORES.businesses[0]] });
    const one = await connect();
    expect(await chooseStore(one, undefined)).toBe('1095');
    await one.close();

    state.handlers.list_my_businesses = () => STORES;
    const two = await connect();
    await expect(chooseStore(two, undefined)).rejects.toThrow(/2 stores[\s\S]*1095 {2}Mama Put[\s\S]*2200 {2}Demo/);
    expect(await chooseStore(two, '2200')).toBe('2200');
    await two.close();
  });

  it('`store use` is saved next to the session and wins over the list', async () => {
    isolatedHome();
    expect(readDefaultStore()).toBeNull();
    writeDefaultStore({ p_id: '2200', name: 'Demo' });
    expect(readDefaultStore()).toEqual({ p_id: '2200', name: 'Demo' });
    state.handlers.list_my_businesses = () => STORES;
    const mcp = await connect();
    expect(await chooseStore(mcp, undefined)).toBe('2200');
    expect(state.seen).toHaveLength(0);
    await mcp.close();
  });
});

describe('tools and call', () => {
  it('lists the host tools with their schema', async () => {
    state.handlers.get_store_overview = () => ({});
    const mcp = await connect();
    const tools = await mcp.listTools();
    expect(tools).toEqual([{ name: 'get_store_overview', description: 'Does get_store_overview.\nSecond line.', inputSchema: expect.objectContaining({ type: 'object' }) }]);
    await mcp.close();
  });

  it('sends the bearer, the store header and the store argument', async () => {
    isolatedHome();
    state.handlers.list_products = (args) => ({ ok: true, echoed: args });
    const mcp = await connect();
    const { io } = logs();
    const result = await runCall(mcp, { tool: 'list_products', args: { limit: 5 }, store: '1095', wait: false }, io);
    expect(result).toEqual({ payload: { ok: true, echoed: { limit: 5, store: '1095' } }, exit: 0 });
    expect(state.seen[0].headers.authorization).toBe('Bearer tok-1');
    expect(state.seen[0].headers[STORE_HEADER.toLowerCase()]).toBe('1095');
    expect(state.seen[0].args).toEqual({ limit: 5, store: '1095' });
    await mcp.close();
  });

  it('list_my_businesses needs no store', async () => {
    isolatedHome();
    state.handlers.list_my_businesses = () => STORES;
    const mcp = await connect();
    const result = await runCall(mcp, { tool: 'list_my_businesses', args: {}, wait: false }, logs().io);
    expect(result.exit).toBe(0);
    expect(state.seen[0].headers[STORE_HEADER.toLowerCase()]).toBeUndefined();
    await mcp.close();
  });

  it('refreshes once on a 401 and carries on', async () => {
    isolatedHome();
    state.rejectStale = true;
    state.handlers.get_store_overview = () => ({ ok: true });
    const source = { token: async () => 'stale', refresh: (() => { let n = 0; return async () => { n += 1; return `fresh-${n}`; }; })() };
    const mcp = new QueekMcp({ url, tokens: source, store: '1095' });
    await mcp.connect();
    const result = await mcp.call('get_store_overview', {});
    expect(result.payload).toEqual({ ok: true });
    expect(state.seen[0].headers.authorization).toMatch(/^Bearer fresh-/);
    await mcp.close();
  });

  it('prints a tool error and exits 1', async () => {
    isolatedHome();
    state.handlers.list_products = () => ({ ok: false });
    const mcp = await connect();
    const { lines, io } = logs();
    // the fake host answers every call as a success; a host error is an isError result
    const spy = vi.spyOn(mcp, 'call').mockResolvedValue({ payload: 'Pick a store: 1095, 2200', isError: true });
    const result = await runCall(mcp, { tool: 'list_products', args: {}, store: '1095', wait: false }, io);
    expect(result.exit).toBe(1);
    expect(lines).toEqual(['Pick a store: 1095, 2200']);
    spy.mockRestore();
    await mcp.close();
  });
});

describe('confirmation', () => {
  const PENDING = { ok: false, requires_confirmation: true, confirm_url: 'https://dash.queek.test/ai/confirm?c=abc', pending: { code: 'abc' } };

  it('reads the link and the pending code', () => {
    expect(confirmationOf(PENDING)).toEqual({ url: 'https://dash.queek.test/ai/confirm?c=abc', code: 'abc' });
    expect(confirmationOf({ ok: true })).toBeNull();
  });

  it('without --wait: link on stderr, the result on stdout, exit 3, tool called once', async () => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    const mcp = await connect();
    const { lines, io } = logs();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: false }, io);
    expect(result).toEqual({ payload: PENDING, exit: 3 });
    expect(lines.join('\n')).toContain('https://dash.queek.test/ai/confirm?c=abc');
    expect(lines.join('\n')).toContain('confirmation_status');
    expect(state.seen.filter((call) => call.tool === 'refund_order')).toHaveLength(1);
    await mcp.close();
  });

  it('--wait polls confirmation_status until approved, never re-calling the tool', async () => {
    isolatedHome();
    let polls = 0;
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => (++polls < 3 ? { status: 'pending' } : { status: 'approved', result: { refunded: true } });
    const mcp = await connect();
    const clock = instantClock();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, logs().io, clock);
    expect(result).toEqual({ payload: { status: 'approved', result: { refunded: true } }, exit: 0 });
    expect(state.seen.filter((call) => call.tool === 'refund_order')).toHaveLength(1);
    const polled = state.seen.filter((call) => call.tool === 'confirmation_status');
    expect(polled).toHaveLength(3);
    expect(polled[0].args).toEqual({ code: 'abc', store: '1095' });
    expect(clock.slept).toEqual([3000, 3000]);
    await mcp.close();
  });

  it('--wait: a refused or expired approval exits 4', async () => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => ({ status: 'expired' });
    const mcp = await connect();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, logs().io, instantClock());
    expect(result.exit).toBe(4);
    await mcp.close();
  });

  it('--wait gives up after ten minutes with exit 3 and says how to check later', async () => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => ({ status: 'pending' });
    const mcp = await connect();
    const clock = instantClock();
    const { lines, io } = logs();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, io, clock);
    expect(result.exit).toBe(3);
    expect(clock.slept.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(600_000);
    expect(lines.join('\n')).toContain('No answer after 10 minutes');
    await mcp.close();
  });
});

describe('login', () => {
  it('asks for the developer session plus the person\'s stores', async () => {
    const bodies: unknown[] = [];
    const fetchImpl: FetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 200, json: async () => ({ device_code: 'd', user_code: 'ABCD', verification_uri: 'https://dash/device', expires_in: 600, interval: 5 }) } as Response;
    });
    await new DeveloperApi('https://api.test', { fetchImpl }).deviceCode();
    expect(bodies).toEqual([{ client_id: 'cli', scope: 'developer-cli merchant:read merchant:write' }]);
    expect(LOGIN_SCOPE).toBe('developer-cli merchant:read merchant:write');
  });

  it('uses the device code with no TTY, in CI, over SSH, without a display or opener', () => {
    const none = () => false;
    const has = () => true;
    expect(canOpenBrowser({}, 'darwin', true, has)).toBe(true);
    expect(canOpenBrowser({}, 'win32', true, has)).toBe(true);
    expect(canOpenBrowser({ DISPLAY: ':0' }, 'linux', true, has)).toBe(true);
    expect(canOpenBrowser({}, 'darwin', false, has)).toBe(false);
    expect(canOpenBrowser({ CI: 'true' }, 'darwin', true, has)).toBe(false);
    expect(canOpenBrowser({ CI: 'false' }, 'darwin', true, has)).toBe(true);
    expect(canOpenBrowser({ SSH_CONNECTION: '1 2 3 4' }, 'darwin', true, has)).toBe(false);
    expect(canOpenBrowser({}, 'linux', true, has)).toBe(false);
    expect(canOpenBrowser({ DISPLAY: ':0' }, 'linux', true, none)).toBe(false);
    expect(canOpenBrowser({ BROWSER: 'none' }, 'darwin', true, has)).toBe(false);
  });
});
