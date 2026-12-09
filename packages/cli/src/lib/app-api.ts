import { LOGIN_SCOPE } from './app-auth.js';
import type { AppManifest } from './app-manifest.js';

/**
 * The developer API the `app` commands talk to.
 *
 * Two routers on one host (`QUEEK_API_BASE`): vendor API at
 * `{base}/api/v1/biz/...`, OAuth at `{base}/oauth/...` (no /api prefix).
 * Every vendor response wears the `{status, message, data}` envelope; OAuth
 * failures wear `{error, error_description}`.
 *
 * Auth kinds: a CI automation token (`QUEEK_APP_AUTOMATION_TOKEN`, per-app,
 * dashboard-minted) is used as-is — a 403 names the app + action instead of
 * dumping the envelope. A developer session refreshes its 60-minute access
 * token transparently (pre-expiry + one retry on 401).
 */

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type AuthKind = 'automation' | 'user';

export interface AuthContext {
  token: string;
  kind: AuthKind;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
    /** The server's id for this request (X-Request-Id header, else body.request_id), for support. */
    readonly requestId?: string,
  ) {
    super(message);
  }
}

/**
 * The message to print for a failure: the sentence, plus the request id on
 * its own line when the server sent one. Never carries a token or any body.
 */
export function errorText(error: Error): string {
  return error.message + (error instanceof ApiError ? requestIdLine(error.requestId) : '');
}

/** What a failed command prints and exits with: 2 when the person must log in first, 1 for anything else. */
export function failure(error: unknown): { message: string; exit: number } {
  return { message: errorText(error as Error), exit: error instanceof LoginNeededError ? 2 : 1 };
}

/** `\nRequest id: …` for appending to a failure sentence; empty when the server sent none. */
export function requestIdLine(requestId: string | undefined): string {
  return requestId ? `\nRequest id: ${requestId}` : '';
}

function requestIdOf(headers: Headers | undefined, body: unknown): string | undefined {
  const fromHeader = headers?.get('x-request-id');
  if (fromHeader) return fromHeader;
  if (body !== null && typeof body === 'object') {
    const fromBody = (body as Record<string, unknown>).request_id;
    if (typeof fromBody === 'string' && fromBody !== '') return fromBody;
  }
  return undefined;
}

/** A 401/403 under an automation token: wrong app or beyond its grant (never a dead session). */
export class AutomationTokenError extends ApiError {}

/** The session is gone (refresh refused): the user must log in again. */
export class LoginNeededError extends Error {}

/** The dashboard user denied the device approval (RFC 8628 §3.5 access_denied). */
export class DeniedError extends ApiError {}

export interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  /** RFC 8628 §3.3.1: the verification page with the user code filled in. Older servers do not send it. */
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
}

export interface TestStore {
  /** Internal id (lets the dashboard switch into the store). */
  id: number;
  p_id: number;
  name: string;
  slug: string;
  /** The store's public URL (verified custom domain wins) — served, never constructed here. */
  storefront_url: string | null;
}

/**
 * A developer-owned dev store: `is_test` plus the
 * `is_dev_store` flag, standalone (`test_of_vendor_id` NULL) — never a mode
 * of a merchant's live store. The preview URL is built from `admin_url`,
 * served here, never constructed in commands.
 */
export interface DevStore {
  id: number;
  p_id: number;
  name: string;
  slug: string;
  storefront_url: string | null;
  admin_url: string | null;
  /** Test data: none | queued | running | done | failed (served; absent on older servers). */
  test_data_status?: string | null;
  created_at: string | null;
}

/**
 * A dev store as the creation call returns it: the only payload the CLI keeps
 * a storefront password from. List rows never carry it here (the client
 * drops it), so no later run can print it.
 */
export type CreatedDevStore = DevStore & { storefront_password?: string };

export interface AppVersion {
  version: string;
  sequence: number;
  review_status: string;
  /** The reviewer's (or the withdraw) note on this version; null when there is none. */
  review_note: string | null;
  changelog: string | null;
  current: boolean;
  created_at: string | null;
}

export interface DeployOptions {
  /** Optional X.Y.Z name (`--version`); absent → the API assigns the next patch. */
  version?: string;
  /** Optional release note (`--message`). */
  message?: string;
  /** Create the version without releasing it (`--no-release`). */
  noRelease?: boolean;
}

export interface DeployResult {
  p_id: string;
  slug: string;
  name: string;
  version: string;
  sequence: number;
  review_status: string;
  /** `released` by default; `in_review` when the version needs admin review first. */
  status: 'released' | 'in_review' | 'created';
  /** True when the manifest was identical: no version was cut. */
  unchanged: boolean;
  /** Shown ONCE on first registration — never returned again. */
  signing_secret?: string;
  /** What this version adds that needs review (server labels, cleaned); absent when the server names none. */
  review_additions?: string[];
}

export interface ReleaseResult {
  /** `released` (serving now) or `in_review` (releases when approved). */
  status: 'released' | 'in_review';
  version: string | null;
  sequence: number | null;
  /** What this version adds that needs review (server labels, cleaned); absent when the server names none. */
  review_additions?: string[];
}

/**
 * The gated outcome, when the server requires an explicit submit before a
 * release: HTTP 409 `{status:"failed", error_type:"review_required", ...,
 * data:{version, sequence, submission_url}}` — no top-level `code`. A normal
 * outcome, never an ApiError: the version waits in development for
 * `queek app submit`.
 */
export interface ReviewRequired {
  status: 'review_required';
  version: string;
  sequence: number;
  submission_url: string | null;
  /** What this version adds that needs review (server labels, cleaned); absent when the server names none. */
  review_additions?: string[];
}

/** One readiness probe. `label`/`message` are the server-written sentences; older servers send neither. */
export interface SubmissionCheck {
  key: string;
  level: string;
  ok: boolean;
  detail: unknown;
  at: string;
  label?: string;
  message?: string | null;
}

/** Attestation block of the checklist (all fields optional here). */
export interface SubmissionAttestation {
  required: boolean;
  items: Array<{ key: string; text: string }>;
}

/** GET …/versions/{sequence}/submission. */
export interface SubmissionChecklist {
  version: string;
  sequence: number;
  review_status: string;
  checks: SubmissionCheck[];
  review_note?: string | null;
  submitted?: unknown;
  attestation?: SubmissionAttestation;
  thread?: ReviewThreadEntry[];
}

/** One review-thread message: `from` is 'developer' or 'queek' (reviewers are never named). */
export interface ReviewThreadEntry {
  from: string;
  body: string | null;
  /** A reviewer's answer written onto this message, when there is one. */
  answer: string | null;
  createdAt: string | null;
}

/** POST …/versions/{sequence}/submit body. */
export interface SubmitBody {
  test_instructions: string;
  screencast_url: string;
  contact_email: string;
  emergency_contact: { email: string; phone?: string };
  acknowledged_warnings: string[];
  attestation?: { items: string[] };
}

/** One per-key submit refusal. */
export interface SubmitFailure {
  key: string;
  reason: string;
}

/** A thrown API failure, decoded for commands (error_type vs error_code matter). */
export interface ApiFailure {
  status: number;
  message: string;
  errorType?: string;
  errorCode?: string;
  failures: SubmitFailure[];
  data: Record<string, unknown>;
  requestId?: string;
}

/** Labels printed before the line folds the rest into "and N more". */
const REVIEW_ADDITIONS_SHOWN = 5;
// Control characters, line/paragraph separators and bidirectional overrides.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]+/g;

/** Server-written text made safe for one terminal line: unsafe characters become a space, whitespace runs collapse. */
export function cleanText(text: string): string {
  return text.replace(UNSAFE_TEXT, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The labels of `data.review_additions` (`[{facet, label}]`): only string
 * labels, treated as untrusted text (unsafe characters become a space, runs of
 * whitespace collapse), blank ones dropped. A missing or malformed field is an
 * empty list.
 */
export function reviewAdditionsOf(data: unknown): string[] {
  const rows = typeof data === 'object' && data !== null ? (data as Record<string, unknown>).review_additions : undefined;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => {
    const label = typeof row === 'object' && row !== null ? (row as Record<string, unknown>).label : undefined;
    const clean = typeof label === 'string' ? cleanText(label) : '';
    return clean === '' ? [] : [clean];
  });
}

/** `It adds: a, b` (at most five labels, then `and N more`), or null when there is nothing to name. */
export function reviewAdditionsLine(labels: string[] | undefined): string | null {
  if (!labels || labels.length === 0) return null;
  const shown = labels.slice(0, REVIEW_ADDITIONS_SHOWN).join(', ');
  const more = labels.length - REVIEW_ADDITIONS_SHOWN;
  return `It adds: ${shown}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Pull the gated outcome out of a thrown error, if it is one. */
export function reviewRequiredOf(error: unknown): ReviewRequired | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = (error.body ?? {}) as Record<string, unknown>;
  if (body.error_type !== 'review_required') return null;
  const data = (body.data ?? {}) as Record<string, unknown>;
  const additions = reviewAdditionsOf(data);
  return {
    status: 'review_required',
    version: typeof data.version === 'string' ? data.version : '',
    sequence: typeof data.sequence === 'number' ? data.sequence : 0,
    submission_url: typeof data.submission_url === 'string' ? data.submission_url : null,
    ...(additions.length > 0 ? { review_additions: additions } : {}),
  };
}

/** Decode a thrown submit/release failure for clear command messages. */
export function apiFailureOf(error: unknown): ApiFailure | null {
  if (!(error instanceof ApiError)) return null;
  const body = (error.body ?? {}) as Record<string, unknown>;
  const data = (body.data ?? {}) as Record<string, unknown>;
  const failures = Array.isArray(data.failures)
    ? (data.failures as Array<Record<string, unknown>>).map((row) => ({
        key: typeof row.key === 'string' ? row.key : 'unknown',
        reason: typeof row.reason === 'string' ? row.reason : 'unknown',
      }))
    : [];
  return {
    status: error.status,
    message: error.message,
    ...(typeof body.error_type === 'string' ? { errorType: body.error_type } : {}),
    ...(typeof body.error_code === 'string' ? { errorCode: body.error_code } : {}),
    ...(error.requestId ? { requestId: error.requestId } : {}),
    failures,
    data: data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {},
  };
}

export interface AppConfig {
  p_id: string;
  slug: string;
  version: string;
  sequence: number;
  review_status: string;
  manifest: Record<string, unknown>;
}

export interface DevInstallResult {
  installation_p_id: string;
  store_p_id: number;
  app_p_id: string;
  status: string;
  installed_version: string;
  /** Served when the API attaches them; the CLI never constructs dashboard/store URLs itself. */
  admin_url?: string;
  storefront_url?: string;
  /** Served preview URL; the CLI rebuilds it from admin_url+slug only as fallback. */
  preview_url?: string;
}

const VENDOR_PREFIX = '/api/v1/biz/vendor/developer';
const OAUTH_PREFIX = '/oauth';

/**
 * Production Developer dashboard. Every dashboard link assumes production,
 * even under a different QUEEK_API_BASE.
 */
export const DASHBOARD_URL = 'https://dashboard.usequeek.com';

/** The value when it is an absolute http(s) URL (safe to hand to the OS opener), else null. */
function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed = new URL(value);
    // The parsed form: what is printed and opened is exactly what was checked.
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function messageOf(body: unknown, status: number): string {
  if (body !== null && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    // OAuth failures: {error, error_description} — the description is the sentence.
    if (typeof record.error_description === 'string' && record.error_description !== '') return record.error_description;
    if (typeof record.message === 'string' && record.message !== '') return record.message;
    if (typeof record.error === 'string' && record.error !== '') return record.error;
  }
  return `Request failed with status ${status}.`;
}

export interface ClientOptions {
  fetchImpl?: FetchImpl;
  /** Current bearer + kind. Called per request so refreshes apply immediately. */
  getAuth?: () => Promise<AuthContext>;
  /** Force a session refresh; return the fresh access token or throw LoginNeededError. */
  onRefresh?: () => Promise<string>;
}

export class DeveloperApi {
  private readonly fetchImpl: FetchImpl;
  private readonly getAuth: () => Promise<AuthContext>;
  private readonly onRefresh?: () => Promise<string>;

  constructor(
    private readonly base: string,
    options: ClientOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.getAuth = options.getAuth ?? (async () => { throw new LoginNeededError('Not logged in — run `queek auth login` first.'); });
    this.onRefresh = options.onRefresh;
  }

  private async raw(url: string, init: RequestInit): Promise<{ status: number; body: unknown; requestId?: string }> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, init);
    } catch (error) {
      throw new ApiError(`Cannot reach ${this.base}: ${(error as Error).message}`, 0, null);
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body, requestId: requestIdOf(response.headers, body) };
  }

  /**
   * One vendor call: bearer from the session layer, `{data}` unwrapped.
   * Auth failures never trigger a login here: a user 401 refreshes once and
   * retries; an automation 401/403 means the token is outside its app's
   * grant and is worded as such (with the app slug when the call names one).
   * `action` words the refusal ("deploying", "releasing version 1.2.0 of", ...).
   */
  private async vendor<T>(
    method: string,
    path: string,
    action: string,
    body?: unknown,
    appSlug?: string,
    headers?: Record<string, string>,
  ): Promise<{ data: T; message: string; status: number; meta: Record<string, unknown> }> {
    const automationRefusal = (status: number, raw: unknown, requestId?: string): AutomationTokenError => {
      const detail = messageOf(raw, status);
      const scope = appSlug ? `it only works for app '${appSlug}'s deploy, versions, release and submit` : 'it only works for its own app';
      return new AutomationTokenError(`This automation token can't do that — ${scope}. (Server: ${detail})`, status, raw, requestId);
    };
    const attempt = async (token: string, kind: AuthKind, retried: boolean): Promise<{ data: unknown; message: string; status: number; meta: Record<string, unknown> }> => {
      // A FormData body (file upload) sets its own multipart content type.
      const multipart = body instanceof FormData;
      const { status, body: raw, requestId } = await this.raw(`${this.base}${VENDOR_PREFIX}${path}`, {
        method,
        headers: {
          ...(multipart ? {} : { 'content-type': 'application/json' }),
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          ...(headers ?? {}),
        },
        body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
      });
      // Scoping moved into Sanctum's token resolution: an automation token
      // outside its app's allowed routes reads as 401, same as a dead
      // developer session — but the two mean opposite things, so they split
      // here and never meet a browser login.
      if (status === 401 && kind === 'automation') throw automationRefusal(status, raw, requestId);
      // One transparent refresh-and-retry on 401 (user sessions only): a
      // second 401 throws below instead of looping.
      if (status === 401 && kind === 'user' && !retried && this.onRefresh) {
        const fresh = await this.onRefresh();
        return attempt(fresh, kind, true);
      }
      if (status === 403 && kind === 'automation') throw automationRefusal(status, raw, requestId);
      if (status < 200 || status >= 300) throw new ApiError(messageOf(raw, status), status, raw, requestId);
      const envelope = (raw ?? {}) as { data?: unknown; message?: unknown; meta?: unknown };
      const meta = envelope.meta !== null && typeof envelope.meta === 'object' && !Array.isArray(envelope.meta) ? (envelope.meta as Record<string, unknown>) : {};
      return { data: envelope.data ?? null, message: typeof envelope.message === 'string' ? envelope.message : '', status, meta };
    };

    const auth = await this.getAuth();
    const { data, message, status, meta } = await attempt(auth.token, auth.kind, false);
    return { data: data as T, message, status, meta };
  }

  // ── OAuth (web router, unauthenticated except by code/verifier) ──

  /**
   * Create the browser sign-in request server to server: the authorize
   * parameters go in a POST body and the API answers the dashboard consent
   * page address (`connect?req=`), so the browser opens only the dashboard,
   * never an API address carrying the OAuth parameters.
   */
  async authorizationUrl(params: Record<string, string>): Promise<string> {
    const { status, body } = await this.raw(`${this.base}${OAUTH_PREFIX}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(params),
    });
    if (status < 200 || status >= 300) throw new ApiError(messageOf(body, status), status, body);
    const url = httpUrl((body as { authorization_url?: unknown } | null)?.authorization_url);
    if (url === null) throw new ApiError('The authorize endpoint returned no sign-in page address.', status, body);
    return url;
  }

  /** Issue a headless device pair. */
  async deviceCode(): Promise<DeviceCode> {
    const { status, body } = await this.raw(`${this.base}${OAUTH_PREFIX}/device/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ client_id: 'cli', scope: LOGIN_SCOPE }),
    });
    if (status < 200 || status >= 300) throw new ApiError(messageOf(body, status), status, body);
    const record = body as Record<string, unknown>;
    if (typeof record.device_code !== 'string' || typeof record.user_code !== 'string' || typeof record.verification_uri !== 'string') {
      throw new ApiError('The device endpoint returned an unexpected shape.', status, body);
    }
    const complete = httpUrl(record.verification_uri_complete);
    return {
      device_code: record.device_code,
      user_code: record.user_code,
      verification_uri: record.verification_uri,
      ...(complete !== null ? { verification_uri_complete: complete } : {}),
      expires_in: typeof record.expires_in === 'number' ? record.expires_in : 600,
      interval: typeof record.interval === 'number' ? record.interval : 5,
    };
  }

  /**
   * Poll until approval: 202 pending → null,
   * 200 → token pair, 403 access_denied → DeniedError (user denied, stop
   * polling), 404 / expired_token → expired message (fetch a fresh code).
   * RFC 8628 §3.5 `slow_down` (usually 400) and the 429 throttle are NOT
   * errors: they report through `onSlowDown` and read as null (keep polling,
   * slower) — throwing on them would end a login that is still valid.
   */
  async deviceStatus(deviceCode: string, hooks?: { onSlowDown?: (serverIntervalSec?: number) => void }): Promise<TokenPair | null> {
    const { status, body } = await this.raw(`${this.base}${OAUTH_PREFIX}/device/status?code=${encodeURIComponent(deviceCode)}`, {
      headers: { accept: 'application/json' },
    });
    if (status === 202) return null;
    const errorCode = (body as { error?: unknown } | null)?.error;
    if (errorCode === 'slow_down' || status === 429) {
      // The server computes the backoff (slow_down carries `interval`,
      // seconds, like the device-code issue); absent, the caller falls back
      // to +5s per RFC 8628 §3.5.
      const interval = (body as { interval?: unknown } | null)?.interval;
      hooks?.onSlowDown?.(typeof interval === 'number' ? interval : undefined);
      return null;
    }
    if (errorCode === 'access_denied') {
      throw new DeniedError('Sign-in was denied in the dashboard.', status, body);
    }
    if (status === 404 || errorCode === 'expired_token') {
      throw new ApiError('Code expired or already used — run `queek auth login` again.', status, body);
    }
    if (status < 200 || status >= 300) throw new ApiError(messageOf(body, status), status, body);
    return tokenPairOf(body, status);
  }

  /**
   * PKCE code-for-token exchange. Sent WITHOUT client_secret on purpose: the
   * CLI is a public native client (RFC 8252) — a secret baked into npm
   * tarballs is not a secret.
   */
  async oauthToken(input: { code: string; code_verifier: string; redirect_uri: string }): Promise<TokenPair> {
    return this.tokenGrant({
      grant_type: 'authorization_code',
      client_id: 'cli',
      code: input.code,
      code_verifier: input.code_verifier,
      redirect_uri: input.redirect_uri,
    });
  }

  /** Rotate a refresh token into a fresh pair. */
  async refreshTokens(refreshToken: string): Promise<TokenPair> {
    return this.tokenGrant({ grant_type: 'refresh_token', client_id: 'cli', refresh_token: refreshToken });
  }

  private async tokenGrant(params: Record<string, string>): Promise<TokenPair> {
    const form = new URLSearchParams(params);
    const { status, body } = await this.raw(`${this.base}${OAUTH_PREFIX}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
    });
    if (status < 200 || status >= 300) throw new ApiError(messageOf(body, status), status, body);
    return tokenPairOf(body, status);
  }

  /**
   * Best-effort revoke for `auth logout`. The
   * `cli` client is public (PKCE, no secret), so this succeeds secretless —
   * but logout never depends on it: the caller always clears local creds.
   */
  async revokeToken(token: string): Promise<boolean> {
    const { status } = await this.raw(`${this.base}${OAUTH_PREFIX}/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ client_id: 'cli', token }),
    });
    return status >= 200 && status < 300;
  }

  // ── Developer surface (vendor router, bearer) ──

  /**
   * Deploy: POST /apps `{manifest, version?, message?, no_release?}` →
   * 201 (new app) or 200, never 202. `message` alone: the server treats it
   * as the changelog alias (message wins when both are sent), so one field
   * is enough. Default deploy RELEASES through the release policy (first
   * listing → in_review, harmless N+1 on an approved app → released);
   * `no_release: true` holds the version in development (created). The
   * outcome is `data.status` — never the HTTP code.
   */
  async deploy(manifest: AppManifest, options: DeployOptions = {}): Promise<DeployResult | ReviewRequired> {
    let data: Record<string, unknown>;
    let message: string;
    let httpStatus: number;
    try {
      const answered = await this.vendor<Record<string, unknown>>(
        'POST',
        '/apps',
        'deploying this app',
        {
          manifest,
          ...(options.version !== undefined ? { version: options.version } : {}),
          ...(options.message !== undefined ? { message: options.message } : {}),
          ...(options.noRelease ? { no_release: true } : {}),
        },
        manifest.slug,
      );
      data = answered.data;
      message = answered.message;
      httpStatus = answered.status;
    } catch (error) {
      // Gated outcome, not a failure: the version waits in development for
      // `queek app submit`. Anything else rethrows.
      const gated = reviewRequiredOf(error);
      if (gated) return gated;
      throw error;
    }
    const version = (data.version ?? {}) as Record<string, unknown>;
    const unchanged = data.unchanged === true || /no changes/i.test(message);
    const reviewStatus = version.review_status as string;
    // The contract guarantees data.status (released|in_review|created):
    // an answer without one is a server fault, and 'released' would
    // be the most dangerous guess — fail loudly instead.
    if (data.status !== 'released' && data.status !== 'in_review' && data.status !== 'created') {
      throw new ApiError('Unexpected deploy response from Queek — no status (expected released|in_review|created).', httpStatus, data);
    }
    const status = data.status;
    const additions = reviewAdditionsOf(data);
    return {
      p_id: data.p_id as string,
      slug: data.slug as string,
      name: data.name as string,
      version: version.version as string,
      sequence: version.sequence as number,
      review_status: reviewStatus,
      status,
      unchanged,
      ...(typeof data.signing_secret === 'string' ? { signing_secret: data.signing_secret } : {}),
      ...(additions.length > 0 ? { review_additions: additions } : {}),
    };
  }

  /** One page of owned test stores. */
  async testStores(page = 1): Promise<{ data: TestStore[]; total: number }> {
    const { data } = await this.vendor<{ data: TestStore[]; meta: { total: number } }>(
      'GET',
      `/test-stores?per_page=50&page=${page}`,
      'listing test stores',
    );
    return { data: data.data, total: data.meta.total };
  }

  /** One page of owned dev stores. */
  async devStoresPage(page = 1): Promise<{ data: DevStore[]; total: number }> {
    const { data } = await this.vendor<{ data: DevStore[]; meta?: { total?: number } }>(
      'GET',
      `/dev-stores?per_page=50&page=${page}`,
      'listing dev stores',
    );
    const total = typeof data.meta?.total === 'number' ? data.meta.total : data.data.length;
    // The list rows carry the storefront password for the owner; the CLI
    // shows it once, at creation, so it is dropped before anything can print it.
    return { data: data.data.map(withoutStorefrontPassword), total };
  }

  /** Every owned dev store, across pages (the `--store` selector never strands large owners). */
  async devStores(): Promise<{ data: DevStore[] }> {
    const first = await this.devStoresPage(1);
    const all = [...first.data];
    const pages = Math.ceil(first.total / 50);
    for (let page = 2; page <= pages; page += 1) {
      const next = await this.devStoresPage(page);
      all.push(...next.data);
    }
    return { data: all };
  }

  /**
   * Create a dev store: POST /dev-stores
   * {name (≤60), slug?, test_data} → 201 the store incl. storefront_password.
   * Slug omitted means the server default (slugified name + "-dev");
   * taken → 422 with a suggested free slug, surfaced verbatim. The 201's
   * storefront_password is threaded through to the caller, which shows it
   * once. Idempotency-Key is fresh per creation
   * attempt; a re-run lists first and only creates when still absent —
   * list-then-create is the dedupe, not key reuse.
   */
  async createDevStore(name: string, testData: boolean, idempotencyKey: string, slug?: string): Promise<CreatedDevStore> {
    const trimmed = name.trim();
    if (trimmed === '') throw new Error('A dev store needs a name.');
    if (trimmed.length > 60) throw new Error(`Dev store name '${trimmed}' is ${trimmed.length} characters — the dashboard allows 60.`);
    const { data } = await this.vendor<CreatedDevStore>(
      'POST',
      '/dev-stores',
      `creating dev store '${trimmed}'`,
      { name: trimmed, ...(slug !== undefined && slug !== '' ? { slug } : {}), test_data: testData },
      undefined,
      { 'Idempotency-Key': idempotencyKey },
    );
    return data;
  }

  /** Every owned test store, across pages (the `--store` selector never strands large owners). */
  async allTestStores(): Promise<{ data: TestStore[]; total: number }> {
    const first = await this.testStores(1);
    const all = [...first.data];
    const pages = Math.ceil(first.total / 50);
    for (let page = 2; page <= pages; page += 1) {
      const next = await this.testStores(page);
      all.push(...next.data);
    }
    return { data: all, total: first.total };
  }

  /**
   * Install an unreviewed dev build on an owned dev store. `localPageUrl`
   * (`--use-localhost`) is sent as `local_page_url`: a loopback address the
   * dashboard embeds the app from instead of the tunnel.
   */
  async devInstall(app: string, testStorePId: number, options: { settings?: Record<string, unknown>; localPageUrl?: string } = {}): Promise<DevInstallResult> {
    const { data } = await this.vendor<DevInstallResult>(
      'POST',
      `/apps/${encodeURIComponent(app)}/dev-installs`,
      `installing a dev build of '${app}'`,
      {
        test_store_p_id: testStorePId,
        ...(options.settings !== undefined ? { settings: options.settings } : {}),
        ...(options.localPageUrl !== undefined ? { local_page_url: options.localPageUrl } : {}),
      },
      app,
    );
    return data;
  }

  /**
   * Remove an app's dev install from an owned dev store:
   * DELETE /apps/{app}/dev-installs/{test_store_p_id}, the counterpart of
   * `devInstall`. 2xx means it is gone; a 404 reaches the caller as an
   * ApiError (no such install, or an API that cannot remove one yet).
   */
  async removeDevInstall(app: string, testStorePId: number): Promise<void> {
    await this.vendor<unknown>(
      'DELETE',
      `/apps/${encodeURIComponent(app)}/dev-installs/${testStorePId}`,
      `removing the dev install of '${app}'`,
      undefined,
      app,
    );
  }

  /** Server → toml. */
  async appConfig(app: string): Promise<AppConfig> {
    const { data } = await this.vendor<AppConfig>('GET', `/apps/${encodeURIComponent(app)}/config`, `linking config of '${app}'`, undefined, app);
    return data;
  }

  /** Every version snapshot, newest first. */
  async appVersions(app: string): Promise<{ versions: AppVersion[] }> {
    const { data: rows } = await this.vendor<Record<string, unknown>[]>(
      'GET',
      `/apps/${encodeURIComponent(app)}/versions`,
      `listing versions of '${app}'`,
      undefined,
      app,
    );
    return {
      versions: rows.map((row) => ({
        version: row.version as string,
        sequence: row.sequence as number,
        review_status: row.review_status as string,
        review_note: typeof row.review_note === 'string' && row.review_note !== '' ? row.review_note : null,
        changelog: (row.changelog ?? null) as string | null,
        current: row.is_current as boolean,
        created_at: (row.created_at ?? null) as string | null,
      })),
    };
  }

  /**
   * Serve a created version: released now, or held in review. The route
   * takes the version SEQUENCE (digits only — a semver reads as 404): a
   * semver input is resolved via the versions list first. Unknown input errors listing what exists.
   */
  async releaseVersion(app: string, input: string): Promise<ReleaseResult | ReviewRequired> {
    let sequence: number;
    if (/^\d+$/.test(input)) {
      sequence = Number(input);
    } else {
      const { versions } = await this.appVersions(app);
      const found = versions.find((row) => row.version === input);
      if (!found) {
        throw new Error(
          `Unknown version '${input}' for '${app}'. Available: ${versions.map((row) => row.version).join(', ') || 'none yet — `queek app deploy` cuts the first one'}.`,
        );
      }
      sequence = found.sequence;
    }
    let data: Record<string, unknown>;
    try {
      data = (
        await this.vendor<Record<string, unknown>>(
          'POST',
          `/apps/${encodeURIComponent(app)}/versions/${sequence}/release`,
          `releasing version ${input} of '${app}'`,
          undefined,
          app,
        )
      ).data;
    } catch (error) {
      const gated = reviewRequiredOf(error);
      if (gated) return gated;
      throw error;
    }
    const status: 'released' | 'in_review' = data.status === 'in_review' ? 'in_review' : 'released';
    const additions = reviewAdditionsOf(data);
    return {
      status,
      version: typeof data.version === 'string' ? data.version : input,
      sequence: typeof data.sequence === 'number' ? data.sequence : sequence,
      ...(additions.length > 0 ? { review_additions: additions } : {}),
    };
  }

  /**
   * Mint a keypair for the app:
   * POST …/keys/generate → 201 `data.{kid, added_at, private_key}`. The
   * private PEM is shown ONCE — a replayed request answers `private_key:
   * null`, which reads as an error here (generate again instead).
   */
  async generateAppKey(app: string): Promise<{ kid: string; privateKey: string }> {
    const { data } = await this.vendor<Record<string, unknown>>('POST', `/apps/${encodeURIComponent(app)}/keys/generate`, `generating a key for '${app}'`, {}, app);
    if (typeof data.kid !== 'string' || typeof data.private_key !== 'string' || data.private_key === '') {
      throw new ApiError(`Key generation for '${app}' returned no private key — it was already shown once; generate a new key if it was lost.`, 200, data);
    }
    return { kid: data.kid, privateKey: data.private_key };
  }

  /**
   * The app's recorded public keys:
   * GET …/keys → `data.keys: [{kid, added_at}]`. `queek app dev` reads this
   * before minting so a full keyring stops with a clear message instead of
   * failing mid-flow. There is deliberately no rotate-secret wrapper: dev
   * and production share one app record, so rotation is never automatic.
   */
  async appKeys(app: string): Promise<{ kids: string[] }> {
    const { data } = await this.vendor<{ keys: Array<{ kid: string }> }>('GET', `/apps/${encodeURIComponent(app)}/keys`, `listing keys of '${app}'`, undefined, app);
    return { kids: data.keys.map((row) => row.kid) };
  }

  /**
   * Owner-only secret re-view:
   * GET …/signing-secret → `data.{signing_secret, previous_expires_at?}`.
   * Read over the signed-in developer's session — an automation token 401s
   * here by design (AutomationTokenError, never retried), so
   * `queek app dev` refuses those before calling this. There is
   * deliberately no rotate wrapper: dev and production share one app
   * record, so rotation is never automatic.
   */
  async appSigningSecret(app: string): Promise<{ secret: string; previousExpiresAt: string | null }> {
    const { data } = await this.vendor<Record<string, unknown>>(
      'GET',
      `/apps/${encodeURIComponent(app)}/signing-secret`,
      `reading the signing secret of '${app}'`,
      undefined,
      app,
    );
    if (typeof data.signing_secret !== 'string' || data.signing_secret === '') {
      throw new ApiError(`The signing secret of '${app}' was not returned — reveal it on the Developer page (your app → Credentials → Reveal).`, 200, data);
    }
    return {
      secret: data.signing_secret,
      previousExpiresAt: typeof data.previous_expires_at === 'string' ? data.previous_expires_at : null,
    };
  }

  /**
   * The signed-in developer's email: `meta.developer.email` on GET /apps
   * (a developer-scoped read the CLI token may call). Null when the server
   * sends none (an older API).
   */
  async developerEmail(): Promise<string | null> {
    const { meta } = await this.vendor<unknown>('GET', '/apps', 'reading your developer account');
    const developer = meta.developer as Record<string, unknown> | undefined;
    return typeof developer?.email === 'string' && developer.email !== '' ? developer.email : null;
  }

  /**
   * Upload the app's listing icon: POST /apps/{app}/icon, multipart field
   * `icon`. The server owns the rules (size, format, dimensions) and its
   * 422 sentence reaches the caller verbatim. 200 `data.icon_url`.
   */
  async uploadIcon(app: string, file: { bytes: Uint8Array; name: string; type: string }): Promise<{ iconUrl: string | null }> {
    const form = new FormData();
    form.append('icon', new Blob([file.bytes], { type: file.type }), file.name);
    const { data } = await this.vendor<Record<string, unknown>>('POST', `/apps/${encodeURIComponent(app)}/icon`, `uploading the icon of '${app}'`, form, app);
    return { iconUrl: typeof data?.icon_url === 'string' ? data.icon_url : null };
  }

  /**
   * Reply on a version's review thread: POST …/versions/{sequence}/thread
   * `{body}` (≤5000 chars) with a caller-owned Idempotency-Key. The server
   * refuses (422 invalid_thread_reply) until a reviewer has written.
   */
  async replyToReview(app: string, sequence: number, body: string, idempotencyKey: string): Promise<{ replyId: string; thread: ReviewThreadEntry[] }> {
    const { data } = await this.vendor<Record<string, unknown>>(
      'POST',
      `/apps/${encodeURIComponent(app)}/versions/${sequence}/thread`,
      `replying on the review of '${app}' sequence ${sequence}`,
      { body },
      app,
      { 'Idempotency-Key': idempotencyKey },
    );
    return {
      replyId: String(data.reply_id ?? ''),
      thread: Array.isArray(data.thread) ? data.thread.map(threadEntryOf) : [],
    };
  }

  /**
   * Queue (or top up) a dev store's test data: POST /dev-stores/{p_id}/test-data
   * → 202 `data.test_data_status`. A run already queued or running answers
   * 409 test_data_in_progress (an ApiError for the caller to word).
   */
  async seedDevStoreTestData(storePId: number): Promise<{ status: string }> {
    const { data } = await this.vendor<Record<string, unknown>>('POST', `/dev-stores/${storePId}/test-data`, `queueing test data for dev store ${storePId}`);
    return { status: typeof data?.test_data_status === 'string' ? data.test_data_status : 'queued' };
  }

  /**
   * Readiness checklist for one owned version: stored checks return with zero egress when fresh,
   * otherwise the server re-probes. `refresh` is the dashboard's "Check again" (POST, the
   * dev-install bucket): it re-probes now, on a development or rejected version only. `review_note`/`submitted`/`attestation`/
   * `thread` are read by exact name and defaulted when absent.
   */
  async submission(app: string, sequence: number, refresh = false): Promise<SubmissionChecklist> {
    const { data } = await this.vendor<Record<string, unknown>>(
      refresh ? 'POST' : 'GET',
      `/apps/${encodeURIComponent(app)}/versions/${sequence}/submission`,
      `${refresh ? 're-checking' : 'reading'} the submission checklist of '${app}' sequence ${sequence}`,
      undefined,
      app,
    );
    const attestation = (data.attestation ?? null) as Record<string, unknown> | null;
    return {
      version: typeof data.version === 'string' ? data.version : '',
      sequence: typeof data.sequence === 'number' ? data.sequence : sequence,
      review_status: typeof data.review_status === 'string' ? data.review_status : 'development',
      checks: (Array.isArray(data.checks) ? data.checks : []).map((row) => {
        const check = (row ?? {}) as Record<string, unknown>;
        return {
          key: typeof check.key === 'string' ? check.key : 'unknown',
          level: typeof check.level === 'string' ? check.level : 'error',
          ok: check.ok === true,
          detail: check.detail ?? null,
          at: typeof check.at === 'string' ? check.at : '',
          ...(typeof check.label === 'string' && check.label !== '' ? { label: check.label } : {}),
          ...(typeof check.message === 'string' && check.message !== '' ? { message: check.message } : {}),
        };
      }),
      ...(typeof data.review_note === 'string' ? { review_note: data.review_note } : {}),
      ...('submitted' in data ? { submitted: data.submitted } : {}),
      ...(attestation !== null
        ? {
            attestation: {
              required: attestation.required === true,
              items: (Array.isArray(attestation.items) ? attestation.items : []).map((entry) => {
                const item = (entry ?? {}) as Record<string, unknown>;
                return { key: typeof item.key === 'string' ? item.key : '', text: typeof item.text === 'string' ? item.text : '' };
              }),
            },
          }
        : {}),
      ...(Array.isArray(data.thread) ? { thread: data.thread.map(threadEntryOf) } : {}),
    };
  }

  /**
   * Explicit submit of the `{sequence}` version: 200 `data.submitted_version`. The Idempotency-Key is
   * caller-owned — fresh per logical submit, reused on retry — because a
   * replayed body under the same key answers the stored response while a
   * changed body 409s key-reuse. 409/422/429 propagate as ApiError for the
   * command to word (see apiFailureOf).
   */
  async submitVersion(
    app: string,
    sequence: number,
    body: SubmitBody,
    idempotencyKey: string,
  ): Promise<{ version: string; sequence: number; review_status: string }> {
    const { data } = await this.vendor<Record<string, unknown>>(
      'POST',
      `/apps/${encodeURIComponent(app)}/versions/${sequence}/submit`,
      `submitting '${app}' sequence ${sequence}`,
      body,
      app,
      { 'Idempotency-Key': idempotencyKey },
    );
    const submitted = (data.submitted_version ?? {}) as Record<string, unknown>;
    return {
      version: typeof submitted.version === 'string' ? submitted.version : '',
      sequence: typeof submitted.sequence === 'number' ? submitted.sequence : sequence,
      review_status: typeof submitted.review_status === 'string' ? submitted.review_status : 'in_review',
    };
  }

  /**
   * Withdraw the `{sequence}` version from review: in_review → development with the server-written note.
   * 200 `data.withdrawn_version.{version, sequence, review_status,
   * review_note}`.
   */
  async withdrawVersion(
    app: string,
    sequence: number,
  ): Promise<{ version: string; sequence: number; review_status: string; review_note: string | null }> {
    const { data } = await this.vendor<Record<string, unknown>>(
      'POST',
      `/apps/${encodeURIComponent(app)}/versions/${sequence}/withdraw`,
      `withdrawing '${app}' sequence ${sequence}`,
      undefined,
      app,
    );
    const withdrawn = (data.withdrawn_version ?? {}) as Record<string, unknown>;
    return {
      version: typeof withdrawn.version === 'string' ? withdrawn.version : '',
      sequence: typeof withdrawn.sequence === 'number' ? withdrawn.sequence : sequence,
      review_status: typeof withdrawn.review_status === 'string' ? withdrawn.review_status : 'development',
      review_note: typeof withdrawn.review_note === 'string' ? withdrawn.review_note : null,
    };
  }
}

function threadEntryOf(row: unknown): ReviewThreadEntry {
  const entry = (row ?? {}) as Record<string, unknown>;
  return {
    from: entry.from === 'developer' ? 'developer' : 'queek',
    body: typeof entry.body === 'string' ? entry.body : null,
    answer: typeof entry.answer === 'string' && entry.answer !== '' ? entry.answer : null,
    createdAt: typeof entry.created_at === 'string' ? entry.created_at : null,
  };
}

function withoutStorefrontPassword(row: DevStore): DevStore {
  const { storefront_password: _dropped, ...rest } = row as CreatedDevStore;
  return rest;
}

function tokenPairOf(body: unknown, status: number): TokenPair {
  const record = body as Record<string, unknown>;
  if (typeof record.access_token !== 'string' || typeof record.refresh_token !== 'string') {
    throw new ApiError('The login returned no token pair.', status, body);
  }
  return {
    access_token: record.access_token,
    refresh_token: record.refresh_token,
    expires_in: typeof record.expires_in === 'number' ? record.expires_in : 3600,
    scope: typeof record.scope === 'string' ? record.scope : '',
  };
}
