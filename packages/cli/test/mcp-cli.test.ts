import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { createServer, type IncomingHttpHeaders, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '@oclif/core';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeveloperApi, type FetchImpl } from '../src/lib/app-api.js';
import { LOGIN_SCOPE } from '../src/lib/app-auth.js';
import { canOpenBrowser } from '../src/lib/app-session.js';
import Call from '../src/commands/call.js';
import Instructions from '../src/commands/instructions.js';
import Stores from '../src/commands/stores.js';
import Tools from '../src/commands/tools.js';
import { chooseStore, describeInstructions, describeTool, describeToolList, findTool, listBusinesses, noStoresMessage, openMcp, readStdinText, resolveToolArgs, runCall } from '../src/lib/mcp-command.js';
import { accessLabel, businessesOf, confirmationOf, nearMatches, QueekMcp, STORE_HEADER, type WaitClock } from '../src/lib/queek-mcp.js';
import { readDefaultStore, writeDefaultStore } from '../src/lib/store-config.js';

vi.mock('../src/lib/mcp-command.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/mcp-command.js')>();
  return { ...actual, openMcp: vi.fn(actual.openMcp) };
});

type Handler = (args: Record<string, unknown>, headers: IncomingHttpHeaders) => unknown;

/** A real MCP host on loopback: stateless streamable HTTP, tools answered by `handlers`. */
const state = {
  handlers: {} as Record<string, Handler>,
  seen: [] as Array<{ method: string; tool?: string; headers: IncomingHttpHeaders; args?: Record<string, unknown> }>,
  /** Number of requests to refuse with 401 before accepting any bearer that is not 'stale'. */
  rejectStale: false,
  /** What the fake host sends as `instructions` in its initialize result. */
  instructions: undefined as string | undefined,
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
        const server = new Server({ name: 'fake-queek', version: '1' }, { capabilities: { tools: {} }, instructions: state.instructions });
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
  state.instructions = undefined;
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

const ROWS = [{ p_id: 1095, name: 'Mama Put', status: 'active', access: 'owner', kind: 'live' }, { p_id: 2200, name: 'Demo', status: 'active', access: 'owner', kind: 'dev' }];
const STORES = { data: ROWS, meta: { page: 1, has_more: false } };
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
  it('reads one page of list_my_businesses: p_id, name, kind, has_more', async () => {
    expect(businessesOf(STORES)).toEqual({
      stores: [{ p_id: '1095', name: 'Mama Put', kind: 'live', access: 'owner' }, { p_id: '2200', name: 'Demo', kind: 'dev', access: 'owner' }],
      hasMore: false,
    });
    expect(businessesOf({ data: [{ p_id: 7, name: 'X' }], meta: { page: 1, has_more: true } })).toEqual({ stores: [{ p_id: '7', name: 'X', kind: 'unknown' }], hasMore: true });
    // has_more at the top level is not the contract: paging lives in meta
    expect(businessesOf({ data: [], has_more: true }).hasMore).toBe(false);
    expect(businessesOf({ businesses: ROWS })).toEqual({ stores: [], hasMore: false });
  });

  it('keeps access and role when the host sends them, and neither when it does not', () => {
    const page = businessesOf({
      data: [
        { p_id: 1, name: 'Mine', kind: 'live', access: 'owner' },
        { p_id: 2, name: 'Granted', kind: 'live', access: 'assigned', role: 'Admin' },
        { p_id: 3, name: 'Old', kind: 'live' },
        { p_id: 4, name: 'Odd', kind: 'live', access: '', role: 7 },
      ],
      meta: { has_more: false },
    });
    expect(page.stores).toEqual([
      { p_id: '1', name: 'Mine', kind: 'live', access: 'owner' },
      { p_id: '2', name: 'Granted', kind: 'live', access: 'assigned', role: 'Admin' },
      { p_id: '3', name: 'Old', kind: 'live' },
      { p_id: '4', name: 'Odd', kind: 'live' },
    ]);
    expect(Object.keys(page.stores[2])).toEqual(['p_id', 'name', 'kind']);
  });

  it('says in short plain words how a store is held', () => {
    const word = (access?: string, role?: string): string | null => accessLabel({ p_id: '1', name: 'X', kind: 'live', access, role });
    expect(word('owner')).toBe('owner');
    expect(word('team')).toBe('team');
    expect(word('assigned', 'Admin')).toBe('managed: Admin');
    expect(word('referred', 'Partner')).toBe('managed: Partner');
    expect(word('assigned')).toBe('assigned (Queek staff)');
    expect(word('referred')).toBe('referred (partner)');
    expect(word('admin')).toBe('picked as Queek staff');
    expect(word('someday')).toBe('someday');
    expect(word(undefined)).toBeNull();
  });

  it('fetches every page, stopping when has_more is false', async () => {
    const pages: unknown[] = [];
    state.handlers.list_my_businesses = (args) => {
      pages.push(args.page);
      return args.page === 1 ? { data: [ROWS[0]], meta: { page: 1, has_more: true } } : { data: [ROWS[1]], meta: { page: 2, has_more: false } };
    };
    const mcp = await connect();
    expect((await listBusinesses(mcp)).map((store) => store.p_id)).toEqual(['1095', '2200']);
    expect(pages).toEqual([1, 2]);
    await mcp.close();
  });

  it('accepts a store on page 2 of a 21-per-page list (store use)', async () => {
    const all = Array.from({ length: 25 }, (_, index) => ({ p_id: 3000 + index, name: `Store ${index}`, status: 'active', access: 'owner', kind: 'live' }));
    state.handlers.list_my_businesses = (args) => (args.page === 1
      ? { data: all.slice(0, 21), meta: { page: 1, has_more: true } }
      : { data: all.slice(21), meta: { page: 2, has_more: false } });
    const mcp = await connect();
    const stores = await listBusinesses(mcp);
    expect(stores).toHaveLength(25);
    expect(stores.find((store) => store.p_id === '3024')?.name).toBe('Store 24');
    await mcp.close();
  });

  it('only points a developer at dev-store create when there are no stores', () => {
    const developer = new QueekMcp({ tokens: tokens(), scope: 'developer-cli merchant:read merchant:write' });
    const owner = new QueekMcp({ tokens: tokens(), scope: 'merchant:read merchant:write' });
    expect(noStoresMessage(developer)).toContain('queek dev-store create');
    expect(noStoresMessage(owner)).toBe('You have no stores yet. Open one from your Queek dashboard first.');
  });

  it('stops at 20 pages even if the host keeps saying has_more', async () => {
    let calls = 0;
    state.handlers.list_my_businesses = () => ({ data: [ROWS[0]], meta: { page: calls + 1, has_more: (calls += 1) > 0 } });
    const mcp = await connect();
    expect(await listBusinesses(mcp)).toHaveLength(20);
    expect(calls).toBe(20);
    await mcp.close();
  });

  it('auto-picks the only store, never a guess among several', async () => {
    isolatedHome();
    state.handlers.list_my_businesses = () => ({ data: [ROWS[0]], meta: { page: 1, has_more: false } });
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

  it.each(['use_skill', 'get_business_timeline'])('%s needs no store, even with several stores and no default', async (tool) => {
    isolatedHome();
    state.handlers.list_my_businesses = () => STORES;
    state.handlers[tool] = () => ({ ok: true });
    const mcp = await connect();
    const result = await runCall(mcp, { tool, args: {}, wait: false }, logs().io);
    expect(result).toEqual({ payload: { ok: true }, exit: 0 });
    expect(state.seen.map((call) => call.tool)).toEqual([tool]);
    expect(state.seen[0].headers[STORE_HEADER.toLowerCase()]).toBeUndefined();
    expect(state.seen[0].args).toEqual({});
    await mcp.close();
  });

  it('use_skill works for a person with no stores', async () => {
    isolatedHome();
    state.handlers.list_my_businesses = () => ({ data: [], meta: { page: 1, has_more: false } });
    state.handlers.use_skill = () => ({ ok: true });
    const mcp = await connect();
    const result = await runCall(mcp, { tool: 'use_skill', args: {}, wait: false }, logs().io);
    expect(result.exit).toBe(0);
    expect(state.seen.map((call) => call.tool)).toEqual(['use_skill']);
    await mcp.close();
  });

  it('any other tool still asks for a store when there are several and no default', async () => {
    isolatedHome();
    state.handlers.list_my_businesses = () => STORES;
    state.handlers.list_products = () => ({ ok: true });
    const mcp = await connect();
    await expect(runCall(mcp, { tool: 'list_products', args: {}, wait: false }, logs().io)).rejects.toThrow(/You have 2 stores/);
    expect(state.seen.map((call) => call.tool)).toEqual(['list_my_businesses']);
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
    expect(result).toEqual({ payload: { ...PENDING, code: 'abc', next: expect.stringContaining('Never repeat the original call') }, exit: 3 });
    expect(lines.join('\n')).toContain('https://dash.queek.test/ai/confirm?c=abc');
    expect(lines.join('\n')).toContain('confirmation_status');
    expect(state.seen.filter((call) => call.tool === 'refund_order')).toHaveLength(1);
    await mcp.close();
  });

  it('exit 3 is self-explanatory: link, code and a next line, human and JSON', async () => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    const mcp = await connect();
    const { lines, io } = logs();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: false }, io);
    const printed = JSON.parse(JSON.stringify(result.payload)) as Record<string, unknown>;
    expect(result.exit).toBe(3);
    expect(printed.confirm_url).toBe('https://dash.queek.test/ai/confirm?c=abc');
    expect((printed.pending as { code: string }).code).toBe('abc');
    expect(printed.next).toContain('open the link and approve');
    expect(printed.next).toContain('queek call confirmation_status \'{"code":"abc"}\'');
    expect(printed.next).toContain('Never repeat the original call');
    const human = lines.join('\n');
    expect(human).toContain('Open: https://dash.queek.test/ai/confirm?c=abc');
    expect(human).toContain('Approval code: abc');
    await mcp.close();
  });

  it('fills in the link and code when the host left them nested or out', async () => {
    isolatedHome();
    state.handlers.refund_order = () => ({ requires_confirmation: true, confirm_url: 'https://dash.queek.test/c', pending: { code: 'xyz' } });
    const mcp = await connect();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: false }, logs().io);
    expect(result.payload).toMatchObject({ confirm_url: 'https://dash.queek.test/c', code: 'xyz', next: expect.stringContaining('xyz') });
    await mcp.close();
  });

  it('a refusal after --wait says nothing changed and keeps exit 4', async () => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => ({ ok: true, status: 'cancelled' });
    const mcp = await connect();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, logs().io, instantClock());
    expect(result.exit).toBe(4);
    expect(result.payload).toMatchObject({ status: 'cancelled', next: expect.stringContaining('nothing was changed') });
    await mcp.close();
  });

  it('keeps a plain-text refusal from confirmation_status next to the guidance', async () => {
    isolatedHome();
    const mcp = await connect();
    const spy = vi.spyOn(mcp, 'call').mockImplementation(async (name) => (name === 'refund_order' ? { payload: PENDING, isError: false } : { payload: 'Confirmation not found', isError: true }));
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, logs().io, instantClock());
    expect(result.exit).toBe(4);
    expect(result.payload).toMatchObject({ result: 'Confirmation not found', next: expect.stringContaining('nothing was changed') });
    spy.mockRestore();
    await mcp.close();
  });

  const status = (body: Record<string, unknown>): Record<string, unknown> => ({ ok: true, code: 'abc', title: 'Refund', body: '', tone: 'neutral', expires_at: null, result_summary: null, confirm_url: PENDING.confirm_url, ...body });

  it('--wait polls pending and executing until confirmed, never re-calling the tool', async () => {
    isolatedHome();
    const answers = [status({ status: 'pending' }), status({ status: 'executing' }), status({ status: 'confirmed', result_summary: 'Refunded 1 order.' })];
    let polls = 0;
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => answers[polls++];
    const mcp = await connect();
    const clock = instantClock();
    const { lines, io } = logs();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, io, clock);
    expect(result).toEqual({ payload: answers[2], exit: 0 });
    expect(lines).toContain('Done: Refunded 1 order.');
    expect(state.seen.filter((call) => call.tool === 'refund_order')).toHaveLength(1);
    const polled = state.seen.filter((call) => call.tool === 'confirmation_status');
    expect(polled).toHaveLength(3);
    expect(polled[0].args).toEqual({ code: 'abc', store: '1095' });
    expect(clock.slept).toEqual([3000, 3000]);
    await mcp.close();
  });

  it('--wait: needs_more prints the next link and exits 3', async () => {
    isolatedHome();
    const answer = status({ status: 'needs_more', next_confirm_url: 'https://dash.queek.test/ai/confirm?c=def' });
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => answer;
    const mcp = await connect();
    const { lines, io } = logs();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, io, instantClock());
    expect(result).toEqual({ payload: { ...answer, next: expect.stringContaining('https://dash.queek.test/ai/confirm?c=def') }, exit: 3 });
    expect(lines.join('\n')).toContain('Approve this too: https://dash.queek.test/ai/confirm?c=def');
    expect(state.seen.filter((call) => call.tool === 'refund_order')).toHaveLength(1);
    await mcp.close();
  });

  it.each(['cancelled', 'expired', 'failed', 'something_new'])('--wait: %s exits 4 with the status printed', async (word) => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => status({ status: word });
    const mcp = await connect();
    const { lines, io } = logs();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, io, instantClock());
    expect(result.exit).toBe(4);
    expect(lines.join('\n')).toContain(`Not approved: ${word}.`);
    await mcp.close();
  });

  it('--wait: an unavailable status (ok:false) exits 4', async () => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => ({ ok: false, error: 'not_found' });
    const mcp = await connect();
    const result = await runCall(mcp, { tool: 'refund_order', args: {}, store: '1095', wait: true }, logs().io, instantClock());
    expect(result.exit).toBe(4);
    await mcp.close();
  });

  it('--wait gives up after ten minutes with exit 3 and says how to check later', async () => {
    isolatedHome();
    state.handlers.refund_order = () => PENDING;
    state.handlers.confirmation_status = () => status({ status: 'pending' });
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

describe('instructions and one tool', () => {
  const RULES = 'Identify items by p_id or slug exactly as listed.\nNever invent URLs.';

  it('reads the instructions the host sends on connect', async () => {
    state.instructions = RULES;
    const mcp = await connect();
    expect(mcp.getInstructions()).toBe(RULES);
    await mcp.close();
  });

  it('is null when the host sends none', async () => {
    const mcp = await connect();
    expect(mcp.getInstructions()).toBeNull();
    await mcp.close();
  });

  it('`queek tools` lists tools one line each; the instructions block is separate', async () => {
    state.instructions = RULES;
    state.handlers.list_products = () => ({});
    const mcp = await connect();
    const tools = await mcp.listTools();
    expect(describeToolList(tools)).toBe('list_products  Does list_products.');
    expect(describeInstructions(mcp.getInstructions() ?? '')).toMatch(/^Queek OS instructions\n-+\nIdentify items by p_id[\s\S]*Never invent URLs\.\n$/);
    await mcp.close();
  });

  it('shows one tool with its description and input schema', async () => {
    state.handlers.list_products = () => ({});
    const mcp = await connect();
    const tool = findTool(await mcp.listTools(), 'list_products');
    const text = describeTool(tool);
    expect(text).toContain('list_products');
    expect(text).toContain('Second line.');
    expect(text).toContain('Input schema:');
    expect(text).toContain('"store"');
    await mcp.close();
  });

  it('an unknown tool name is an error that lists near matches', async () => {
    state.handlers.list_products = () => ({});
    state.handlers.list_orders = () => ({});
    state.handlers.get_store_overview = () => ({});
    const mcp = await connect();
    const tools = await mcp.listTools();
    expect(() => findTool(tools, 'list_product')).toThrow(/no tool called list_product\. Did you mean: list_products/);
    expect(() => findTool(tools, 'zzzzzzzz')).toThrow(/Run `queek tools`/);
    await mcp.close();
  });

  it('near matches: substring or a typo away, best first, never unrelated', () => {
    const names = ['list_products', 'list_orders', 'update_product', 'get_store_overview'];
    expect(nearMatches('list_product', names)[0]).toBe('list_products');
    expect(nearMatches('update', names)).toEqual(['update_product']);
    expect(nearMatches('get_store_overveiw', names)).toEqual(['get_store_overview']);
    expect(nearMatches('refund', names)).toEqual([]);
  });
});

describe('call arguments', () => {
  const neverStdin = async (): Promise<string> => { throw new Error('stdin must not be read'); };
  const input = (over: Partial<Parameters<typeof resolveToolArgs>[0]> = {}): Parameters<typeof resolveToolArgs>[0] => ({ readFile: () => '', readStdin: neverStdin, ...over });

  it('takes inline JSON', async () => {
    expect(await resolveToolArgs(input({ inline: '{"limit":5}' }))).toEqual({ limit: 5 });
  });

  it('takes --args-file', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'queek-args-')), 'args.json');
    writeFileSync(file, '{"name":"Jollof","price":1200}');
    expect(await resolveToolArgs(input({ file, readFile: (path) => readFileSync(path, 'utf8') }))).toEqual({ name: 'Jollof', price: 1200 });
  });

  it('says so when the args file cannot be read, and when it is empty', async () => {
    await expect(resolveToolArgs(input({ file: 'nope.json', readFile: () => { throw new Error('ENOENT'); } }))).rejects.toThrow(/Could not read --args-file nope\.json: ENOENT/);
    await expect(resolveToolArgs(input({ file: 'a.json', readFile: () => ' \n' }))).rejects.toThrow(/The arguments in a\.json is empty/);
  });

  it('takes `-` as stdin', async () => {
    expect(await resolveToolArgs(input({ inline: '-', readStdin: async () => '{"limit":2}' }))).toEqual({ limit: 2 });
  });

  it('with no argument there are no arguments, and stdin is never read', async () => {
    expect(await resolveToolArgs(input())).toEqual({});
    expect(await resolveToolArgs(input({ inline: '  ' }))).toEqual({});
  });

  it('`-` with nothing on stdin is an error', async () => {
    await expect(resolveToolArgs(input({ inline: '-', readStdin: async () => '  ' }))).rejects.toThrow(/Nothing came in on stdin/);
  });

  it('refuses two sources', async () => {
    await expect(resolveToolArgs(input({ inline: '{"a":1}', file: 'a.json' }))).rejects.toThrow(/one way only/);
    await expect(resolveToolArgs(input({ inline: '-', file: 'a.json' }))).rejects.toThrow(/one way only/);
  });

  it('does not touch stdin when a file or inline JSON is given', async () => {
    await expect(resolveToolArgs(input({ file: 'a.json', readFile: () => '{}' }))).resolves.toEqual({});
    await expect(resolveToolArgs(input({ inline: '{}' }))).resolves.toEqual({});
  });

  it('bad JSON and non-objects are clear errors for every source', async () => {
    await expect(resolveToolArgs(input({ inline: '{nope' }))).rejects.toThrow(/The arguments are not valid JSON/);
    await expect(resolveToolArgs(input({ file: 'a.json', readFile: () => '{nope' }))).rejects.toThrow(/The arguments in a\.json are not valid JSON/);
    await expect(resolveToolArgs(input({ inline: '-', readStdin: async () => '{nope' }))).rejects.toThrow(/from stdin are not valid JSON/);
    await expect(resolveToolArgs(input({ inline: '[1]' }))).rejects.toThrow(/must be one JSON object/);
    await expect(resolveToolArgs(input({ inline: 'null' }))).rejects.toThrow(/must be one JSON object/);
  });

  it('reads stdin to its end, however slowly the data arrives', async () => {
    const piped = new PassThrough();
    const reading = readStdinText(piped);
    piped.write('{"a":');
    await new Promise((resume) => setTimeout(resume, 1300));
    piped.end('1}');
    expect(await reading).toBe('{"a":1}');
  });
});

describe('commands, run through oclif', () => {
  let config: Config;
  beforeAll(async () => {
    // A bare package: the commands under test are called directly, so the built dist/ is not needed.
    const root = mkdtempSync(join(tmpdir(), 'queek-oclif-root-'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'queek-test', version: '0.0.0', oclif: { bin: 'queek' } }));
    config = await Config.load({ root });
  });
  afterEach(() => vi.restoreAllMocks());

  /** Run a command the way oclif does, against the fake host; capture stdout, stderr and the exit code. */
  async function run(command: { run: (argv: string[], config: Config) => Promise<unknown> }, argv: string[]): Promise<{ stdout: string; stderr: string; exit: number; returned: unknown }> {
    vi.mocked(openMcp).mockImplementation(async () => connect('1095'));
    let stdout = '';
    let stderr = '';
    // oclif prints through console.log / console.error.
    vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { stdout += `${parts.join(' ')}\n`; });
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { stderr += `${parts.join(' ')}\n`; });
    let exit = 0;
    let returned: unknown;
    try {
      returned = await command.run(argv, config);
    } catch (error) {
      exit = (error as { oclif?: { exit?: number } }).oclif?.exit ?? 99;
      stderr += (error as Error).message;
    }
    vi.restoreAllMocks();
    return { stdout, stderr, exit, returned };
  }

  const seed = (): void => {
    state.instructions = 'Identify items by p_id.\nNever invent URLs.';
    state.handlers.list_products = (args) => ({ ok: true, echoed: args });
    state.handlers.list_orders = () => ({});
  };

  it('`tools` puts the instructions on stderr and only tool lines on stdout', async () => {
    seed();
    const out = await run(Tools, []);
    expect(out.exit).toBe(0);
    expect(out.stdout.trim().split('\n')).toEqual(['list_products  Does list_products.', 'list_orders  Does list_orders.']);
    expect(out.stderr).toContain('Queek OS instructions');
    expect(out.stderr).toContain('Never invent URLs.');
  });

  it('`tools --json` adds instructions and keeps tools', async () => {
    seed();
    const out = await run(Tools, ['--json']);
    const json = JSON.parse(out.stdout) as { instructions: string; tools: Array<{ name: string }> };
    expect(json.instructions).toContain('Never invent URLs.');
    expect(json.tools.map((tool) => tool.name)).toEqual(['list_products', 'list_orders']);
  });

  it('`tools <name>` shows one tool and its schema; --json gives {instructions, tool}', async () => {
    seed();
    const human = await run(Tools, ['list_products']);
    expect(human.stdout).toContain('Input schema:');
    expect(human.stdout).toContain('Second line.');
    const json = JSON.parse((await run(Tools, ['list_products', '--json'])).stdout) as { tool: { name: string; inputSchema: unknown }; instructions: string };
    expect(json.tool.name).toBe('list_products');
    expect(json.tool.inputSchema).toMatchObject({ type: 'object' });
    expect(json.instructions).toContain('p_id');
  });

  it('`tools <unknown>` exits 1 and names near matches', async () => {
    seed();
    const out = await run(Tools, ['list_product']);
    expect(out.exit).toBe(1);
    expect(out.stderr).toContain('Did you mean: list_products');
  });

  it('`instructions` prints the text on stdout; --json gives {instructions}', async () => {
    seed();
    const out = await run(Instructions, []);
    expect(out.stdout).toContain('Never invent URLs.');
    expect(JSON.parse((await run(Instructions, ['--json'])).stdout)).toEqual({ instructions: 'Identify items by p_id.\nNever invent URLs.' });
    state.instructions = undefined;
    expect((await run(Instructions, ['--json'])).stdout).toContain('"instructions": null');
  });

  it('`call --args-file` reads a real file and sends its arguments', async () => {
    seed();
    const file = join(mkdtempSync(join(tmpdir(), 'queek-args-file-')), 'args.json');
    writeFileSync(file, '{"limit":7}');
    const out = await run(Call, ['list_products', '--args-file', file, '--store', '1095']);
    expect(out.exit).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ ok: true, echoed: { limit: 7, store: '1095' } });
  });

  it('`call` argument errors exit 1 before any tool runs', async () => {
    seed();
    const bad = await run(Call, ['list_products', '{nope', '--store', '1095']);
    expect(bad.exit).toBe(1);
    expect(bad.stderr).toContain('not valid JSON');
    const both = await run(Call, ['list_products', '{}', '--args-file', 'x.json', '--store', '1095']);
    expect(both.exit).toBe(1);
    expect(both.stderr).toContain('one way only');
    const missing = await run(Call, ['list_products', '--args-file', join(tmpdir(), 'queek-no-such-file.json'), '--store', '1095']);
    expect(missing.exit).toBe(1);
    expect(state.seen.filter((call) => call.tool === 'list_products')).toHaveLength(0);
  });

  it('`call` that needs approval exits 3 with next in the JSON on stdout', async () => {
    state.handlers.refund_order = () => ({ ok: false, requires_confirmation: true, confirm_url: 'https://dash.queek.test/ai/confirm?c=abc', pending: { code: 'abc' } });
    const out = await run(Call, ['refund_order', '{}', '--store', '1095']);
    expect(out.exit).toBe(3);
    expect(JSON.parse(out.stdout)).toMatchObject({ confirm_url: 'https://dash.queek.test/ai/confirm?c=abc', code: 'abc', next: expect.stringContaining('confirmation_status') });
  });
});

describe('stores command', () => {
  let config: Config;
  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), 'queek-oclif-root-'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'queek-test', version: '0.0.0', oclif: { bin: 'queek' } }));
    config = await Config.load({ root });
  });
  afterEach(() => vi.restoreAllMocks());

  const NEW_SERVER = {
    data: [
      { p_id: 1095, name: 'Mama Put', kind: 'live', access: 'owner' },
      { p_id: 1200, name: 'Team Cafe', kind: 'live', access: 'team' },
      { p_id: 1300, name: 'Client Shop', kind: 'live', access: 'assigned', role: 'Admin' },
      { p_id: 1338, name: 'Picked Store', kind: 'live', access: 'admin' },
      { p_id: 2200, name: 'Demo', kind: 'dev', access: 'owner' },
    ],
    meta: { page: 1, has_more: false },
  };
  const OLD_SERVER = { data: [{ p_id: 1095, name: 'Mama Put', kind: 'live' }, { p_id: 2200, name: 'Demo', kind: 'dev' }], meta: { page: 1, has_more: false } };

  async function stores(argv: string[], listing: unknown): Promise<{ stdout: string; stderr: string; exit: number }> {
    isolatedHome();
    state.handlers.list_my_businesses = () => listing;
    vi.mocked(openMcp).mockImplementation(async () => connect());
    let stdout = '';
    let stderr = '';
    vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { stdout += `${parts.join(' ')}\n`; });
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { stderr += `${parts.join(' ')}\n`; });
    let exit = 0;
    try {
      await Stores.run(argv, config);
    } catch (error) {
      exit = (error as { oclif?: { exit?: number } }).oclif?.exit ?? 99;
      stderr += (error as Error).message;
    }
    return { stdout, stderr, exit };
  }

  it('prints p_id, name, chip, then how each store is held', async () => {
    const out = await stores([], NEW_SERVER);
    expect(out.exit).toBe(0);
    expect(out.stdout.trimEnd().split('\n')).toEqual([
      '  1095  Mama Put  [live]  owner',
      '  1200  Team Cafe  [live]  team',
      '  1300  Client Shop  [live]  managed: Admin',
      '  1338  Picked Store  [live]  picked as Queek staff',
      '  2200  Demo  [dev]  owner',
    ]);
  });

  it('--json carries the raw access and role', async () => {
    const out = await stores(['--json'], NEW_SERVER);
    const json = JSON.parse(out.stdout) as { stores: Array<{ p_id: string; access?: string; role?: string }> };
    expect(json.stores.map((store) => [store.p_id, store.access, store.role])).toEqual([['1095', 'owner', undefined], ['1200', 'team', undefined], ['1300', 'assigned', 'Admin'], ['1338', 'admin', undefined], ['2200', 'owner', undefined]]);
  });

  it('--owned keeps owner rows only; --managed keeps team, assigned, referred and admin', async () => {
    const owned = await stores(['--owned', '--json'], NEW_SERVER);
    expect((JSON.parse(owned.stdout) as { stores: Array<{ p_id: string }> }).stores.map((store) => store.p_id)).toEqual(['1095', '2200']);
    const managed = await stores(['--managed', '--json'], NEW_SERVER);
    expect((JSON.parse(managed.stdout) as { stores: Array<{ p_id: string }> }).stores.map((store) => store.p_id)).toEqual(['1200', '1300', '1338']);
    expect((await stores(['--managed'], NEW_SERVER)).stdout).not.toContain('Mama Put');
  });

  it('says so when a filter leaves nothing', async () => {
    const onlyOwned = { data: [NEW_SERVER.data[0]], meta: { page: 1, has_more: false } };
    expect((await stores(['--managed'], onlyOwned)).stdout).toContain('No managed stores');
    const onlyManaged = { data: [NEW_SERVER.data[2]], meta: { page: 1, has_more: false } };
    expect((await stores(['--owned'], onlyManaged)).stdout).toContain('You own no stores');
  });

  it('both flags together is an error naming both', async () => {
    const out = await stores(['--owned', '--managed'], NEW_SERVER);
    expect(out.exit).not.toBe(0);
    expect(out.stderr).toContain('--owned');
    expect(out.stderr).toContain('--managed');
    expect(state.seen.filter((call) => call.tool === 'list_my_businesses')).toHaveLength(0);
  });

  it('an old server (no access): the list is unchanged and has no Access column', async () => {
    const out = await stores([], OLD_SERVER);
    expect(out.exit).toBe(0);
    expect(out.stdout.trimEnd().split('\n')).toEqual(['  1095  Mama Put  [live]', '  2200  Demo  [dev]']);
    const json = JSON.parse((await stores(['--json'], OLD_SERVER)).stdout) as { stores: Array<Record<string, unknown>> };
    expect(json.stores.every((store) => !('access' in store) && !('role' in store))).toBe(true);
  });

  it.each(['--owned', '--managed'])('an old server: %s explains it needs a newer server', async (flag) => {
    const out = await stores([flag], OLD_SERVER);
    expect(out.exit).toBe(1);
    expect(out.stderr).toContain(`${flag} needs a newer Queek server`);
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
