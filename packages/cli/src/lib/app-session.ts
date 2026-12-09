import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ApiError, DeniedError, DeveloperApi, LoginNeededError, type AuthContext, type TokenPair } from './app-api.js';
import {
  LOGIN_SCOPE,
  apiBase,
  automationToken,
  readSession,
  sessionExpired,
  sessionFromPair,
  writeSession,
  type CliSession,
} from './app-auth.js';
/**
 * Whether this shell can plausibly open a browser the person can see. False
 * in sandboxes and CI-like shells (no TTY, CI set, SSH without a display, no
 * opener installed), where the device code is the right default. Pure over
 * its inputs so it is testable.
 */
export function canOpenBrowser(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  tty: boolean = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  hasCommand: (name: string) => boolean = commandOnPath,
): boolean {
  if (!tty) return false;
  if (env.CI !== undefined && env.CI !== '' && env.CI !== 'false' && env.CI !== '0') return false;
  if (env.BROWSER === 'none') return false;
  if (platform === 'win32') return true;
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  if (platform === 'darwin') return true;
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  return hasCommand('xdg-open');
}

function commandOnPath(name: string): boolean {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter((dir) => dir !== '');
  return dirs.some((dir) => existsSync(join(dir, name)));
}

/**
 * Open a URL in the person's browser (the OAuth approve step). Platform
 * opener via stdlib only — no extra dependency, no headless guessing.
 * `onError` reports an opener that failed to start; without it a failure
 * stays loud. (lib/browser.ts is unrelated: it launches Playwright for
 * screenshots.)
 */
export function openUrl(url: string, onError?: (error: Error) => void): void {
  // Windows: `start` is a cmd builtin (no start.exe to spawn), and routing a
  // URL through cmd would let `&`/`|` in it run commands; the URL protocol
  // handler takes it as one plain argument.
  const [opener, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : ['xdg-open', [url]];
  const child = spawn(opener, args, { detached: true, stdio: 'ignore' });
  if (onError) child.once('error', onError);
  child.unref();
}

/** Opens the device approval link; null prints it only. */
export type LinkOpener = ((url: string, onError: (error: Error) => void) => void) | null;

export interface FlowIO {
  log: (line: string) => void;
  logError: (line: string) => void;
  debug: (line: string) => void;
}

const base64url = (buffer: Buffer): string =>
  buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * Wait on an already-bound loopback server for the `?code=` redirect the
 * dashboard approval sends back. The server stays bound from authorize to
 * callback — no close-then-rebind on the ephemeral port for another
 * process to win.
 */
function waitForCode(server: Server, redirectUri: string, state: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      finish(() => reject(new Error('Timed out waiting for the dashboard approval (5 minutes).')));
    }, timeoutMs);
    timer.unref();
    const finish = (task: () => void): void => {
      clearTimeout(timer);
      server.removeListener('request', onRequest);
      server.removeListener('error', onError);
      server.close();
      task();
    };
    const onRequest = (request: IncomingMessage, response: ServerResponse): void => {
      const url = new URL(request.url ?? '/', redirectUri);
      if (url.pathname !== '/callback') {
        response.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get('code');
      const returned = url.searchParams.get('state');
      const error = url.searchParams.get('error');
      response.writeHead(200, { 'content-type': 'text/html' }).end(
        '<html><body><p>You are logged in — return to the terminal.</p></body></html>',
      );
      if (returned !== state) finish(() => reject(new Error('The login reply did not match this attempt (state mismatch) — try again.')));
      else if (typeof code === 'string' && code !== '') finish(() => resolve(code));
      else finish(() => reject(new Error(error ? `The dashboard refused the login (${error}).` : 'The dashboard sent back no code.')));
    };
    const onError = (error: Error): void => {
      finish(() => reject(error));
    };
    server.on('request', onRequest);
    server.on('error', onError);
  });
}

/**
 * Browser login through `oauth/authorize` with a loopback redirect (RFC
 * 8252). Returns the saved session's storage for the receipt.
 */
export async function browserLogin(
  api: DeveloperApi,
  io: FlowIO,
  open: (url: string, onError: (error: Error) => void) => void = openUrl,
): Promise<'keychain' | 'file'> {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const state = base64url(randomBytes(16));
  // Bound once and kept bound: the same live server serves the callback,
  // so nothing can take the ephemeral port between authorize and approval.
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('Could not bind the loopback login redirect.');
  }
  const port = (address as { port: number }).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  let code: string;
  try {
    // The authorize request (client_id, redirect_uri, response_type=code, S256
    // challenge, scope, state) goes to the API server to server; the browser
    // opens only the dashboard page it answers.
    const approveUrl = await api.authorizationUrl({
      client_id: 'cli',
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: LOGIN_SCOPE,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
    const waiting = waitForCode(server, redirectUri, state, 5 * 60_000);
    io.log(`Opening the browser to approve this login:\n\n  ${approveUrl}\n`);
    // An opener that cannot start ends the wait, so the caller falls back to the device code.
    open(approveUrl, (error: Error) => server.emit('error', error));
    code = await waiting;
  } finally {
    server.close();
  }
  const pair = await api.oauthToken({ code, code_verifier: verifier, redirect_uri: redirectUri });
  const stored = await writeSession(sessionFromPair(pair));
  io.log(`Logged in (session stored in ${stored === 'keychain' ? 'the OS keychain' : 'a 0600 session file'}).`);
  return stored;
}

/** Injectable clock so the backoff is testable without real minutes. */
export interface DeviceClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realClock: DeviceClock = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise((done) => setTimeout(done, ms)),
};

/**
 * Headless device fallback: the dashboard approves the shown user code; the
 * poll returns the token pair once, single-use. RFC 8628 §3.5:
 * `slow_down`/429 grows the interval by 5s (capped) and the poll keeps
 * waiting until expiry — neither ever throws. The prefilled link
 * (`verification_uri_complete`, RFC 8628 §3.3.1) prints first and opens in
 * the browser when one can open here (a TTY, not CI); the code stays printed
 * for a server that sends no such link or a page that does not fill it in.
 */
export async function deviceLogin(
  api: DeveloperApi,
  io: FlowIO,
  clock: DeviceClock = realClock,
  open: LinkOpener = canOpenBrowser() ? openUrl : null,
): Promise<'keychain' | 'file'> {
  const issued = await api.deviceCode();
  const link = issued.verification_uri_complete;
  if (link === undefined) {
    io.log(`Open ${issued.verification_uri} and enter code:\n\n  ${issued.user_code}\n`);
  } else {
    io.log(`Approve this sign-in here (the code is filled in):\n\n  ${link}\n\nCode: ${issued.user_code} (enter it at ${issued.verification_uri} if the page asks)\n`);
    if (open) {
      io.log('Opening it in your browser…');
      open(link, (error: Error) => io.debug(`could not open the browser (${error.message}); use the link above.`));
    }
  }
  const deadline = clock.now() + issued.expires_in * 1000;
  let step = Math.max(1, issued.interval) * 1000;
  for (;;) {
    await clock.sleep(step);
    // deviceStatus ends the wait itself: DeniedError on dashboard deny
    // (RFC 8628 access_denied), expired message on 404/expired_token. The
    // server computes the slow_down backoff (interval seconds when the body
    // carries it, else +5s); a transient 5xx waits out the step like any
    // other non-answer — only deny, expiry and 4xx abort the login.
    const pair: TokenPair | null = await api.deviceStatus(issued.device_code, {
      onSlowDown: (serverIntervalSec?: number) => {
        const grown = serverIntervalSec !== undefined && serverIntervalSec > 0 ? serverIntervalSec * 1000 : step + 5000;
        step = Math.min(grown, 30_000);
      },
    }).catch((error: Error) => {
      if (error instanceof DeniedError) throw new Error('Sign-in was denied in the dashboard.');
      if (error instanceof ApiError) {
        if (error.status >= 500) {
          io.debug(`device poll: transient ${error.status} (${error.message}); waiting.`);
          return null;
        }
        throw error;
      }
      io.debug(`device poll: ${error.message}`);
      return null;
    });
    if (pair) {
      const stored = await writeSession(sessionFromPair(pair));
      io.log(`Logged in (session stored in ${stored === 'keychain' ? 'the OS keychain' : 'a 0600 session file'}).`);
      return stored;
    }
    if (clock.now() > deadline) throw new Error('The code expired before approval — run the login again for a fresh one.');
  }
}

export interface SessionOptions extends FlowIO {
  /** Skip the browser even when one could open (`--no-browser`). */
  noBrowser: boolean;
}

/**
 * What every authenticated command runs on: the CI automation token untouched
 * (no login ever attempted), otherwise a developer session — refreshed when
 * stale, auto-created by sign-in when missing. Throws LoginNeededError (with
 * the exact next step) when sign-in is impossible here.
 */
export async function resolveSession(options: SessionOptions): Promise<{ api: DeveloperApi; kind: 'automation' | 'user' }> {
  const base = apiBase();
  const auto = automationToken();
  if (auto) {
    options.debug('auth: automation token');
    const api = new DeveloperApi(base, { getAuth: async (): Promise<AuthContext> => ({ token: auto, kind: 'automation' }) });
    return { api, kind: 'automation' };
  }

  const api = new DeveloperApi(base);
  return { api: withSession(api, await currentSession(api, options)), kind: 'user' };
}

/**
 * The person's session: the stored one when fresh, refreshed when stale
 * (one attempt), otherwise a new sign-in.
 */
async function currentSession(api: DeveloperApi, options: SessionOptions): Promise<CliSession> {
  const found = await readSession();
  if (found && !sessionExpired(found.session)) {
    options.debug(`auth: session (${found.source})`);
    return found.session;
  }
  if (found) {
    try {
      return await refreshSession(api, found.session);
    } catch (error) {
      options.debug(`auth: refresh refused (${(error as Error).message}); signing in.`);
    }
  }
  return signIn(api, options);
}

/**
 * The bearer for the merchant MCP: always the person's own session, never the
 * CI automation token (that one acts for a single app). Same refresh and
 * sign-in rules as every other command.
 */
export async function resolveTokens(options: SessionOptions): Promise<TokenSource> {
  const api = new DeveloperApi(apiBase());
  return sessionTokens(api, await currentSession(api, options));
}

/**
 * The stored developer session's API, refreshed when stale — never a
 * sign-in. Null when nothing is stored or the refresh is refused (the
 * caller says "not logged in"). For read-only status checks.
 */
export async function storedSessionApi(): Promise<DeveloperApi | null> {
  const found = await readSession();
  if (!found) return null;
  const api = new DeveloperApi(apiBase());
  let session = found.session;
  if (sessionExpired(session)) {
    try {
      session = await refreshSession(api, session);
    } catch {
      return null;
    }
  }
  return withSession(api, session);
}

/** Refresh a session in place; throws LoginNeededError when the grant is dead. */
export async function refreshSession(api: DeveloperApi, session: CliSession): Promise<CliSession> {
  let pair: TokenPair;
  try {
    pair = await api.refreshTokens(session.refresh_token);
  } catch (error) {
    throw new LoginNeededError(`The saved session expired and would not refresh (${(error as Error).message}) — run \`queek auth login\` again.`);
  }
  const fresh = sessionFromPair(pair);
  await writeSession(fresh);
  return fresh;
}

/** A live bearer for the person's session: refreshed before it dies, and on demand after a 401. */
export interface TokenSource {
  token: () => Promise<string>;
  refresh: () => Promise<string>;
  /** The scopes the stored session was granted (empty when the server did not say). */
  scope: () => string;
}

function sessionTokens(api: DeveloperApi, initial: CliSession): TokenSource {
  let current = initial;
  return {
    token: async (): Promise<string> => {
      if (sessionExpired(current)) current = await refreshSession(api, current);
      return current.access_token;
    },
    refresh: async (): Promise<string> => {
      current = await refreshSession(api, current);
      return current.access_token;
    },
    scope: () => current.scope,
  };
}

function withSession(api: DeveloperApi, initial: CliSession): DeveloperApi {
  const tokens = sessionTokens(api, initial);
  return new DeveloperApi(apiBase(), {
    getAuth: async (): Promise<AuthContext> => ({ token: await tokens.token(), kind: 'user' }),
    onRefresh: tokens.refresh,
  });
}

async function signIn(api: DeveloperApi, options: SessionOptions): Promise<CliSession> {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!interactive) {
    throw new LoginNeededError(
      'Not logged in and this shell is not interactive — set QUEEK_APP_AUTOMATION_TOKEN (CI) or run `queek auth login` (it uses a device code here).',
    );
  }
  if (options.noBrowser) {
    await deviceLogin(api, options, realClock, null);
  } else if (!canOpenBrowser()) {
    await deviceLogin(api, options);
  } else {
    try {
      await browserLogin(api, options);
    } catch (error) {
      // A browser that cannot open is not a failed login — fall through to
      // the headless flow rather than stranding SSH users.
      options.logError(`Browser login did not complete (${(error as Error).message}); falling back to the device code.`);
      await deviceLogin(api, options);
    }
  }
  const saved = await readSession();
  if (!saved) throw new LoginNeededError('Sign-in finished but no session was stored — run `queek auth login` again.');
  return saved.session;
}
