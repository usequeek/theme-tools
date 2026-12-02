import { LoginNeededError } from './app-api.js';
import { resolveTokens, type FlowIO } from './app-session.js';
import { businessesOf, confirmationOf, EXIT_NEEDS_APPROVAL, EXIT_NOT_APPROVED, nearMatches, QueekMcp, waitForConfirmation, type Business, type Confirmation, type McpTool, type WaitClock } from './queek-mcp.js';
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

  const link = confirmation.url ?? '(the host sent no link)';
  const statusCall = (code: string): string => `queek call confirmation_status '{"code":"${code}"}'`;
  const announce = (payload: unknown, next: string): unknown => withNext(payload, next, confirmation);
  io.logError(`This needs the merchant's approval. Open: ${link}`);
  if (confirmation.code !== null) io.logError(`Approval code: ${confirmation.code}`);
  io.logError('Never repeat the original call: that would ask for a second approval.');
  if (confirmation.code === null) {
    const next = 'Ask the merchant to open the link and approve. Never repeat the original call.';
    return { payload: announce(outcome.payload, next), exit: EXIT_NEEDS_APPROVAL };
  }
  const { code } = confirmation;
  if (!options.wait) {
    const next = `Ask the merchant to open the link and approve. Then run \`${statusCall(code)}\` to see the outcome (or add --wait to the first call next time). Never repeat the original call.`;
    io.logError(`After approving, check it with: ${statusCall(code)}  (or add --wait next time).`);
    return { payload: announce(outcome.payload, next), exit: EXIT_NEEDS_APPROVAL };
  }
  io.logError('Waiting for the approval (up to 10 minutes)…');
  const result = await waitForConfirmation(() => mcp.call('confirmation_status', { code, store: args.store }), clock);
  const record = result.payload !== null && typeof result.payload === 'object' ? (result.payload as Record<string, unknown>) : {};
  if (result.outcome === 'approved') {
    if (typeof record.result_summary === 'string' && record.result_summary !== '') io.logError(`Done: ${record.result_summary}`);
    return { payload: result.payload, exit: 0 };
  }
  if (result.outcome === 'needs_more') {
    const more = typeof record.next_confirm_url === 'string' ? record.next_confirm_url : '(the host sent no link)';
    io.logError(`This needs one more approval. Approve this too: ${more}`);
    const next = `Ask the merchant to open ${more} and approve this too. Then run \`${statusCall(code)}\`. Never repeat the original call.`;
    return { payload: withNext(result.payload, next, confirmation), exit: EXIT_NEEDS_APPROVAL };
  }
  if (result.outcome === 'timed_out') {
    io.logError(`No answer after 10 minutes. Check later with: ${statusCall(code)}`);
    const next = `No answer yet. Ask the merchant to open ${link} and approve, then run \`${statusCall(code)}\`. Never repeat the original call.`;
    return { payload: withNext(result.payload, next, confirmation), exit: EXIT_NEEDS_APPROVAL };
  }
  io.logError(`Not approved: ${result.status ?? 'the host gave no status'}.`);
  const next = `The change was not approved (${result.status ?? 'no status'}), so nothing was changed. Tell the merchant; only make the change again if they ask you to.`;
  return { payload: withNext(result.payload, next, confirmation), exit: EXIT_NOT_APPROVED };
}

/** The tool's own JSON with a plain-English `next` for the agent, plus the link and code when the host left them out. */
function withNext(payload: unknown, next: string, confirmation: Confirmation): unknown {
  const record = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  return {
    ...record,
    ...(record.confirm_url === undefined && confirmation.url !== null ? { confirm_url: confirmation.url } : {}),
    ...(record.code === undefined && confirmation.code !== null ? { code: confirmation.code } : {}),
    next,
  };
}

export interface ArgsInput {
  /** The positional argument: inline JSON, or `-` for stdin. */
  inline?: string;
  /** `--args-file`. */
  file?: string;
  readFile: (path: string) => string;
  /** Reads piped stdin; `patient` waits for it to end, otherwise it gives up quickly when nothing is piped. */
  readStdin: (patient: boolean) => Promise<string>;
}

/**
 * The tool arguments from exactly one place: inline JSON, `--args-file`, or
 * stdin (`-`, or no argument at all with JSON piped in). Anything else is an
 * error that says what to do; the result is always one JSON object.
 */
export async function resolveToolArgs(input: ArgsInput): Promise<Record<string, unknown>> {
  const inline = input.inline?.trim() ?? '';
  const stdinWanted = inline === '-';
  const inlineJson = inline !== '' && !stdinWanted;
  const sources = [inlineJson, input.file !== undefined, stdinWanted].filter(Boolean).length;
  if (sources > 1) throw new Error('Give the arguments one way only: inline JSON, --args-file <path>, or `-` for stdin.');
  let text: string;
  let label: string;
  if (input.file !== undefined) {
    label = `The arguments in ${input.file}`;
    try {
      text = input.readFile(input.file);
    } catch (error) {
      throw new Error(`Could not read --args-file ${input.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (inlineJson) {
    text = inline;
    label = 'The arguments';
  } else {
    text = await input.readStdin(stdinWanted);
    label = 'The arguments from stdin';
  }
  if (text.trim() === '') {
    if (stdinWanted) throw new Error('Nothing came in on stdin. Pipe one JSON object, e.g. `echo \'{"limit":5}\' | queek call list_products -`.');
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} are not valid JSON (${error instanceof Error ? error.message : 'parse error'}). Pass one object, e.g. '{"limit":5}'.`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${label} must be one JSON object, e.g. '{"limit":5}'.`);
  return parsed as Record<string, unknown>;
}

const STDIN_FIRST_BYTE_MS = 1000;

/**
 * Piped stdin as text. A terminal has nothing to read. With `patient` (the `-`
 * argument) it waits for the pipe to end; without it (no argument given) it
 * gives up after a second of silence, so a shell that leaves stdin open never
 * hangs a plain `queek call <tool>`.
 */
export function readStdinText(patient: boolean, stream: NodeJS.ReadStream = process.stdin, firstByteMs: number = STDIN_FIRST_BYTE_MS): Promise<string> {
  if (!patient && stream.isTTY) return Promise.resolve('');
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let timer: NodeJS.Timeout | undefined;
    const finish = (): void => {
      if (timer) clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', finish);
      stream.off('error', onError);
      stream.pause();
      done(Buffer.concat(chunks).toString('utf8'));
    };
    const onError = (error: Error): void => {
      if (timer) clearTimeout(timer);
      fail(error);
    };
    const onData = (chunk: Buffer | string): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      chunks.push(Buffer.from(chunk));
    };
    stream.on('data', onData);
    stream.once('end', finish);
    stream.once('error', onError);
    if (!patient) timer = setTimeout(finish, firstByteMs);
  });
}

const firstLine = (text: string): string => {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
};

/** `queek tools`: the instructions block (when the server sent any), then one line per tool. */
export function describeToolList(instructions: string | null, tools: McpTool[]): string {
  const lines = tools.map((tool) => `${tool.name}  ${firstLine(tool.description)}`.trimEnd());
  return instructions ? [`Queek OS instructions\n---------------------\n${instructions}\n`, ...lines].join('\n') : lines.join('\n');
}

/** `queek tools <name>`: the tool's full description and input schema. */
export function describeTool(tool: McpTool): string {
  return `${tool.name}\n\n${tool.description.trim()}\n\nInput schema:\n${JSON.stringify(tool.inputSchema, null, 2)}`;
}

/** The named tool, or an error that lists close matches. */
export function findTool(tools: McpTool[], name: string): McpTool {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool) return tool;
  const near = nearMatches(name, tools.map((candidate) => candidate.name));
  throw new Error(`There is no tool called ${name}.${near.length > 0 ? ` Did you mean: ${near.join(', ')}?` : ' Run `queek tools` to see them all.'}`);
}
