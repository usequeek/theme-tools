import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeveloperApi, type FetchImpl } from '../src/lib/app-api.js';
import { browserLogin, deviceLogin, type DeviceClock } from '../src/lib/app-session.js';

const originals = { ...process.env };

afterEach(() => {
  process.env = { ...originals };
});

function isolatedHome(): void {
  process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'queek-home-'));
  delete process.env.QUEEK_APP_AUTOMATION_TOKEN;
}

const PAIR = { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'developer-cli', token_type: 'Bearer' };
const CODE = { device_code: 'd', user_code: 'ABCD-1234', verification_uri: 'https://dash/activate', expires_in: 600, interval: 5 };

/** A fake clock: sleeps are recorded, time only moves when told. */
function fakeClock(): { clock: DeviceClock; sleeps: number[]; advance: (ms: number) => void } {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return {
    clock: { now: () => now, sleep: async (ms: number) => { sleeps.push(ms); } },
    sleeps,
    advance: (ms: number) => { now += ms; },
  };
}

function apiFor(statuses: Array<[number, unknown]>, issued: Record<string, unknown> = CODE): { api: DeveloperApi; calls: number } {
  let calls = 0;
  const fetchImpl: FetchImpl = vi.fn(async (url: string) => {
    if (url.includes('/oauth/device/code')) {
      return { ok: true, status: 200, json: async () => issued } as Response;
    }
    calls += 1;
    const [status, body] = statuses[Math.min(calls - 1, statuses.length - 1)];
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  });
  return { api: new DeveloperApi('https://api.test', { fetchImpl }), calls };
}

const io = { log: () => {}, logError: () => {}, debug: () => {} };

describe('deviceLogin backoff (slow_down/429 never throw)', () => {
  it('widens the poll by 5s per slow_down and still logs in', async () => {
    isolatedHome();
    const { api } = apiFor([
      [400, { error: 'slow_down', error_description: 'Polling too fast; slow down.' }],
      [429, { status: 'failed', message: 'Too Many Attempts.' }],
      [200, PAIR],
    ]);
    const { clock, sleeps } = fakeClock();
    expect(await deviceLogin(api, io, clock)).toBe('file');
    // interval 5 → 5s, then +5s per slow_down: 5000, 10000, 15000.
    expect(sleeps).toEqual([5000, 10000, 15000]);
  });

  it('takes the server-sent slow_down interval when present', async () => {
    isolatedHome();
    const { api } = apiFor([
      [400, { error: 'slow_down', error_description: 'Polling too fast; slow down.', interval: 12 }],
      [200, PAIR],
    ]);
    const { clock, sleeps } = fakeClock();
    expect(await deviceLogin(api, io, clock)).toBe('file');
    expect(sleeps).toEqual([5000, 12000]);
  });

  it('waits out a transient 5xx like any other non-answer', async () => {
    isolatedHome();
    const { api } = apiFor([
      [500, { status: 'failed', message: 'Upstream hiccup.' }],
      [200, PAIR],
    ]);
    const { clock, sleeps } = fakeClock();
    expect(await deviceLogin(api, io, clock)).toBe('file');
    expect(sleeps).toEqual([5000, 5000]);
  });

  it('keeps waiting through slow_down until expiry, then reports expiry (not slow_down)', async () => {
    isolatedHome();
    const { api } = apiFor([[400, { error: 'slow_down', error_description: 'Polling too fast; slow down.' }]]);
    const { clock, advance } = fakeClock();
    const run = deviceLogin(api, io, { ...clock, sleep: async (ms: number) => { advance(ms); } });
    await expect(run).rejects.toThrow('The code expired before approval — run the login again for a fresh one.');
  });
});

describe('deviceLogin prefilled link (RFC 8628 verification_uri_complete)', () => {
  const COMPLETE = { ...CODE, verification_uri_complete: 'https://dash/activate?code=ABCD-1234' };

  function recordingIo(): { io: typeof io; lines: string[]; debug: string[] } {
    const lines: string[] = [];
    const debug: string[] = [];
    return { io: { log: (line: string) => lines.push(line), logError: () => {}, debug: (line: string) => debug.push(line) }, lines, debug };
  }

  it('prints the prefilled link first, keeps the code, and opens the link', async () => {
    isolatedHome();
    const { api } = apiFor([[200, PAIR]], COMPLETE);
    const { io: recorded, lines } = recordingIo();
    const opened: string[] = [];
    expect(await deviceLogin(api, recorded, fakeClock().clock, (url) => opened.push(url))).toBe('file');
    expect(lines[0]).toBe('Approve this sign-in here (the code is filled in):\n\n  https://dash/activate?code=ABCD-1234\n\nCode: ABCD-1234 (enter it at https://dash/activate if the page asks)\n');
    expect(lines[1]).toBe('Opening it in your browser…');
    expect(opened).toEqual(['https://dash/activate?code=ABCD-1234']);
  });

  it('only prints the link when no browser can open (null opener)', async () => {
    isolatedHome();
    const { api } = apiFor([[200, PAIR]], COMPLETE);
    const { io: recorded, lines } = recordingIo();
    expect(await deviceLogin(api, recorded, fakeClock().clock, null)).toBe('file');
    expect(lines[0]).toContain('  https://dash/activate?code=ABCD-1234\n');
    expect(lines.some((line) => line.startsWith('Opening'))).toBe(false);
  });

  it('keeps going when the browser fails to open; the printed link stands', async () => {
    isolatedHome();
    const { api } = apiFor([[200, PAIR]], COMPLETE);
    const { io: recorded, debug } = recordingIo();
    const failing = (_url: string, onError: (error: Error) => void): void => onError(new Error('spawn xdg-open ENOENT'));
    expect(await deviceLogin(api, recorded, fakeClock().clock, failing)).toBe('file');
    expect(debug).toContain('could not open the browser (spawn xdg-open ENOENT); use the link above.');
  });

  it('an older server without the link: the old code line, nothing opened', async () => {
    isolatedHome();
    const { api } = apiFor([[200, PAIR]]);
    const { io: recorded, lines } = recordingIo();
    const opened: string[] = [];
    expect(await deviceLogin(api, recorded, fakeClock().clock, (url) => opened.push(url))).toBe('file');
    expect(lines[0]).toBe('Open https://dash/activate and enter code:\n\n  ABCD-1234\n');
    expect(opened).toEqual([]);
  });
});

describe('browserLogin opens only the dashboard', () => {
  const CONNECT = 'https://dashboard.usequeek.com/connect?req=4b2c7d1e-0000-4000-8000-000000000001';

  function loginApi(authorize: [number, unknown]): { api: DeveloperApi; sent: Record<string, Record<string, string>> } {
    const sent: Record<string, Record<string, string>> = {};
    const fetchImpl: FetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const path = `${init?.method ?? 'GET'} ${url.replace('https://api.test', '')}`;
      if (path === 'POST /oauth/authorize') {
        sent.authorize = JSON.parse(String(init?.body));
        return { ok: authorize[0] < 300, status: authorize[0], json: async () => authorize[1] } as Response;
      }
      if (path === 'POST /oauth/token') {
        sent.token = Object.fromEntries(new URLSearchParams(String(init?.body)));
        return { ok: true, status: 200, json: async () => PAIR } as Response;
      }
      return { ok: false, status: 500, json: async () => ({ message: `no mock for ${path}` }) } as Response;
    });
    return { api: new DeveloperApi('https://api.test', { fetchImpl }), sent };
  }

  it('POSTs the authorize request, opens the dashboard address it answers, and exchanges the code', async () => {
    isolatedHome();
    const { api, sent } = loginApi([200, { authorization_url: CONNECT, expires_in: 600 }]);
    const opened: string[] = [];
    const open = (url: string): void => {
      opened.push(url);
      // The dashboard approval sends the browser back to the loopback redirect.
      const back = new URL(sent.authorize.redirect_uri);
      back.searchParams.set('code', 'the-code');
      back.searchParams.set('state', sent.authorize.state);
      void fetch(back);
    };

    expect(await browserLogin(api, io, open)).toBe('file');
    expect(opened).toEqual([CONNECT]);
    expect(sent.authorize).toMatchObject({ client_id: 'cli', response_type: 'code', code_challenge_method: 'S256' });
    expect(sent.authorize.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(sent.authorize.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sent.token).toMatchObject({ grant_type: 'authorization_code', code: 'the-code', redirect_uri: sent.authorize.redirect_uri });
  });

  it('opens nothing when the API refuses the request, and says why', async () => {
    isolatedHome();
    const { api } = loginApi([400, { error: 'invalid_request', error_description: 'Only the S256 PKCE method is supported.' }]);
    const open = vi.fn();
    await expect(browserLogin(api, io, open)).rejects.toThrow('Only the S256 PKCE method is supported.');
    expect(open).not.toHaveBeenCalled();
  });

  it('ends the wait when the browser cannot be opened, and frees the loopback port', async () => {
    isolatedHome();
    const { api, sent } = loginApi([200, { authorization_url: CONNECT, expires_in: 600 }]);
    const open = (_url: string, onError: (error: Error) => void): void => onError(new Error('spawn xdg-open ENOENT'));
    await expect(browserLogin(api, io, open)).rejects.toThrow('spawn xdg-open ENOENT');
    await expect(fetch(sent.authorize.redirect_uri)).rejects.toThrow();
  });

  it('refuses an answer without an http(s) address instead of opening it', async () => {
    isolatedHome();
    const { api } = loginApi([200, { authorization_url: 'file:///etc/passwd' }]);
    const open = vi.fn();
    await expect(browserLogin(api, io, open)).rejects.toThrow('no sign-in page address');
    expect(open).not.toHaveBeenCalled();
  });
});
