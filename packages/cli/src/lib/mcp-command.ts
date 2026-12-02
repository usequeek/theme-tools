import { LoginNeededError } from './app-api.js';
import { resolveTokens, type FlowIO } from './app-session.js';
import { businessesOf, confirmationOf, EXIT_NEEDS_APPROVAL, EXIT_NOT_APPROVED, QueekMcp, waitForConfirmation, type Business, type WaitClock } from './queek-mcp.js';
import { readDefaultStore } from './store-config.js';

/**
 * A connected merchant MCP for the person's own session (signs in when
 * needed). A session from before stores were part of the login carries no
 * store scope: it is refused here with the exact next step.
 */
export async function openMcp(io: FlowIO, clientVersion: string, store?: string): Promise<QueekMcp> {
  const tokens = await resolveTokens({ noBrowser: false, ...io });
  const granted = tokens.scope();
  if (granted !== '' && !granted.split(/\s+/).includes('merchant:read')) {
    throw new LoginNeededError('This sign-in was made before stores were included — run `queek auth login` again.');
  }
  const mcp = new QueekMcp({ tokens, clientVersion, store, scope: granted });
  await mcp.connect();
  return mcp;
}

const MAX_STORE_PAGES = 20;

/** The person's stores, every page of the `list_my_businesses` tool (no store needed). */
export async function listBusinesses(mcp: QueekMcp): Promise<Business[]> {
  const stores: Business[] = [];
  for (let page = 1; page <= MAX_STORE_PAGES; page += 1) {
    const result = await mcp.call('list_my_businesses', { page });
    if (result.isError) throw new Error(`Queek could not list your stores: ${typeof result.payload === 'string' ? result.payload : JSON.stringify(result.payload)}`);
    const got = businessesOf(result.payload);
    stores.push(...got.stores);
    if (!got.hasMore) break;
  }
  return stores;
}

/** What to say to a person with no stores: only developers can create a dev store from here. */
export const noStoresMessage = (mcp: QueekMcp): string =>
  mcp.isDeveloper() ? 'You have no stores yet. Create a dev store with `queek dev-store create`.' : 'You have no stores yet. Open one from your Queek dashboard first.';

export const describeStores = (stores: Business[]): string => stores.map((store) => `  ${store.p_id}  ${store.name}`).join('\n');

/**
 * The store a command acts on: `--store` (or QUEEK_STORE), else the saved
 * default, else the only store the person has. More than one and none chosen
 * is an error that lists them — never a guess.
 */
export async function chooseStore(mcp: QueekMcp, flag: string | undefined): Promise<string> {
  const given = flag?.trim();
  if (given) return given;
  const saved = readDefaultStore();
  if (saved) return saved.p_id;
  const stores = await listBusinesses(mcp);
  if (stores.length === 1) return stores[0].p_id;
  if (stores.length === 0) throw new Error(noStoresMessage(mcp));
  throw new Error(`You have ${stores.length} stores. Choose one with --store <p_id> or \`queek store use <p_id>\`:\n${describeStores(stores)}`);
}

export interface CallOptions {
  tool: string;
  args: Record<string, unknown>;
  /** `--store`; else the `store` already in the args, else the saved default, else the only store. */
  store?: string;
  wait: boolean;
}

export interface CallResult {
  payload: unknown;
  /** 0 done, 1 tool or request failed, 3 waiting on your approval, 4 approval refused or expired. */
  exit: number;
}

const messageOf = (payload: unknown): string => {
  if (typeof payload === 'string') return payload;
  const record = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const text = [record.error, record.message].find((value) => typeof value === 'string');
  return typeof text === 'string' ? text : JSON.stringify(payload);
};

/**
 * One tool call with the store named, the way every command here makes it. A
 * sensitive write comes back as a link for the person to open; this prints it
 * (stderr) and exits 3, or with `wait` polls `confirmation_status` for the
 * outcome. It never calls the original tool again.
 */
export async function runCall(mcp: QueekMcp, options: CallOptions, io: Pick<FlowIO, 'logError'>, clock?: WaitClock): Promise<CallResult> {
  let args = options.args;
  if (options.tool !== 'list_my_businesses') {
    const inArgs = args.store;
    const given = options.store ?? (typeof inArgs === 'string' || typeof inArgs === 'number' ? String(inArgs) : undefined);
    const store = await chooseStore(mcp, given);
    mcp.setStore(store);
    args = { ...args, store };
  }
  const outcome = await mcp.call(options.tool, args);
  const confirmation = confirmationOf(outcome.payload);
  if (!confirmation) {
    if (outcome.isError) io.logError(messageOf(outcome.payload));
    return { payload: outcome.payload, exit: outcome.isError ? 1 : 0 };
  }

  io.logError(`This needs your approval. Open: ${confirmation.url ?? '(the host sent no link)'}`);
  io.logError('Do not run the command again: that would ask for a second approval.');
  if (confirmation.code === null) return { payload: outcome.payload, exit: EXIT_NEEDS_APPROVAL };
  if (!options.wait) {
    io.logError(`After approving, check it with: queek call confirmation_status '{"code":"${confirmation.code}"}'  (or add --wait next time).`);
    return { payload: outcome.payload, exit: EXIT_NEEDS_APPROVAL };
  }
  io.logError('Waiting for your approval (up to 10 minutes)…');
  const { code } = confirmation;
  const result = await waitForConfirmation(() => mcp.call('confirmation_status', { code, store: args.store }), clock);
  const record = result.payload !== null && typeof result.payload === 'object' ? (result.payload as Record<string, unknown>) : {};
  if (result.outcome === 'approved') {
    if (typeof record.result_summary === 'string' && record.result_summary !== '') io.logError(`Done: ${record.result_summary}`);
    return { payload: result.payload, exit: 0 };
  }
  if (result.outcome === 'needs_more') {
    io.logError(`This needs one more approval. Approve this too: ${typeof record.next_confirm_url === 'string' ? record.next_confirm_url : '(the host sent no link)'}`);
    return { payload: result.payload, exit: EXIT_NEEDS_APPROVAL };
  }
  if (result.outcome === 'timed_out') {
    io.logError(`No answer after 10 minutes. Check later with: queek call confirmation_status '{"code":"${code}"}'`);
    return { payload: result.payload, exit: EXIT_NEEDS_APPROVAL };
  }
  io.logError(`Not approved: ${result.status ?? 'the host gave no status'}.`);
  return { payload: result.payload, exit: EXIT_NOT_APPROVED };
}
