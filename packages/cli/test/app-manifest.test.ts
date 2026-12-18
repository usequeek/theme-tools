import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_TOML,
  EXTENSION_KEYS,
  fromManifest,
  isEmbedDescriptorWithinLimit,
  lineTextNamespace,
  loadApp,
  loadTomlFile,
  MANIFEST_KEYS,
  preserveDevTable,
  resolveTomlPath,
  toManifest,
  TomlError,
} from '../src/lib/app-manifest.js';

const BASE = `
slug = "hello"
name = "Hello World"

[access]
scopes = ["merchant-business_profile-read"]

[app]
install_url = "https://hello.example.com/install"
uninstall_url = "https://hello.example.com/uninstall"
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Insert top-level lines before the first [table] — TOML joins trailing keys to the last table. */
function top(extra: string): string {
  return BASE.replace('[access]', `${extra}[access]`);
}

function stage(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'app-toml-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

describe('queek.app.toml', () => {
  it('maps a minimal toml onto the manifest (never a version; distribution defaults)', () => {
    const dir = stage({ [APP_TOML]: BASE });
    const { manifest, warnings } = loadApp(dir);
    expect(manifest.slug).toBe('hello');
    expect(manifest.scopes).toEqual(['merchant-business_profile-read']);
    expect(manifest.version).toBeUndefined();
    expect(manifest.distribution).toBeUndefined();
    expect(manifest.install_url).toBe('https://hello.example.com/install');
    expect(warnings).toEqual([]);
  });

  it('ignores a leftover toml version with a once-warning (use --version)', () => {
    const { doc } = loadTomlFile(stageFile(top('version = "1.0.0"\n')));
    const { manifest, warnings } = toManifest(doc);
    expect(manifest.version).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('--version');
  });

  it('resolves -c/--config variants (queek.app.<name>.toml)', () => {
    const dir = stage({ [APP_TOML]: BASE, 'queek.app.staging.toml': top('distribution = "development"\n') });
    expect(resolveTomlPath(dir, 'staging')).toBe(join(dir, 'queek.app.staging.toml'));
    expect(loadApp(dir, 'staging').manifest.distribution).toBe('development');
    expect(() => resolveTomlPath(dir, 'missing')).toThrow(TomlError);
  });

  it('accepts handle instead of slug, and refuses slug + handle together', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE.replace('slug = "hello"', 'handle = "hello"')}`));
    expect(toManifest(doc).manifest.slug).toBe('hello');
    const both = loadTomlFile(stageFile(top('handle = "other"\n')));
    expect(() => toManifest(both.doc)).toThrow('either');
  });

  it('rejects unknown top-level keys with the backend error text', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}\nbogus = "x"\n`));
    expect(() => toManifest(doc)).toThrow("Unknown field 'bogus' in manifest.");
  });

  it('rejects a bad slug and distribution', () => {
    const bad = (toml: string): string => {
      try {
        toManifest(loadTomlFile(stageFile(toml)).doc);
        return 'no error';
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(bad(`${BASE.replace('slug = "hello"', 'slug = "Hello!"')}`)).toContain('slug must be');
    expect(bad(top('distribution = "secret"\n'))).toContain('one of: public, development, private');
    expect(bad(`${BASE.replace('[access]', '[access]\n').replace('scopes = ["merchant-business_profile-read"]', 'scopes = ["merchant-apps-install"]')}`)).toContain(
      'can never be granted',
    );
  });

  it('requires webhook_url when topics are present', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}\n[webhooks]\ntopics = ["orders/updated"]\n`));
    expect(() => toManifest(doc)).toThrow('webhook_url');
  });

  it('refuses secrets in the toml', () => {
    const secreted = loadTomlFile(stageFile(top('QUEEK_APP_SECRET = "whsec_abc"\n')));
    // Top-level unknown secrets trip the unknown-key rule first…
    expect(() => toManifest(secreted.doc)).toThrow(/Unknown field|secret/i);
    const nested = loadTomlFile(stageFile(`${BASE}\n[webhooks]\nurl = "https://example.com/hook"\nsecret = "whsec_abc"\n`));
    expect(() => toManifest(nested.doc)).toThrow(/secret/i);
  });

  it('round-trips server → toml → manifest', () => {
    const server = {
      slug: 'hello', name: 'Hello', version: '1.2.0', scopes: ['merchant-business_profile-read'],
      install_url: 'https://hello.example.com/install', uninstall_url: 'https://hello.example.com/uninstall',
      webhook_topics: ['orders/updated'], webhook_url: 'https://hello.example.com/hook',
      demo_url: 'https://hello.example.com/demo', video_url: 'https://youtu.be/dQw4w9WgXcQ',
      settings: [{ key: 'greeting', label: 'Greeting', type: 'string' }],
    };
    const toml = fromManifest(server);
    expect(toml).toContain('queek.app.toml');
    expect(toml).not.toContain('1.2.0');
    const back = toManifest(loadTomlFile(stageFile(toml)).doc);
    expect(back.manifest.slug).toBe('hello');
    expect(back.manifest.version).toBeUndefined();
    expect(back.warnings).toEqual([]);
    expect(back.manifest.webhook_topics).toEqual(['orders/updated']);
    expect(back.manifest.demo_url).toBe('https://hello.example.com/demo');
    expect(back.manifest.video_url).toBe('https://youtu.be/dQw4w9WgXcQ');
    expect(back.manifest.settings).toEqual([{ key: 'greeting', label: 'Greeting', type: 'string' }]);
  });

  it('maps listing demo_url/video_url and refuses what the backend refuses', () => {
    const promo = (demo: string, video: string): string => `${BASE}\n[listing]\ndemo_url = "${demo}"\nvideo_url = "${video}"\n`;
    const ok = toManifest(loadTomlFile(stageFile(promo('https://hello.example.com/demo', 'https://www.youtube.com/watch?v=x'))).doc);
    expect(ok.manifest.demo_url).toBe('https://hello.example.com/demo');
    expect(ok.manifest.video_url).toBe('https://www.youtube.com/watch?v=x');
    const vimeo = toManifest(loadTomlFile(stageFile(promo('https://hello.example.com/demo', 'https://player.vimeo.com/video/1'))).doc);
    expect(vimeo.manifest.video_url).toBe('https://player.vimeo.com/video/1');
    expect(() => toManifest(loadTomlFile(stageFile(promo('http://hello.example.com/demo', 'https://www.youtube.com/watch?v=x'))).doc)).toThrow(
      'The demo_url must be an https URL.',
    );
    expect(() => toManifest(loadTomlFile(stageFile(promo('https://hello.example.com/demo', 'https://evil.example.com/v.mp4'))).doc)).toThrow(
      'The video_url must be a YouTube or Vimeo URL.',
    );
  });

  it('caps listing promo URLs at 2048, refuses http video, accepts uppercase hosts', () => {
    const promo = (demo: string, video: string): string => `${BASE}\n[listing]\ndemo_url = "${demo}"\nvideo_url = "${video}"\n`;
    const long = (rest: string): string => `https://${rest}/${'x'.repeat(2048)}`;
    expect(() => toManifest(loadTomlFile(stageFile(promo(long('hello.example.com/demo'), 'https://www.youtube.com/watch?v=x'))).doc)).toThrow(
      'The demo_url must not be longer than 2048 characters.',
    );
    expect(() => toManifest(loadTomlFile(stageFile(promo('https://hello.example.com/demo', long('www.youtube.com/watch?v=x')))).doc)).toThrow(
      'The video_url must not be longer than 2048 characters.',
    );
    expect(() => toManifest(loadTomlFile(stageFile(promo('https://hello.example.com/demo', 'http://www.youtube.com/watch?v=x'))).doc)).toThrow(
      'The video_url must be an https URL.',
    );
    const upper = toManifest(loadTomlFile(stageFile(promo('https://HELLO.EXAMPLE.COM/demo', 'https://WWW.YOUTUBE.COM/watch?v=x'))).doc);
    expect(upper.manifest.demo_url).toBe('https://HELLO.EXAMPLE.COM/demo');
    expect(upper.manifest.video_url).toBe('https://WWW.YOUTUBE.COM/watch?v=x');
  });

  it('checks dashboard enums and the action-scope grant rule', () => {
    const action = (scope: string): string => `
${BASE}
[dashboard]
[[dashboard.actions]]
key = "book"
title = "Book"
target = "order-details"
scope = "${scope}"
effect = "order_appointment"
notify_url = "https://hello.example.com/notify"
`;
    expect(() => toManifest(loadTomlFile(stageFile(action('merchant-orders-write'))).doc)).toThrow('never grants');
    const ok = toManifest(loadTomlFile(stageFile(action('merchant-business_profile-read'))).doc);
    expect((ok.manifest.dashboard as { actions: unknown[] }).actions).toHaveLength(1);
    expect(() => toManifest(loadTomlFile(stageFile(action('merchant-business_profile-read').replace('order_appointment', 'teleport'))).doc)).toThrow(
      'order_appointment',
    );
  });
});

function stageFile(content: string): string {
  const dir = stage({ [APP_TOML]: content });
  return join(dir, APP_TOML);
}

const BLOCK = `
[extensions]
[[extensions.blocks]]
key = "recs"
title = "Recommendations"
targets = ["product"]
`;

describe('server parity', () => {
  it("accepts available_if: declared_products on a block (BLOCK_AVAILABLE_IF)", () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}${BLOCK}available_if = "declared_products"\n`));
    const { manifest, warnings } = toManifest(doc);
    expect(warnings).toEqual([]);
    expect((manifest.extensions as { blocks: { available_if: string }[] }).blocks[0].available_if).toBe('declared_products');
  });

  it('refuses other visibility conditions with the backend wording', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}${BLOCK}available_if = "always"\n`));
    expect(() => toManifest(doc)).toThrow('The block visibility condition must be one of: declared_products.');
  });

  it('rejects unknown keys at every nested level, backend lists', () => {
    const bad = (toml: string): string => {
      try {
        toManifest(loadTomlFile(stageFile(toml)).doc);
        return 'no error';
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(bad(`${BASE}\n[extensions]\nstray = 1\n`)).toContain("Unknown field 'stray' in manifest.extensions.");
    expect(bad(`${BASE}\n[extensions.proxy]\nurl = "https://x.example.com/p"\nsubpath = "hello"\nstray = 1\n`)).toContain(
      "Unknown field 'stray' in manifest.extensions.proxy.",
    );
    expect(bad(`${BASE}${BLOCK}[extensions.blocks.image]\nstray = 1\n`)).toContain("Unknown field 'stray' in manifest.extensions.blocks[0].image.");
    expect(bad(`${BASE}\n[dashboard]\nstray = 1\n`)).toContain("Unknown field 'stray' in manifest.dashboard.");
    expect(bad(`${BASE}\n[dashboard]\n[[dashboard.print]]\nkey = "p"\ntitle = "P"\ntarget = "order-print"\n[[dashboard.print.fields]]\nkey = "f"\nlabel = "F"\nstray = 1\n`)).toContain("Unknown field 'stray' in manifest.dashboard.print[0].fields[0].");
  });

  it('accepts extensions.proxy.allow_post = true and sends it', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}\n[extensions.proxy]\nurl = "https://x.example.com/p"\nsubpath = "hello"\nallow_post = true\n`));
    const { manifest } = toManifest(doc);
    expect((manifest.extensions as { proxy: unknown }).proxy).toEqual({ url: 'https://x.example.com/p', subpath: 'hello', allow_post: true });
  });

  it('accepts extensions.proxy.allow_post = false and does not send it', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}\n[extensions.proxy]\nurl = "https://x.example.com/p"\nsubpath = "hello"\nallow_post = false\n`));
    const { manifest } = toManifest(doc);
    expect((manifest.extensions as { proxy: unknown }).proxy).toEqual({ url: 'https://x.example.com/p', subpath: 'hello' });
  });

  it('rejects a non-boolean extensions.proxy.allow_post', () => {
    const bad = (toml: string): string => {
      try {
        toManifest(loadTomlFile(stageFile(toml)).doc);
        return 'no error';
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(bad(`${BASE}\n[extensions.proxy]\nurl = "https://x.example.com/p"\nsubpath = "hello"\nallow_post = "yes"\n`)).toContain(
      'The extensions.proxy.allow_post field must be true or false.',
    );
  });

  it('leaves the proxy payload byte-identical when allow_post is absent', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}\n[extensions.proxy]\nurl = "https://x.example.com/p"\nsubpath = "hello"\n`));
    const { manifest } = toManifest(doc);
    expect(JSON.stringify((manifest.extensions as { proxy: unknown }).proxy)).toBe('{"url":"https://x.example.com/p","subpath":"hello"}');
  });

  describe('submit primitive', () => {
    const PROXY = '\n[extensions.proxy]\nurl = "https://x.example.com/p"\nsubpath = "hello"\n';
    const SUBMIT = '\n[[extensions.blocks.schema]]\nkey = "send"\nlabel = "Send"\ntype = "submit"\n';
    const build = (proxy: string, schema: string): string => `${BASE}${BLOCK}${schema}${proxy}`;
    const message = (toml: string): string => {
      try {
        toManifest(loadTomlFile(stageFile(toml)).doc);
        return 'no error';
      } catch (error) {
        return (error as Error).message;
      }
    };

    it('accepts and retains it, in order, when the proxy opts in to POST', () => {
      const toml = build(`${PROXY}allow_post = true\n`, `\n[[extensions.blocks.schema]]\nkey = "when"\nlabel = "When"\ntype = "date"\n${SUBMIT}`);
      const { manifest } = toManifest(loadTomlFile(stageFile(toml)).doc);
      const schema = (manifest.extensions as { blocks: { schema: { type: string; key: string; label: string }[] }[] }).blocks[0].schema;
      expect(schema.map((field) => field.type)).toEqual(['date', 'submit']);
      expect(schema[1]).toMatchObject({ key: 'send', label: 'Send', type: 'submit' });
    });

    it('refuses it without allow_post (absent, false, or no proxy at all) with the backend wording', () => {
      const wording = 'The manifest.extensions.blocks[0].schema declares a submit primitive, which needs extensions.proxy.allow_post: true.';
      expect(message(build(PROXY, SUBMIT))).toContain(wording);
      expect(message(build(`${PROXY}allow_post = false\n`, SUBMIT))).toContain(wording);
      expect(message(build('', SUBMIT))).toContain(wording);
    });

    it('allows one per block only, and keeps the input primitive list unchanged', () => {
      expect(message(build(`${PROXY}allow_post = true\n`, `${SUBMIT}${SUBMIT.replace('"send"', '"again"')}`))).toContain(
        'may declare at most one submit primitive.',
      );
      const bad = build(`${PROXY}allow_post = true\n`, '\n[[extensions.blocks.schema]]\nkey = "x"\nlabel = "X"\ntype = "text"\n');
      expect(message(bad)).toContain('The schema primitive must be one of: date, time, select, submit, line_text.');
    });
  });

  it('requires https on link/image/notify URLs like the other app URLs', () => {
    const bad = (toml: string): string => {
      try {
        toManifest(loadTomlFile(stageFile(toml)).doc);
        return 'no error';
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(bad(`${BASE}${BLOCK}link_url = "http://x.example.com/l"\n`)).toContain('must be an https URL');
    expect(bad(`${BASE}\n[dashboard]\n[[dashboard.actions]]\nkey = "b"\ntitle = "B"\ntarget = "order-details"\nscope = "merchant-business_profile-read"\neffect = "order_appointment"\nnotify_url = "http://x.example.com/n"\n`)).toContain('must be an https URL');
  });

  it('parses the CLI-only [dev] table and strips it from the manifest (never sent, like handle)', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}\n[dev]\ncommand = "tsx watch src/index.ts"\nport = 3001\n`));
    const { manifest, dev } = toManifest(doc);
    expect(dev).toEqual({ command: 'tsx watch src/index.ts', port: 3001 });
    expect(manifest).not.toHaveProperty('dev');
    expect(Object.keys(manifest)).not.toContain('dev');
    const dir = stage({ [APP_TOML]: `${BASE}\n[dev]\ncommand = "tsx watch src/index.ts"\n` });
    expect(loadApp(dir).dev).toEqual({ command: 'tsx watch src/index.ts', port: 3000 });
  });

  it('defaults [dev].port and rejects a missing command, a bad port and stray keys (exit 2)', () => {
    const bare = loadTomlFile(stageFile(`${BASE}\n[dev]\ncommand = "npm run dev"\n`));
    expect(toManifest(bare.doc).dev).toEqual({ command: 'npm run dev', port: 3000 });
    expect(() => toManifest(loadTomlFile(stageFile(`${BASE}\n[dev]\nport = 3000\n`)).doc)).toThrow(
      'The dev.command field is required (how `queek app dev` starts the app, e.g. "node ./server.js").',
    );
    expect(() => toManifest(loadTomlFile(stageFile(`${BASE}\n[dev]\ncommand = "x"\nport = 99999\n`)).doc)).toThrow(
      'The dev.port must be a port number (1-65535).',
    );
    expect(() => toManifest(loadTomlFile(stageFile(`${BASE}\n[dev]\ncommand = "x"\nwatch = true\n`)).doc)).toThrow(
      "Unknown field 'watch' in manifest.dev.",
    );
    try {
      toManifest(loadTomlFile(stageFile(`${BASE}\n[dev]\nport = 3000\n`)).doc);
      expect.unreachable('expected a TomlError');
    } catch (error) {
      expect(error).toBeInstanceOf(TomlError);
      expect((error as Error & { exitCode: number }).exitCode).toBe(2);
    }
  });

  it('keeps the recorded [dev] table across config link --force (the server manifest has none)', () => {
    const existing = `${BASE}\n[dev]\ncommand = "tsx watch src/index.ts"\nport = 3001\n`;
    const linked = '# queek.app.toml — local source of truth\nslug = "hello"\nname = "Hello World"\n\n[access]\nscopes = ["merchant-business_profile-read"]\n\n[app]\ninstall_url = "https://hello.example.com/install"\nuninstall_url = "https://hello.example.com/uninstall"\n';
    const kept = preserveDevTable(existing, linked);
    expect(kept).toContain('[dev]');
    expect(kept).toContain('command = "tsx watch src/index.ts"');
    // And the kept file still validates with the same table.
    expect(toManifest(loadTomlFile(stageFile(kept)).doc).dev).toEqual({ command: 'tsx watch src/index.ts', port: 3001 });
    expect(preserveDevTable(`${BASE}\n`, linked)).toBe(linked);
    expect(preserveDevTable('not toml [[[', linked)).toBe(linked);
  });

  it('uses the backend sentence for topics-without-receiver', () => {
    const { doc } = loadTomlFile(stageFile(`${BASE}\n[webhooks]\ntopics = ["orders/updated"]\n`));
    expect(() => toManifest(doc)).toThrow('webhook_topics needs webhook_url: topics without a receiver URL are refused.');
  });

  it('requires key + title on every extension block (backend key/title rules, exit 2)', () => {
    const noTitle = BLOCK.replace('title = "Recommendations"\n', '');
    const noKey = BLOCK.replace('key = "recs"\n', '');
    expect(() => toManifest(loadTomlFile(stageFile(`${BASE}${noTitle}`)).doc)).toThrow(
      'The manifest.extensions.blocks[0].title field is required (max 80).',
    );
    expect(() => toManifest(loadTomlFile(stageFile(`${BASE}${noKey}`)).doc)).toThrow(
      'The manifest.extensions.blocks[0].key must match [a-z0-9_]{1,64}.',
    );
    const longTitle = BLOCK.replace('title = "Recommendations"', `title = "${'T'.repeat(81)}"`);
    expect(() => toManifest(loadTomlFile(stageFile(`${BASE}${longTitle}`)).doc)).toThrow(
      'The manifest.extensions.blocks[0].title field is required (max 80).',
    );
  });

  it('requires key + title on every dashboard block, action and print row (exit 2)', () => {
    const block = (body: string): string => `${BASE}\n[dashboard]\n[[dashboard.blocks]]\n${body}target = "order-details"\n`;
    const action = (body: string): string =>
      `${BASE}\n[dashboard]\n[[dashboard.actions]]\n${body}target = "order-details"\nscope = "merchant-business_profile-read"\neffect = "order_appointment"\nnotify_url = "https://hello.example.com/notify"\n`;
    const print = (body: string): string => `${BASE}\n[dashboard]\n[[dashboard.print]]\n${body}target = "order-print"\n`;
    expect(() => toManifest(loadTomlFile(stageFile(block('key = "b"\n'))).doc)).toThrow(
      'The manifest.dashboard.blocks[0].title field is required (max 80).',
    );
    expect(() => toManifest(loadTomlFile(stageFile(block('title = "B"\n'))).doc)).toThrow(
      'The manifest.dashboard.blocks[0].key must match [a-z0-9_]{1,64}.',
    );
    expect(() => toManifest(loadTomlFile(stageFile(action('key = "a"\n'))).doc)).toThrow(
      'The manifest.dashboard.actions[0].title field is required (max 80).',
    );
    expect(() => toManifest(loadTomlFile(stageFile(action('title = "A"\n'))).doc)).toThrow(
      'The manifest.dashboard.actions[0].key must match [a-z0-9_]{1,64}.',
    );
    expect(() => toManifest(loadTomlFile(stageFile(print('key = "p"\n'))).doc)).toThrow(
      'The manifest.dashboard.print[0].title field is required (max 80).',
    );
    expect(() => toManifest(loadTomlFile(stageFile(print('title = "P"\n'))).doc)).toThrow(
      'The manifest.dashboard.print[0].key must match [a-z0-9_]{1,64}.',
    );
  });

  it('mirrors the backend length caps locally (exit 2, never a 422)', () => {
    const bad = (toml: string): string => {
      try {
        toManifest(loadTomlFile(stageFile(toml)).doc);
        return 'no error';
      } catch (error) {
        expect(error).toBeInstanceOf(TomlError);
        return (error as Error).message;
      }
    };
    const long = (n: number): string => 'x'.repeat(n);
    expect(bad(`${BASE}\n[[settings]]\nkey = "s"\nlabel = "S"\ntype = "string"\nhelp = "${long(501)}"\n`)).toContain(
      'The settings[0].help field must be a string (max 500).',
    );
    expect(bad(`${BASE}${BLOCK}description = "${long(501)}"\n`)).toContain(
      'The manifest.extensions.blocks[0].description field must be a string (max 500).',
    );
    expect(bad(`${BASE}\n[extensions.proxy]\nurl = "https://x.example.com/${long(2028)}"\nsubpath = "hello"\n`)).toContain(
      'The extensions.proxy.url must not be longer than 2048 characters.',
    );
    expect(bad(`${BASE}\n[dashboard]\n[[dashboard.print]]\nkey = "p"\ntitle = "P"\ntarget = "order-print"\n${'[[dashboard.print.fields]]\nkey = "f"\nlabel = "F"\n'.repeat(21)}`)).toContain(
      'The manifest.dashboard.print[0].fields must not have more than 20 fields.',
    );
    const manyOptions = Array.from({ length: 51 }, (_, i) => `"o${i}"`).join(', ');
    expect(
      bad(`${BASE}${BLOCK}[[extensions.blocks.schema]]\nkey = "c"\nlabel = "C"\ntype = "select"\noptions = [${manyOptions}]\n`),
    ).toContain('The manifest.extensions.blocks[0].schema[0].options must not have more than 50 options.');
    expect(
      bad(`${BASE}\n[[settings]]\nkey = "s"\nlabel = "S"\ntype = "select"\noptions = ["${long(121)}"]\n`),
    ).toContain('The settings[0].options[0] must be a string (max 120).');
  });
});

describe('[[extensions.nav]] — the app menu in the dashboard sidebar', () => {
  const withNav = (nav: string) =>
    `${BASE}
[extensions]
merchant_page_url = "https://hello.example.com/admin"

${nav}`;

  it('maps label + path onto manifest.extensions.nav', () => {
    const dir = stage({
      [APP_TOML]: withNav(`[[extensions.nav]]
label = "Bookings"
path = "/admin"

[[extensions.nav]]
label = "Services"
path = "/admin/services"
`),
    });
    const { manifest } = loadApp(dir);
    expect((manifest.extensions as { nav: unknown }).nav).toEqual([
      { label: 'Bookings', path: '/admin' },
      { label: 'Services', path: '/admin/services' },
    ]);
  });

  it.each([
    ['//evil.com/x'],
    ['https://evil.com'],
    ['/admin/../secrets'],
    ['/admin/%2e%2e/secrets'],
    ['/admin\\\\x'],
    ['/other'],
    ['/adminx'],
    ['services'],
  ])('refuses the path %s', (path) => {
    const dir = stage({ [APP_TOML]: withNav(`[[extensions.nav]]\nlabel = "X"\npath = "${path}"\n`) });
    expect(() => loadApp(dir)).toThrow(/extensions\.nav\[0\]\.path/);
  });

  it('refuses a long label, more than 10 items, and nav without a merchant page', () => {
    const long = stage({ [APP_TOML]: withNav(`[[extensions.nav]]\nlabel = "${'x'.repeat(41)}"\npath = "/admin"\n`) });
    expect(() => loadApp(long)).toThrow(/label/);
    const many = Array.from({ length: 11 }, (_, i) => `[[extensions.nav]]\nlabel = "N${i}"\npath = "/admin/n${i}"\n`).join('\n');
    expect(() => loadApp(stage({ [APP_TOML]: withNav(many) }))).toThrow(/more than 10/);
    const noPage = stage({ [APP_TOML]: `${BASE}\n[[extensions.nav]]\nlabel = "X"\npath = "/x"\n` });
    expect(() => loadApp(noPage)).toThrow(/merchant_page_url/);
  });
});

describe('[[extensions.embeds]] — storefront embeds', () => {
  const embed = (overrides = '') => `${BASE}\n[[extensions.embeds]]\nkey = "contact_form"\ntitle = "Contact us"\ntarget = "body"\nurl = "https://forms.example.com/embed"\ncapabilities = ["chat-bubble"]\n${overrides}`;
  const parsed = (toml: string) => toManifest(loadTomlFile(stageFile(toml)).doc).manifest;

  it('maps TOML array tables into extensions.embeds and round-trips the manifest', () => {
    const withSetting = `${BASE}\n[[settings]]\nkey = "greeting"\nlabel = "Greeting"\ntype = "string"\n${embed().split(BASE).pop()!.replace('capabilities =', 'settings = ["greeting"]\ncapabilities =')}`;
    const manifest = parsed(withSetting);
    expect(manifest.settings).toEqual([{ key: 'greeting', label: 'Greeting', type: 'string' }]);
    expect((manifest.extensions as { embeds: unknown[] }).embeds).toEqual([{
      key: 'contact_form', title: 'Contact us', target: 'body', url: 'https://forms.example.com/embed',
      capabilities: ['chat-bubble'], settings: ['greeting'],
    }]);
    expect(toManifest(loadTomlFile(stageFile(fromManifest(manifest))).doc).manifest).toEqual(manifest);
  });

  it('accepts first-party temporary app hosts and rejects Queek host scopes', () => {
    expect(() => parsed(embed().replace('forms.example.com', 'x.apps.queek.app'))).not.toThrow();
    for (const host of ['x.apps.queek.com.ng', 'apps.queek.com.ng', 'x.apps.usequeek.com', 'usequeek.com', 'queek.com.ng:8443']) {
      expect(() => parsed(embed().replace('forms.example.com', host))).toThrow(/must not share a Queek origin/);
    }
  });

  it('counts embed title characters as Unicode code points', () => {
    expect(() => parsed(embed().replace('Contact us', '😀'.repeat(60)))).not.toThrow();
    expect(() => parsed(embed().replace('Contact us', 'x'.repeat(81)))).toThrow(/title is required/);
  });

  it('caps raw embed settings at 12 before deduplicating', () => {
    const setting = `\n[[settings]]\nkey = "s"\nlabel = "Setting"\ntype = "string"\n`;
    const references = (count: number) => `settings = [${Array.from({ length: count }, () => '"s"').join(', ')}]\n`;
    const withReferences = (count: number) => `${BASE}${setting}${embed().split(BASE).pop()!.replace('capabilities =', `${references(count)}capabilities =`)}`;
    expect((parsed(withReferences(12)).extensions as { embeds: { settings: string[] }[] }).embeds[0].settings).toEqual(['s']);
    expect(() => parsed(withReferences(13))).toThrow(/settings must not have more than 12 entries/);
  });

  it.each([
    ['bad key', embed().replace('contact_form', 'Bad-key'), /key must match/],
    ['missing title', embed().replace('title = "Contact us"\n', ''), /title is required/],
    ['long title', embed().replace('Contact us', 'x'.repeat(81)), /title is required/],
    ['wrong target', embed().replace('target = "body"', 'target = "head"'), /target must be "body"/],
    ['non HTTPS URL', embed().replace('https://', 'http://'), /must be an https URL/],
    ['URL fragment', embed().replace('/embed"', '/embed#form"'), /must not contain a fragment/],
    ['Queek origin', embed().replace('forms.example.com', 'forms.usequeek.com'), /must not share a Queek origin/],
    ['no capability', embed().replace('["chat-bubble"]', '[]'), /exactly one/],
    ['multiple capabilities', embed().replace('["chat-bubble"]', '["chat-bubble", "banner"]'), /exactly one/],
    ['unknown capability', embed().replace('chat-bubble', 'support-bubble'), /exactly one/],
    ['unknown setting key', embed().replace('capabilities =', 'settings = ["missing"]\ncapabilities ='), /settings keys must exist in \[\[settings\]\]/],
    ['secret setting key', `${BASE}\n[[settings]]\nkey = "private"\nlabel = "Private"\ntype = "secret"\n${embed().split(BASE).pop()!.replace('capabilities =', 'settings = ["private"]\ncapabilities =')}`, /cannot expose secret setting/],
    ['unknown property', embed() + 'extra = true\n', /Unknown field 'extra'/],
  ])('rejects %s', (_label, toml, error) => expect(() => parsed(toml)).toThrow(error));

  it('enforces the three-embed cap and unique embed keys', () => {
    const rows = Array.from({ length: 4 }, (_, i) => `[[extensions.embeds]]\nkey = "e${i}"\ntitle = "Embed ${i}"\ntarget = "body"\nurl = "https://forms.example.com/${i}"\ncapabilities = ["banner"]\n`).join('\n');
    expect((parsed(`${BASE}\n${rows.slice(0, rows.indexOf('[[extensions.embeds]]\nkey = "e3"'))}`).extensions as { embeds: unknown[] }).embeds).toHaveLength(3);
    expect(() => parsed(`${BASE}\n${rows}`)).toThrow('must not have more than 3 embeds');
    const duplicate = rows.slice(0, rows.indexOf('[[extensions.embeds]]\nkey = "e2"')).replace('key = "e1"', 'key = "e0"');
    expect(() => parsed(`${BASE}\n${duplicate}`)).toThrow('Storefront embed keys must be unique.');
  });

  describe('link-button — Queek draws the button, the app supplies only the link', () => {
    const link = (overrides = '') => `${BASE}\n[[extensions.embeds]]\nkey = "chat"\ntitle = "Chat button"\ntarget = "body"\ncapabilities = ["link-button"]\nlabel = "Chat on WhatsApp"\nicon = "whatsapp"\nlink = "whatsapp_link"\n${overrides}`;

    it('maps a link-button with no url and no settings, and round-trips the manifest', () => {
      const manifest = parsed(link('position = "bottom-left"\n'));
      expect((manifest.extensions as { embeds: unknown[] }).embeds).toEqual([{
        key: 'chat', title: 'Chat button', target: 'body', capabilities: ['link-button'],
        label: 'Chat on WhatsApp', icon: 'whatsapp', link: 'whatsapp_link', position: 'bottom-left',
      }]);
      expect(toManifest(loadTomlFile(stageFile(fromManifest(manifest))).doc).manifest).toEqual(manifest);
    });

    it('leaves the position out when it is not declared, and counts toward the three-embed cap', () => {
      expect((parsed(link()).extensions as { embeds: Record<string, unknown>[] }).embeds[0]).not.toHaveProperty('position');
      const rows = Array.from({ length: 4 }, (_, i) => `[[extensions.embeds]]\nkey = "c${i}"\ntitle = "Chat ${i}"\ntarget = "body"\ncapabilities = ["link-button"]\nlabel = "Chat"\nicon = "chat"\nlink = "l${i}"\n`).join('\n');
      expect(() => parsed(`${BASE}\n${rows}`)).toThrow('must not have more than 3 embeds');
    });

    it.each([
      ['a url (nothing is framed)', link('url = "https://x.example.com/e"\n'), /Unknown field 'url'/],
      ['settings', link('settings = ["a"]\n'), /Unknown field 'settings'/],
      ['a missing label', link().replace('label = "Chat on WhatsApp"\n', ''), /label is required/],
      ['a long label', link().replace('Chat on WhatsApp', 'x'.repeat(41)), /label is required/],
      ['an unknown icon', link().replace('"whatsapp"', '"skype"'), /icon must be one of: whatsapp, telegram, messenger, chat/],
      ['a missing link key', link().replace('link = "whatsapp_link"\n', ''), /link must name an installation metafield key/],
      ['a link key with a dot', link().replace('whatsapp_link', 'a.b'), /link must name an installation metafield key/],
      ['an unknown corner', link('position = "top-left"\n'), /position must be/],
    ])('rejects %s', (_label, toml, error) => expect(() => parsed(toml)).toThrow(error));

    it('names link-button among the capabilities when the capability is unknown', () => {
      expect(() => parsed(embed().replace('chat-bubble', 'support-bubble'))).toThrow(/scroll-top, link-button/);
    });
  });

  it('measures descriptor size in UTF-8 bytes', () => {
    const manifest = parsed(embed());
    const descriptor = (manifest.extensions as { embeds: unknown[] }).embeds[0];
    expect(new TextEncoder().encode(JSON.stringify(descriptor)).byteLength).toBeLessThanOrEqual(4096);
    expect(isEmbedDescriptorWithinLimit({ payload: 'x'.repeat(4090) })).toBe(false);
    expect(isEmbedDescriptorWithinLimit({ payload: 'x'.repeat(4000) })).toBe(true);
  });

  it('rejects a multibyte URL over the descriptor byte limit on manifest import', () => {
    const manifest = parsed(embed());
    const extensions = manifest.extensions as { embeds: Record<string, unknown>[] };
    const oversized = {
      ...manifest,
      extensions: { ...extensions, embeds: [{ ...extensions.embeds[0], url: `https://forms.example.com/${'💠'.repeat(1000)}` }] },
    };
    expect(() => toManifest(loadTomlFile(stageFile(fromManifest(oversized))).doc)).toThrow(/descriptor byte limit/);
  });
});

describe('manifest key snapshot (drift tripwire)', () => {
  it('pins the sorted MANIFEST_KEYS + extensions sub-keys against the accepted keys', () => {
    const drift =
      'the accepted manifest keys changed — update MANIFEST_KEYS + this snapshot consciously';
    expect([...MANIFEST_KEYS].sort(), drift).toEqual([
      'ai', 'category', 'dashboard', 'demo_url', 'description', 'description_long', 'developer',
      'developer_url', 'distribution', 'extensions', 'highlights', 'icon',
      'install_url', 'logo_url', 'name', 'optional_scopes', 'pricing',
      'privacy_url', 'scopes', 'settings', 'settings_url', 'slug', 'support_url',
      'tagline', 'uninstall_url', 'version', 'video_url', 'webhook_topics', 'webhook_url',
      'payment_provider', 'store',
    ].sort());
    expect([...EXTENSION_KEYS].sort(), drift).toEqual(['blocks', 'embeds', 'merchant_page_url', 'nav', 'proxy']);
  });
});

describe('[access] optional_scopes (backend optional-scopes branch)', () => {
  const withAccess = (access: string): string => BASE.replace(
    'scopes = ["merchant-business_profile-read"]',
    `scopes = ["merchant-business_profile-read"]\n${access}`,
  );

  it('round-trips toml → manifest → toml, absent when undeclared', () => {
    const { manifest } = toManifest(loadTomlFile(stageFile(withAccess('optional_scopes = ["merchant-orders-read"]\n'))).doc);
    expect(manifest.optional_scopes).toEqual(['merchant-orders-read']);
    const back = toManifest(loadTomlFile(stageFile(fromManifest(manifest as Record<string, unknown>))).doc);
    expect(back.manifest.optional_scopes).toEqual(['merchant-orders-read']);
    const plain = toManifest(loadTomlFile(stageFile(BASE)).doc);
    expect(plain.manifest.optional_scopes).toBeUndefined();
    expect(fromManifest(plain.manifest as Record<string, unknown>)).not.toContain('optional_scopes');
  });

  it('allows an empty required list (backend present,array)', () => {
    const empty = BASE.replace('scopes = ["merchant-business_profile-read"]', 'scopes = []');
    const { manifest } = toManifest(loadTomlFile(stageFile(empty)).doc);
    expect(manifest.scopes).toEqual([]);
  });

  it('refuses overlap with required scopes and non-grantable entries, like scopes', () => {
    const overlap = withAccess('optional_scopes = ["merchant-business_profile-read"]\n');
    expect(() => toManifest(loadTomlFile(stageFile(overlap)).doc)).toThrow(
      'Optional scopes must not repeat required scopes: merchant-business_profile-read.',
    );
    const nonDelegable = withAccess('optional_scopes = ["merchant-apps-install"]\n');
    expect(() => toManifest(loadTomlFile(stageFile(nonDelegable)).doc)).toThrow('can never be granted');
    const stray = BASE.replace('[access]', '[access]\nextra = 1');
    expect(() => toManifest(loadTomlFile(stageFile(stray)).doc)).toThrow("Unknown field 'extra' in manifest.access.");
  });

  it('grants a dashboard action scope from either tier', () => {
    const action = (scope: string): string => `
${withAccess('optional_scopes = ["merchant-orders-read"]\n')}
[dashboard]
[[dashboard.actions]]
key = "book"
title = "Book"
target = "order-details"
scope = "${scope}"
effect = "order_appointment"
notify_url = "https://hello.example.com/notify"
`;
    const { manifest } = toManifest(loadTomlFile(stageFile(action('merchant-orders-read'))).doc);
    expect((manifest.dashboard as { actions: unknown[] }).actions).toHaveLength(1);
    expect(() => toManifest(loadTomlFile(stageFile(action('merchant-orders-write'))).doc)).toThrow('never grants');
  });
});

describe('line_text (the shopper text input on a product page)', () => {
  interface ParityRow { name: string; slug: string; valid: boolean; proxy: boolean; rule: string | null; blocks: unknown[] }
  const parity = JSON.parse(readFileSync(new URL('./fixtures/line-text-parity.json', import.meta.url), 'utf8')) as {
    namespaces: { slug: string; namespace: string }[];
    rows: ParityRow[];
  };
  const FIELD = '\n[[extensions.blocks.schema]]\nkey = "engraving"\nlabel = "Engraving text"\ntype = "line_text"\n';
  const LINE_BLOCK = `${BLOCK}available_if = "declared_products"\n`;
  const message = (toml: string): string => {
    try {
      toManifest(loadTomlFile(stageFile(toml)).doc);
      return 'no error';
    } catch (error) {
      return (error as Error).message;
    }
  };
  const fromRow = (row: ParityRow): Record<string, unknown> => {
    const doc = loadTomlFile(stageFile(BASE)).doc;
    doc.slug = row.slug;
    doc.extensions = { ...(row.proxy ? { proxy: { url: 'https://x.example.com/p', subpath: 'hello', allow_post: true } } : {}), blocks: row.blocks };
    return doc;
  };

  it('accepts line_text', () => {
    const { manifest, warnings } = toManifest(loadTomlFile(stageFile(`${BASE}${LINE_BLOCK}${FIELD}required = true\nmax_length = 30\n`)).doc);
    expect(warnings).toEqual([]);
    const schema = (manifest.extensions as { blocks: { schema: Record<string, unknown>[] }[] }).blocks[0].schema;
    expect(schema).toEqual([{ key: 'engraving', label: 'Engraving text', type: 'line_text', required: true, max_length: 30 }]);
  });

  it('needs no proxy', () => {
    expect(message(`${BASE}${LINE_BLOCK}${FIELD}`)).toBe('no error');
  });

  it('refuses a max_length outside 1..500 or off a line_text field, and a line_text block without declared_products', () => {
    expect(message(`${BASE}${LINE_BLOCK}${FIELD}max_length = 501\n`)).toContain('max_length must be a whole number from 1 to 500');
    expect(message(`${BASE}${LINE_BLOCK}\n[[extensions.blocks.schema]]\nkey = "when"\nlabel = "When"\ntype = "date"\nmax_length = 5\n`)).toContain(
      'max_length is only valid on a line_text field',
    );
    expect(message(`${BASE}${BLOCK}${FIELD}`)).toContain('must set available_if to declared_products');
  });

  it('names the maximum key length for the slug', () => {
    const slug = 'a'.repeat(40);
    const toml = `${BASE.replace('slug = "hello"', `slug = "${slug}"`)}${LINE_BLOCK}${FIELD.replace('engraving', 'k'.repeat(30))}`;
    expect(message(toml)).toContain('may be at most 19 characters');
  });

  /** Each refusal rule in the fixture, as the message lines this validator gives for it. */
  const RULE_MESSAGES: Record<string, RegExp> = {
    max_length_value: /max_length must be a whole number from 1 to 500\.$/,
    max_length_placement: /max_length is only valid on a line_text field\.$/,
    no_mixing: /may not mix line_text fields with other primitives\.$/,
    requires_declared_products: /must set available_if to declared_products\.$/,
    field_cap: /^A manifest may declare at most 3 line_text fields\.$/,
    unique_keys: /is already used by another line_text field\.$/,
    derived_key_length: /may be at most \d+ characters for this app|slug is too long to declare a line_text field/,
    bearer_key: /may not be claim, reschedule_url, cancel_url, download_url\.$/,
    label: /label must not be empty\.$|label is required \(max 120\)\.$/,
    required: /required must be true or false\.$/,
  };

  const ROUTE_REFUSES = new Set(['no-break-space-only label passes (the API does not trim it)', 'zero-width-space-only label passes (the API does not trim it)']);

  it('parity fixture matches the backend table', () => {
    expect(parity.rows.length).toBeGreaterThan(30);
    for (const row of parity.rows) {
      let failure: string | null = null;
      try {
        toManifest(fromRow(row));
      } catch (error) {
        failure = (error as Error).message;
      }
      // The table pins the validator on its own. The deploy route trims every string first, so a label of
      // only no-break or zero-width spaces is refused there (verified against the real middleware).
      if (ROUTE_REFUSES.has(row.name)) {
        expect(failure, row.name).toMatch(/label must not be empty\.$/);
      } else if (row.valid) {
        expect(failure, row.name).toBeNull();
        expect(row.rule, row.name).toBeNull();
      } else {
        const pattern = RULE_MESSAGES[row.rule ?? ''];
        expect(pattern, `${row.name}: unknown rule`).toBeDefined();
        expect(failure, row.name).not.toBeNull();
        for (const line of (failure ?? '').split('\n')) expect(line, row.name).toMatch(pattern);
      }
    }
  });

  it('namespace parity table', () => {
    expect(parity.namespaces.map((entry) => entry.slug)).toEqual(['my-app', 'a--b', 'queek-translator', 'x1']);
    for (const entry of parity.namespaces) expect(`app.${lineTextNamespace(entry.slug)}.`, entry.slug).toBe(entry.namespace);
  });

  it('refuses a key that equals a bearer suffix and accepts keys that merely contain one', () => {
    for (const key of ['claim', 'reschedule_url', 'cancel_url', 'download_url']) {
      expect(message(`${BASE}${LINE_BLOCK}${FIELD.replace('engraving', key)}`), key).toContain('may not be claim, reschedule_url, cancel_url, download_url');
    }
    for (const key of ['my_claim', 'claim_note', 'reclaim']) {
      expect(message(`${BASE}${LINE_BLOCK}${FIELD.replace('engraving', key)}`), key).toBe('no error');
    }
  });

  describe('dashboard blocks and actions', () => {
    const DASH = `${BASE}\n[dashboard]\n[[dashboard.blocks]]\nkey = "b"\ntitle = "B"\ntarget = "order-details"\n`;
    const dashField = (body: string): string => `${DASH}[[dashboard.blocks.schema]]\nkey = "f"\nlabel = "F"\n${body}`;

    it('dashboard schemas refuse line_text and max_length', () => {
      expect(message(dashField('type = "line_text"\n'))).toContain('The schema primitive must be one of: date, time, select, text, slot-list.');
      expect(message(dashField('type = "text"\nmax_length = 30\n'))).toContain("Unknown field 'max_length' in manifest.dashboard.blocks.schema[0].");
    });

    it('dashboard schemas validate exactly as before', () => {
      expect(message(dashField('type = "text"\n'))).toBe('no error');
      expect(message(dashField('type = "select"\noptions = ["a"]\n'))).toBe('no error');
      expect(message(dashField('type = "submit"\n'))).toContain('The schema primitive must be one of: date, time, select, text, slot-list.');
    });
  });
});

describe('[ai] — what Queek AI may use in the app', () => {
  // The [ai] section of the Booking app's queek.app.toml, as written there.
  const AI = `
[ai]
summary = "Takes bookings for services such as car wash, cleaning, laundry and beauty: staff, working hours and the booked time slots."

[[ai.tools]]
key = "upcoming_bookings"
description = "Upcoming bookings (confirmed, or paid and waiting for review) for the next few days, soonest first, with the service, status and order number."

[[ai.tools.inputs]]
key = "days"
type = "integer"
label = "Days ahead"
required = false
min = 1
max = 30

[ai.tools.output]
list = true

[[ai.tools.output.fields]]
key = "date"
type = "date"

[[ai.tools.output.fields]]
key = "order"
type = "integer"

[[ai.actions]]
key = "open_settings"
description = "Open the booking settings, pre-filled."
page = "/admin/settings"

[[ai.actions.inputs]]
key = "note"
type = "text"
max_length = 120
`;
  const parsed = (toml: string): Record<string, unknown> => toManifest(loadTomlFile(stageFile(toml)).doc).manifest;
  const message = (toml: string): string => {
    try {
      parsed(toml);
      return 'no error';
    } catch (error) {
      return (error as Error).message;
    }
  };
  // `[ai]` is its own top-level table, so the whole of it goes after the tables of BASE.
  const withAi = (ai: string): string => `${BASE}${ai}`;

  it('maps the [ai] table into manifest.ai in the shape the API takes', () => {
    expect(parsed(withAi(AI)).ai).toEqual({
      summary: 'Takes bookings for services such as car wash, cleaning, laundry and beauty: staff, working hours and the booked time slots.',
      tools: [{
        key: 'upcoming_bookings',
        description: 'Upcoming bookings (confirmed, or paid and waiting for review) for the next few days, soonest first, with the service, status and order number.',
        inputs: [{ key: 'days', type: 'integer', label: 'Days ahead', required: false, min: 1, max: 30 }],
        output: { list: true, fields: [{ key: 'date', type: 'date' }, { key: 'order', type: 'integer' }] },
      }],
      actions: [{ key: 'open_settings', description: 'Open the booking settings, pre-filled.', page: '/admin/settings', inputs: [{ key: 'note', type: 'text', max_length: 120 }] }],
    });
  });

  it('sends no ai key when the toml has no [ai]', () => {
    expect(parsed(BASE)).not.toHaveProperty('ai');
  });

  it('refuses an unknown key inside [ai] with the API wording', () => {
    expect(message(withAi(`${AI}\n[ai.extra]\nx = 1\n`))).toBe("Unknown field 'extra' in ai.");
    expect(message(withAi('\n[ai]\nsummary = "ok"\nwidgets = []\n'))).toBe("Unknown field 'widgets' in ai.");
  });

  it('checks only the shape of the section; the API owns the rules inside', () => {
    expect(message(top('ai = "x"\n'))).toBe('The ai section must be a table.');
    expect(message(withAi('\n[ai]\ntools = "x"\n'))).toBe('ai.tools must be a list.');
    expect(message(withAi('\n[ai]\nactions = ["x"]\n'))).toBe('ai.actions[0] must be an object.');
    expect(message(withAi('\n[ai]\nsummary = "  "\n'))).toBe('ai.summary must be a non-empty string of at most 1000 characters.');
    // A bad key or type inside a tool is not judged here: the API's own message comes back at deploy.
    expect(message(withAi('\n[ai]\n[[ai.tools]]\nkey = "Bad Key"\n'))).toBe('no error');
  });

  it('writes ai back to the toml and reads it again unchanged (the stored form has nulls)', () => {
    const { manifest } = toManifest(loadTomlFile(stageFile(withAi(AI))).doc);
    expect(toManifest(loadTomlFile(stageFile(fromManifest(manifest))).doc).manifest).toEqual(manifest);
    const stored = { ...manifest, ai: { summary: null, tools: [], actions: [] } };
    expect(toManifest(loadTomlFile(stageFile(fromManifest(stored))).doc).manifest.ai).toEqual({ tools: [], actions: [] });
  });
});
