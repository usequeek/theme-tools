import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiFailureOf,
  AutomationTokenError,
  DeniedError,
  DeveloperApi,
  errorText,
  LoginNeededError,
  reviewRequiredOf,
  type AuthContext,
  type FetchImpl,
} from '../src/lib/app-api.js';

const MANIFEST = {
  slug: 'hello',
  name: 'Hello',
  scopes: ['merchant-business_profile-read'],
  install_url: 'https://hello.example.com/install',
  uninstall_url: 'https://hello.example.com/uninstall',
};

const SUBMIT_BODY = {
  test_instructions: 'Install on the demo store.',
  screencast_url: 'https://example.com/demo.mp4',
  contact_email: 'dev@example.com',
  emergency_contact: { email: 'ops@example.com' },
  acknowledged_warnings: [],
};

/** Envelope the API wears: {status, message, data}. */
const ok = (data: unknown): [number, unknown] => [200, { status: 'success', message: 'ok', data }];
const fail = (status: number, error: string, errorType = 'error'): [number, unknown] => [
  status,
  { status: 'failed', error, message: error, error_type: errorType, data: null },
];

/** A canned fetch: method + path → [status, body]. */
function mockFetch(routes: Record<string, [number, unknown]>) {
  const calls: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetchImpl: FetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = url.replace('https://api.test', '');
    let parsedBody: unknown;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    calls.push({ method, url, headers: (init?.headers ?? {}) as Record<string, string>, body: parsedBody });
    const [status, body] = routes[`${method} ${path}`] ?? [500, { message: 'no mock' }];
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  });
  return { fetchImpl, calls };
}

const userAuth = (token = 'tok'): (() => Promise<AuthContext>) => async () => ({ token, kind: 'user' });
const autoAuth = (token = 'auto'): (() => Promise<AuthContext>) => async () => ({ token, kind: 'automation' });

describe('DeveloperApi vs the S1 build (mocked HTTP)', () => {
  it('deploys {manifest} bare and reads data.status (201 new app, never 202 — never the HTTP code)', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps': [201, { status: 'success', message: 'App registered successfully', data: {
        p_id: 'app_1', slug: 'hello', name: 'Hello',
        version: { version: '1.0.1', sequence: 2, review_status: 'development' },
        signing_secret: 'whsec_once',
        unchanged: false,
        status: 'released',
      } }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const result = await api.deploy(MANIFEST);
    expect(result.slug).toBe('hello');
    expect(result.sequence).toBe(2);
    expect(result.signing_secret).toBe('whsec_once');
    expect(result.status).toBe('released');
    expect(result.unchanged).toBe(false);
    expect(calls[0].body).toEqual({ manifest: MANIFEST });
    expect(calls[0].headers.authorization).toBe('Bearer tok');
  });

  it('reads data.status for in_review, and created when --no-release holds the version in development', async () => {
    const answered = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps': ok({
          p_id: 'app_1', slug: 'hello', name: 'Hello',
          version: { version: '1.1.0', sequence: 2, review_status: 'in_review' },
          status: 'in_review',
          unchanged: false,
        }),
      }).fetchImpl,
      getAuth: userAuth(),
    });
    expect((await answered.deploy(MANIFEST)).status).toBe('in_review');

    const created = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps': ok({
          p_id: 'app_1', slug: 'hello', name: 'Hello',
          version: { version: '1.2.0', sequence: 3, review_status: 'development' },
          status: 'created',
          unchanged: false,
        }),
      }).fetchImpl,
      getAuth: userAuth(),
    });
    expect((await created.deploy(MANIFEST, { noRelease: true })).status).toBe('created');
  });

  it('sends --version/--message/--no-release through, and spots the no-change no-op', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps': ok({
        p_id: 'app_1', slug: 'hello', name: 'Hello',
        version: { version: '1.0.0', sequence: 1, review_status: 'live' },
        status: 'released',
      }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    await api.deploy(MANIFEST, { version: '1.2.0', message: 'Greeting', noRelease: true });
    expect(calls[0].body).toEqual({ manifest: MANIFEST, version: '1.2.0', message: 'Greeting', no_release: true });

    const same = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps': [200, { status: 'success', message: 'No changes — version 1.0.0 is current.', data: {
          p_id: 'app_1', slug: 'hello', name: 'Hello',
          version: { version: '1.0.0', sequence: 1, review_status: 'live' },
          status: 'released',
          unchanged: true,
        } }],
      }).fetchImpl,
      getAuth: userAuth(),
    });
    expect((await same.deploy(MANIFEST)).unchanged).toBe(true);
  });

  it('marks in_review deploys for the command to word differently', async () => {
    const api = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps': ok({
          p_id: 'app_1', slug: 'hello', name: 'Hello',
          version: { version: '1.1.0', sequence: 2, review_status: 'in_review' },
          status: 'in_review',
        }),
      }).fetchImpl,
      getAuth: userAuth(),
    });
    const result = await api.deploy(MANIFEST);
    expect(result.status).toBe('in_review');
    expect(result.unchanged).toBe(false);
  });

  it('reads the device pair: issue shape, 202 pending, 200 token pair, 404 unknown', async () => {
    const issued = new DeveloperApi(
      'https://api.test',
      {
        fetchImpl: mockFetch({
          'POST /oauth/device/code': [200, { device_code: 'd', user_code: 'ABCD-1234', verification_uri: 'https://dash/activate', expires_in: 600, interval: 5 }],
        }).fetchImpl,
      },
    );
    const code = await issued.deviceCode();
    expect(code.user_code).toBe('ABCD-1234');
    expect(code.verification_uri).toBe('https://dash/activate');
    // An older server sends no verification_uri_complete: still a valid pair.
    expect(code.verification_uri_complete).toBeUndefined();

    const issue = async (complete: unknown): Promise<string | undefined> =>
      (
        await new DeveloperApi('https://api.test', {
          fetchImpl: mockFetch({
            'POST /oauth/device/code': [
              200,
              { device_code: 'd', user_code: 'ABCD-1234', verification_uri: 'https://dash/activate', verification_uri_complete: complete, expires_in: 600, interval: 5 },
            ],
          }).fetchImpl,
        }).deviceCode()
      ).verification_uri_complete;
    expect(await issue('https://dash/activate?code=ABCD-1234')).toBe('https://dash/activate?code=ABCD-1234');
    // Anything but an absolute http(s) URL is dropped, never handed to the OS opener.
    expect(await issue('-a Calculator')).toBeUndefined();
    expect(await issue('file:///etc/passwd')).toBeUndefined();
    expect(await issue(42)).toBeUndefined();

    const pending = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({ 'GET /oauth/device/status?code=d': [202, { status: 'pending', expires_in: 590 }] }).fetchImpl,
    });
    expect(await pending.deviceStatus('d')).toBeNull();

    const approved = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'GET /oauth/device/status?code=d': [200, { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'developer-cli', token_type: 'Bearer' }],
      }).fetchImpl,
    });
    expect(await approved.deviceStatus('d')).toMatchObject({ access_token: 'a', refresh_token: 'r' });

    const unknown = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({ 'GET /oauth/device/status?code=nope': [404, { error: 'invalid_request', error_description: 'The device code is invalid or expired.' }] }).fetchImpl,
    });
    await expect(unknown.deviceStatus('nope')).rejects.toMatchObject({ status: 404, message: 'Code expired or already used — run `queek auth login` again.' });

    const denied = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({ 'GET /oauth/device/status?code=d': [403, { error: 'access_denied', error_description: 'The user denied the request.' }] }).fetchImpl,
    });
    const denial = await denied.deviceStatus('d').catch((e: unknown) => e);
    expect(denial).toBeInstanceOf(DeniedError);
    expect((denial as Error).message).toBe('Sign-in was denied in the dashboard.');
  });

  it('meets the deny exactly as the backend serves it: 403 access_denied ONCE, then 404', async () => {
    let hits = 0;
    const fetchImpl: FetchImpl = vi.fn(async () => {
      hits += 1;
      return (hits === 1
        ? { ok: false, status: 403, json: async () => ({ error: 'access_denied', error_description: 'The user denied the request.' }) }
        : { ok: false, status: 404, json: async () => ({ error: 'invalid_request', error_description: 'The device code is invalid or expired.' }) }) as Response;
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl });
    await expect(api.deviceStatus('d')).rejects.toBeInstanceOf(DeniedError);
    await expect(api.deviceStatus('d')).rejects.toMatchObject({
      status: 404,
      message: 'Code expired or already used — run `queek auth login` again.',
    });
  });

  it('never throws on slow_down/429: null + onSlowDown, keeps polling', async () => {
    let slowed = 0;
    const fetchImpl: FetchImpl = vi.fn(async () => ({
      ok: false, status: 400, json: async () => ({ error: 'slow_down', error_description: 'Polling too fast; slow down.' }),
    }) as Response);
    const api = new DeveloperApi('https://api.test', { fetchImpl });
    expect(await api.deviceStatus('d', { onSlowDown: () => { slowed += 1; } })).toBeNull();
    expect(slowed).toBe(1);
    const throttled = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({ 'GET /oauth/device/status?code=d': [429, { status: 'failed', message: 'Too Many Attempts.' }] }).fetchImpl,
    });
    expect(await throttled.deviceStatus('d', { onSlowDown: () => { slowed += 1; } })).toBeNull();
    expect(slowed).toBe(2);
  });

  it('lists dev stores + creates one with test_data and Idempotency-Key', async () => {
    const store = { id: 7, p_id: 12, name: 'Hello dev', slug: 'hello-dev', storefront_url: 'https://hello-dev.example.com', admin_url: 'https://admin.example.com/store/hello-dev', created_at: '2026-09-29T00:00:00Z', storefront_password: 'dev-pass-123' };
    const { fetchImpl, calls } = mockFetch({
      'GET /api/v1/biz/vendor/developer/dev-stores?per_page=50&page=1': [200, { status: 'success', message: 'ok', data: { data: [store], meta: { total: 1 } } }],
      'POST /api/v1/biz/vendor/developer/dev-stores': [201, { status: 'success', message: 'Dev store created.', data: store }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    // List rows never keep the storefront password: it is shown once, at creation.
    const { storefront_password: _password, ...listed } = store;
    expect(await api.devStores()).toEqual({ data: [listed] });
    // The 201's storefront password threads through to the creation caller.
    expect(await api.createDevStore('Hello dev', true, 'key-1')).toEqual(store);
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.body).toEqual({ name: 'Hello dev', test_data: true });
    expect(post?.headers['Idempotency-Key']).toBe('key-1');
    await expect(api.createDevStore('x'.repeat(61), true, 'key-2')).rejects.toThrow('allows 60');
  });

  it('sends an explicit slug (--dev-store-address), omits it for the server default', async () => {
    const store = { id: 7, p_id: 12, name: 'Hello dev', slug: 'hello-dev', storefront_url: null, admin_url: null, created_at: null };
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/dev-stores': [201, { status: 'success', message: 'Dev store created.', data: store }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    await api.createDevStore('Hello dev', true, 'key-1', 'my-address');
    await api.createDevStore('Hello dev', true, 'key-2');
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts[0]?.body).toEqual({ name: 'Hello dev', slug: 'my-address', test_data: true });
    expect(posts[1]?.body).toEqual({ name: 'Hello dev', test_data: true });
  });

  it('walks dev-store pages to the backend total (default page is 15, max 50)', async () => {
    const store = (p_id: number): unknown => ({ id: p_id, p_id, name: `dev ${p_id}`, slug: `dev-${p_id}`, storefront_url: null, admin_url: `https://dash/open-store?store=${p_id}`, created_at: null });
    const page1 = Array.from({ length: 50 }, (_, i) => store(i + 1));
    const { fetchImpl, calls } = mockFetch({
      'GET /api/v1/biz/vendor/developer/dev-stores?per_page=50&page=1': [200, { status: 'success', message: 'ok', data: { data: page1, meta: { total: 51 } } }],
      'GET /api/v1/biz/vendor/developer/dev-stores?per_page=50&page=2': [200, { status: 'success', message: 'ok', data: { data: [store(51)], meta: { total: 51 } } }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const { data } = await api.devStores();
    expect(data).toHaveLength(51);
    expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2);
  });

  it('exchanges the PKCE code with NO client_secret (public native client)', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /oauth/token': [200, { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'developer-cli', token_type: 'Bearer' }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl });
    expect(await api.oauthToken({ code: 'c', code_verifier: 'v', redirect_uri: 'http://127.0.0.1:9/callback' })).toMatchObject({ access_token: 'a' });
    const sent = new URLSearchParams(calls[0].body as unknown as string);
    expect(sent.get('client_id')).toBe('cli');
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('code_verifier')).toBe('v');
    expect(sent.get('client_secret')).toBeNull();
  });

  it('refreshes the pair without a secret', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /oauth/token': [200, { access_token: 'a2', refresh_token: 'r2', expires_in: 3600, scope: 'developer-cli', token_type: 'Bearer' }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl });
    const pair = await api.refreshTokens('r1');
    expect(pair.access_token).toBe('a2');
    expect(new URLSearchParams(calls[0].body as unknown as string).get('grant_type')).toBe('refresh_token');
  });

  it('hits config/versions/release/submission/submit/withdraw/test-stores/dev-installs on the built paths', async () => {
    const { fetchImpl, calls } = mockFetch({
      'GET /api/v1/biz/vendor/developer/apps/hello/config': ok({ p_id: 'app_1', slug: 'hello', version: '1.0.0', sequence: 1, review_status: 'live', manifest: MANIFEST }),
      'GET /api/v1/biz/vendor/developer/apps/hello/versions': ok([
        { version: '1.0.0', sequence: 1, review_status: 'live', changelog: null, is_current: true, created_at: null },
        { version: '1.0.1', sequence: 2, review_status: 'development', changelog: null, is_current: false, created_at: null },
      ]),
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/release': ok({ status: 'released', version: '1.0.1', sequence: 2 }),
      'GET /api/v1/biz/vendor/developer/apps/hello/versions/2/submission': ok({
        version: '1.0.1', sequence: 2, review_status: 'development',
        checks: [{ key: 'listing', level: 'error', ok: true, detail: null, at: '2026-09-30T00:00:00Z', label: 'Store listing', message: 'Name and icon look good.' }],
      }),
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/submit': ok({ submitted_version: { version: '1.0.1', sequence: 2, review_status: 'in_review' } }),
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/withdraw': ok({
        withdrawn_version: { version: '1.0.1', sequence: 2, review_status: 'development', review_note: 'Withdrawn by developer.' },
      }),
      'GET /api/v1/biz/vendor/developer/test-stores?per_page=50&page=1': ok({ data: [{ id: 7, p_id: 12, name: 'Test', slug: 'test', storefront_url: 'https://test.usequeek.com' }], meta: { current_page: 1, per_page: 50, total: 1 } }),
      'POST /api/v1/biz/vendor/developer/apps/hello/dev-installs': [201, { status: 'success', message: 'ok', data: { installation_p_id: 'ins_1', store_p_id: 12, app_p_id: 'app_1', status: 'active', installed_version: '1.0.1' } }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    expect((await api.appConfig('hello')).review_status).toBe('live');
    const { versions } = await api.appVersions('hello');
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({ version: '1.0.0', sequence: 1, current: true });
    // Semver resolves to its sequence; the route takes the sequence.
    expect(await api.releaseVersion('hello', '1.0.1')).toEqual({ status: 'released', version: '1.0.1', sequence: 2 });
    const checklist = await api.submission('hello', 2);
    expect(checklist.checks).toHaveLength(1);
    expect(checklist.checks[0]).toMatchObject({ key: 'listing', level: 'error', ok: true, label: 'Store listing', message: 'Name and icon look good.' });
    const submitted = await api.submitVersion('hello', 2, SUBMIT_BODY, 'key-1');
    expect(submitted).toEqual({ version: '1.0.1', sequence: 2, review_status: 'in_review' });
    const withdrawn = await api.withdrawVersion('hello', 2);
    expect(withdrawn).toMatchObject({ version: '1.0.1', sequence: 2, review_status: 'development', review_note: 'Withdrawn by developer.' });
    const stores = await api.allTestStores();
    expect(stores.data[0]).toMatchObject({ p_id: 12, storefront_url: 'https://test.usequeek.com' });
    const installed = await api.devInstall('hello', 12);
    expect(installed.installation_p_id).toBe('ins_1');
    expect(calls.map((call) => `${call.method} ${call.url.replace('https://api.test', '')}`)).toEqual([
      'GET /api/v1/biz/vendor/developer/apps/hello/config',
      'GET /api/v1/biz/vendor/developer/apps/hello/versions',
      // releaseVersion('hello', '1.0.1') resolves the semver first:
      'GET /api/v1/biz/vendor/developer/apps/hello/versions',
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/release',
      'GET /api/v1/biz/vendor/developer/apps/hello/versions/2/submission',
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/submit',
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/withdraw',
      'GET /api/v1/biz/vendor/developer/test-stores?per_page=50&page=1',
      'POST /api/v1/biz/vendor/developer/apps/hello/dev-installs',
    ]);
    expect(calls.find((call) => call.url.endsWith('/dev-installs'))?.body).toEqual({ test_store_p_id: 12 });
    const submitCall = calls.find((call) => call.url.endsWith('/versions/2/submit'));
    expect(submitCall?.headers['Idempotency-Key']).toBe('key-1');
    expect(submitCall?.body).toEqual(SUBMIT_BODY);
  });

  it('dev-install sends local_page_url only when asked (--use-localhost), nothing else changes', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps/hello/dev-installs': [201, { status: 'success', message: 'ok', data: { installation_p_id: 'ins_1', store_p_id: 12, app_p_id: 'app_1', status: 'active', installed_version: '1.0.1' } }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    await api.devInstall('hello', 12);
    await api.devInstall('hello', 12, { localPageUrl: 'http://localhost:3000' });
    const bodies = calls.filter((call) => call.url.endsWith('/dev-installs')).map((call) => call.body);
    expect(bodies).toEqual([{ test_store_p_id: 12 }, { test_store_p_id: 12, local_page_url: 'http://localhost:3000' }]);
  });

  it('surfaces a 424 dev-install handoff failure with its error_type (backend 502 → 424)', async () => {
    const api = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps/hello/dev-installs': [
          424,
          { status: 'failed', error: 'Handoff failed.', message: 'The app could not be reached.', error_type: 'app_handoff_failed', data: null },
        ],
      }).fetchImpl,
      getAuth: userAuth(),
    });
    const error = await api.devInstall('hello', 12).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    const failure = apiFailureOf(error);
    expect(failure?.status).toBe(424);
    expect(failure?.errorType).toBe('app_handoff_failed');
  });

  it('accepts the real in_review release: HTTP 202, outcome from data.status', async () => {
    const { fetchImpl } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/3/release': [202, { status: 'success', message: 'ok', data: {
        status: 'in_review', version: '1.1.0', sequence: 3,
      } }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    expect(await api.releaseVersion('hello', '3')).toEqual({ status: 'in_review', version: '1.1.0', sequence: 3 });
  });

  it('treats 409 review_required as a gated outcome on deploy and release (never ApiError)', async () => {
    const gated = (sequence: number): [number, unknown] => [
      409,
      { status: 'failed', error_type: 'review_required', title: 'Review required', message: 'Submit this version.', data: { version: '1.0.0', sequence, submission_url: '/api/v1/biz/vendor/developer/apps/app_1/versions/1/submit' } },
    ];
    const api = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps': gated(1),
        'POST /api/v1/biz/vendor/developer/apps/hello/versions/1/release': gated(1),
      }).fetchImpl,
      getAuth: userAuth(),
    });
    expect(await api.deploy(MANIFEST)).toEqual({
      status: 'review_required',
      version: '1.0.0',
      sequence: 1,
      submission_url: '/api/v1/biz/vendor/developer/apps/app_1/versions/1/submit',
    });
    expect(await api.releaseVersion('hello', '1')).toEqual({
      status: 'review_required',
      version: '1.0.0',
      sequence: 1,
      submission_url: '/api/v1/biz/vendor/developer/apps/app_1/versions/1/submit',
    });
  });

  it('keeps other 409s as ApiError (already_submitted, key reuse)', async () => {
    const api = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/submit': [
          409,
          { status: 'failed', error_type: 'already_submitted', message: 'Already submitted.', data: null },
        ],
      }).fetchImpl,
      getAuth: userAuth(),
    });
    const error = await api.submitVersion('hello', 2, SUBMIT_BODY, 'key-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(reviewRequiredOf(error)).toBeNull();
    expect(apiFailureOf(error)).toMatchObject({ status: 409, errorType: 'already_submitted' });
  });

  it('matches the real idempotency envelopes (lowercase error_code)', async () => {
    const api = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/submit': [
          409,
          { status: 'failed', error_code: 'idempotency_key_reuse', message: 'This Idempotency-Key was already used for a different request body. Use a new key for a new request.', data: null },
        ],
      }).fetchImpl,
      getAuth: userAuth(),
    });
    const error = await api.submitVersion('hello', 2, SUBMIT_BODY, 'key-1').catch((e: unknown) => e);
    expect(apiFailureOf(error)).toMatchObject({ status: 409, errorCode: 'idempotency_key_reuse' });
  });

  it('decodes the stale-terms 409 with its real envelope (SubmitAppVersionRequest failedAuthorization)', async () => {
    const api = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/submit': [
          409,
          { status: 'failed', error: 'The developer terms were updated — accept the current revision before submitting.', message: 'The developer terms were updated — accept the current revision before submitting.', error_type: 'terms_update_required', data: { terms_version: '1.2', terms_url: 'https://usequeek.com/developers/terms' }, title: 'Updated terms' },
        ],
      }).fetchImpl,
      getAuth: userAuth(),
    });
    const error = await api.submitVersion('hello', 2, SUBMIT_BODY, 'key-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(apiFailureOf(error)).toMatchObject({
      status: 409,
      errorType: 'terms_update_required',
      data: { terms_version: '1.2', terms_url: 'https://usequeek.com/developers/terms' },
    });
  });

  it('decodes 422 per-key failures and 429 for the command to word', async () => {
    const api = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/submit': [
          422,
          { status: 'failed', error_type: 'invalid_submission', message: 'Not ready.', data: { failures: [
            { key: 'listing', reason: 'error_failed' },
            { key: 'embedded_frame', reason: 'warning_unacknowledged' },
            { key: 'tested', reason: 'stale' },
          ] } },
        ],
      }).fetchImpl,
      getAuth: userAuth(),
    });
    const error = await api.submitVersion('hello', 2, SUBMIT_BODY, 'key-1').catch((e: unknown) => e);
    expect(apiFailureOf(error)).toMatchObject({
      status: 422,
      errorType: 'invalid_submission',
      failures: [
        { key: 'listing', reason: 'error_failed' },
        { key: 'embedded_frame', reason: 'warning_unacknowledged' },
        { key: 'tested', reason: 'stale' },
      ],
    });
  });

  it('fails loudly when a deploy answer carries no data.status (never a silent released)', async () => {
    const { fetchImpl } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps': ok({
        p_id: 'app_1', slug: 'hello', name: 'Hello',
        version: { version: '1.0.1', sequence: 2, review_status: 'development' },
        unchanged: false,
      }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const error = await api.deploy(MANIFEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).toBe('Unexpected deploy response from Queek — no status (expected released|in_review|created).');
  });

  it('mints keypairs (PEM once) and lists recorded kids for the pre-generate check', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps/hello/keys/generate': [201, { status: 'success', message: 'ok', data: {
        kid: 'kid_1', added_at: '2026-09-30T00:00:00Z', private_key: 'PEM_BYTES',
      } }],
      'GET /api/v1/biz/vendor/developer/apps/hello/keys': ok({ keys: [{ kid: 'kid_0', added_at: 'x' }] }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    expect(await api.generateAppKey('hello')).toEqual({ kid: 'kid_1', privateKey: 'PEM_BYTES' });
    expect(await api.appKeys('hello')).toEqual({ kids: ['kid_0'] });
    expect(calls[0].body).toEqual({});

    const replayed = new DeveloperApi('https://api.test', {
      fetchImpl: mockFetch({
        'POST /api/v1/biz/vendor/developer/apps/hello/keys/generate': ok({ kid: 'kid_1', added_at: 'x', private_key: null }),
      }).fetchImpl,
      getAuth: userAuth(),
    });
    await expect(replayed.generateAppKey('hello')).rejects.toThrow('returned no private key');
  });

  it('resolves digit input as a sequence and errors unknown semvers with the list', async () => {
    const { fetchImpl, calls } = mockFetch({
      'GET /api/v1/biz/vendor/developer/apps/hello/versions': ok([
        { version: '1.0.0', sequence: 1, review_status: 'live', changelog: null, is_current: true, created_at: null },
      ]),
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/1/release': ok({ status: 'in_review', version: '1.0.0', sequence: 1 }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    // Digits go straight to the route — no versions lookup.
    expect(await api.releaseVersion('hello', '1')).toEqual({ status: 'in_review', version: '1.0.0', sequence: 1 });
    expect(calls.map((call) => `${call.method} ${call.url.replace('https://api.test', '')}`)).toEqual([
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/1/release',
    ]);
    await expect(api.releaseVersion('hello', '9.9.9')).rejects.toThrow("Unknown version '9.9.9' for 'hello'. Available: 1.0.0.");
  });

  it('retries once after a transparent refresh on 401, then throws', async () => {
    let hits = 0;
    const fetchImpl: FetchImpl = vi.fn(async () => {
      hits += 1;
      return (hits === 1
        ? { ok: false, status: 401, json: async () => ({ status: 'failed', error: 'Unauthenticated.', message: 'Unauthenticated.' }) }
        : { ok: true, status: 200, json: async () => ({ status: 'success', message: 'ok', data: { ok: true } }) }) as Response;
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth(), onRefresh: async () => 'fresh' });
    await api.releaseVersion('hello', '2');
    expect(hits).toBe(2);
  });

  it.each([401, 403])('words automation %is as out-of-grant for its app, and never refreshes or re-logins', async (denied) => {
    const fetchImpl: FetchImpl = vi.fn(async () => (
      { ok: false, status: denied, json: async () => ({ status: 'failed', error: 'Unauthenticated.', message: 'Unauthenticated.' }) } as Response
    ));
    const refreshed = vi.fn(async () => 'x');
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: autoAuth(), onRefresh: refreshed });
    const error = await api.releaseVersion('hello', '2').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AutomationTokenError);
    expect((error as Error).message).toContain("This automation token can't do that");
    expect((error as Error).message).toContain("app 'hello's deploy, versions, release and submit");
    expect((error as Error).message).not.toContain('expired');
    expect(refreshed).not.toHaveBeenCalled();
  });

  it('reads the signing secret re-view with its rotation stamp', async () => {
    const { fetchImpl, calls } = mockFetch({
      'GET /api/v1/biz/vendor/developer/apps/hello/signing-secret': ok({ signing_secret: 'whsec_live', previous_expires_at: '2026-09-30T10:00:00+01:00' }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const result = await api.appSigningSecret('hello');
    expect(result).toEqual({ secret: 'whsec_live', previousExpiresAt: '2026-09-30T10:00:00+01:00' });
    expect(calls[0].method).toBe('GET');
  });

  it('reads the signing secret without a stamp before any rotation', async () => {
    const { fetchImpl } = mockFetch({
      'GET /api/v1/biz/vendor/developer/apps/hello/signing-secret': ok({ signing_secret: 'whsec_live' }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    await expect(api.appSigningSecret('hello')).resolves.toEqual({ secret: 'whsec_live', previousExpiresAt: null });
  });

  it.each([401, 403])('refuses the signing secret to automation tokens as out-of-grant (%i)', async (denied) => {
    const fetchImpl: FetchImpl = vi.fn(async () => (
      { ok: false, status: denied, json: async () => ({ status: 'failed', error: 'Unauthenticated.', message: 'Unauthenticated.' }) } as Response
    ));
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: autoAuth() });
    const error = await api.appSigningSecret('hello').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AutomationTokenError);
  });

  it('errors when the re-view answers no usable secret', async () => {
    const { fetchImpl } = mockFetch({
      'GET /api/v1/biz/vendor/developer/apps/hello/signing-secret': ok({ signing_secret: '' }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const error = await api.appSigningSecret('hello').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).toContain('Credentials → Reveal');
  });

  it('throws LoginNeededError-shaped auth failures with the server sentence', async () => {
    const { fetchImpl } = mockFetch({ 'POST /api/v1/biz/vendor/developer/apps': fail(422, 'The slug is taken.') });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const error = await api.deploy(MANIFEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe('The slug is taken.');

    const refusing: FetchImpl = async () => {
      throw new Error('socket hang up');
    };
    const down = new DeveloperApi('https://api.test', { fetchImpl: refusing, getAuth: userAuth() });
    await expect(down.appVersions('hello')).rejects.toMatchObject({ status: 0 });
    expect(new LoginNeededError('x')).toBeInstanceOf(Error);
  });
});

describe('request ids on failures', () => {
  const failing = (headers: Record<string, string>, body: Record<string, unknown>): DeveloperApi =>
    new DeveloperApi('https://api.test', {
      fetchImpl: async () => new Response(JSON.stringify(body), { status: 422, headers: { 'content-type': 'application/json', ...headers } }),
      getAuth: async () => ({ token: 'tok-secret-123', kind: 'user' as const }),
    });

  it('a 422 with an X-Request-Id header prints the sentence and the id on its own line, nothing else', async () => {
    const error = (await failing({ 'X-Request-Id': 'req_abc123' }, { message: 'The local_page_url path must stay under the app page path.' }).devInstall('hello', 12).catch((e: unknown) => e)) as Error;
    expect(errorText(error)).toBe('The local_page_url path must stay under the app page path.\nRequest id: req_abc123');
    expect(errorText(error).split('\n')[1]).toBe('Request id: req_abc123');
    expect(errorText(error)).not.toContain('tok-secret-123');
    expect(apiFailureOf(error)?.requestId).toBe('req_abc123');
  });

  it('falls back to body.request_id, and the header wins when both exist', async () => {
    const fromBody = (await failing({}, { message: 'Nope.', request_id: 'req_body' }).appConfig('hello').catch((e: unknown) => e)) as Error;
    expect(errorText(fromBody)).toBe('Nope.\nRequest id: req_body');
    const both = (await failing({ 'x-request-id': 'req_header' }, { message: 'Nope.', request_id: 'req_body' }).appConfig('hello').catch((e: unknown) => e)) as Error;
    expect(errorText(both)).toBe('Nope.\nRequest id: req_header');
  });

  it('prints just the sentence when the server sent no id, and for non-API errors', async () => {
    const error = (await failing({}, { message: 'Nope.' }).appConfig('hello').catch((e: unknown) => e)) as Error;
    expect(errorText(error)).toBe('Nope.');
    expect(errorText(new Error('boom'))).toBe('boom');
  });
});

describe('DeveloperApi: the full-lifecycle calls (icon, who am I, review reply, test data, Check again)', () => {
  it('uploads the icon as multipart field `icon` (no JSON content type) and reads data.icon_url', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps/hello/icon': ok({ icon_url: 'https://cdn.test/icon.png' }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const result = await api.uploadIcon('hello', { bytes: new Uint8Array([137, 80, 78, 71]), name: 'icon.png', type: 'image/png' });
    expect(result.iconUrl).toBe('https://cdn.test/icon.png');
    const init = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]![1];
    expect(init.body).toBeInstanceOf(FormData);
    const file = (init.body as FormData).get('icon') as File;
    expect(file.name).toBe('icon.png');
    expect(file.type).toBe('image/png');
    expect(calls[0]!.headers['content-type']).toBeUndefined();
    expect(calls[0]!.headers.authorization).toBe('Bearer tok');
  });

  it('passes the server sentence of a refused icon through verbatim', async () => {
    const { fetchImpl } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps/hello/icon': fail(422, 'The icon is too heavy: it must be 15 KB or smaller.', 'validation_error'),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    await expect(api.uploadIcon('hello', { bytes: new Uint8Array([1]), name: 'icon.png', type: 'image/png' })).rejects.toThrow('The icon is too heavy');
  });

  it('reads the signed-in email from meta.developer.email on GET /apps, null on an older API', async () => {
    const withMeta = mockFetch({
      'GET /api/v1/biz/vendor/developer/apps': [200, { status: 'success', message: 'ok', data: [], meta: { developer: { email: 'dev@example.com' } } }],
    });
    expect(await new DeveloperApi('https://api.test', { fetchImpl: withMeta.fetchImpl, getAuth: userAuth() }).developerEmail()).toBe('dev@example.com');
    const older = mockFetch({ 'GET /api/v1/biz/vendor/developer/apps': ok([]) });
    expect(await new DeveloperApi('https://api.test', { fetchImpl: older.fetchImpl, getAuth: userAuth() }).developerEmail()).toBeNull();
  });

  it('replies on the thread with an Idempotency-Key and maps the thread', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/3/thread': ok({
        version: '1.0.2', sequence: 3, review_status: 'rejected', reply_id: 'c1',
        thread: [
          { id: 'c0', from: 'queek', body: 'Broken page.', answer: null, answered_at: null, created_at: '2026-11-18T10:00:00Z' },
          { id: 'c1', from: 'developer', body: 'Fixed.', answer: null, answered_at: null, created_at: '2026-11-18T11:00:00Z' },
        ],
      }),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    const replied = await api.replyToReview('hello', 3, 'Fixed.', 'key-9');
    expect(replied.replyId).toBe('c1');
    expect(replied.thread).toEqual([
      { from: 'queek', body: 'Broken page.', answer: null, createdAt: '2026-11-18T10:00:00Z' },
      { from: 'developer', body: 'Fixed.', answer: null, createdAt: '2026-11-18T11:00:00Z' },
    ]);
    expect(calls[0]!.body).toEqual({ body: 'Fixed.' });
    expect(calls[0]!.headers['Idempotency-Key']).toBe('key-9');
  });

  it('queues dev-store test data by p_id and reads the status', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/dev-stores/1259/test-data': [202, { status: 'success', message: 'Test data queued', data: { test_data_status: 'queued' } }],
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    expect(await api.seedDevStoreTestData(1259)).toEqual({ status: 'queued' });
    expect(calls[0]!.method).toBe('POST');
  });

  it('"Check again" POSTs the checklist route; versions carry the review note', async () => {
    const { fetchImpl, calls } = mockFetch({
      'POST /api/v1/biz/vendor/developer/apps/hello/versions/2/submission': ok({ version: '1.0.1', sequence: 2, review_status: 'development', checks: [] }),
      'GET /api/v1/biz/vendor/developer/apps/hello/versions': ok([
        { version: '1.0.1', sequence: 2, review_status: 'rejected', review_note: 'Icon missing.', changelog: null, is_current: false, created_at: null },
        { version: '1.0.0', sequence: 1, review_status: 'public', review_note: '', changelog: null, is_current: true, created_at: null },
      ]),
    });
    const api = new DeveloperApi('https://api.test', { fetchImpl, getAuth: userAuth() });
    expect((await api.submission('hello', 2, true)).sequence).toBe(2);
    expect(calls[0]!.method).toBe('POST');
    const { versions } = await api.appVersions('hello');
    expect(versions.map((row) => row.review_note)).toEqual(['Icon missing.', null]);
  });
});
