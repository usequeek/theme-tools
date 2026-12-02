import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { describe, expect, it } from 'vitest';
import { readLiquidTheme, variantImagesOf, servicesServedBy } from '../src/index.js';
import { demoPages } from '../src/liquid/manifest.js';
import { theme } from './liquid-helpers.js';

/**
 * `readLiquidTheme` emits the keys the backend keeps on the theme's own row (tags, rank, categories, preview,
 * variant_images) from the theme's files alone, so a version carries everything its row needs. For Queek's own themes
 * they equal what the storefront's registry publishes today.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
/** Queek's own Liquid themes live in the storefront repo; CI of this repo has none, so the unit cases stand in there. */
const THEMES_DIR = process.env.QUEEK_THEMES_DIR ?? resolve(HERE, '../../../../../nextjs/queek_storefront/themes');
const REQUIRED = process.env.QUEEK_THEMES_REQUIRED === '1';
/** The live `/api/theme-registry` answer (registry.json plus the per-request `variant_images`), when the run has one. */
const ENRICHED = process.env.QUEEK_REGISTRY_ENRICHED;

const TWIN = {
  name: 'Demo', slug: 'demo', author: 'Outside Studio', version: '1.0.0', tags: ['light', 'warm'], rank: 3,
  default_demo: { template: 'fashion', label: 'Fashion', for: ['fashion', 'womens-fashion'], description: 'x' },
  demos: [{ id: 'beauty', template: 'beauty', label: 'Beauty', for: ['beauty-cosmetics'], description: 'x' }],
};
const SHOT = 'a screenshot';
const DEMO = {
  pages: {
    home: { content: [
      { type: 'gallery', variant: 'slider', data: { images: ['https://media.usequeek.com/theme-assets/demo/a.jpg'] } },
      { type: 'gallery', variant: 'slider', data: { images: ['https://media.usequeek.com/theme-assets/demo/b.jpg', 'https://media.usequeek.com/theme-assets/demo/c.jpg'] } },
      { type: 'image', data: { image: 'https://media.usequeek.com/theme-assets/demo/d.jpg' } },
      { type: 'content', variant: 'statement', data: { title: 'Words only' } },
    ] },
  },
};

const read = (overrides: Record<string, string | null> = {}) => readLiquidTheme(theme({ 'theme.config.json': JSON.stringify(TWIN), ...overrides }), 'demo').manifest;

describe('readLiquidTheme: the keys of the theme row', () => {
  it('reads tags and rank from theme.config.json', () => {
    expect(read()).toMatchObject({ tags: ['light', 'warm'], rank: 3 });
  });

  it('defaults to no tags and rank 0', () => {
    const manifest = read({ 'theme.config.json': JSON.stringify({ ...TWIN, tags: undefined, rank: undefined }) });
    expect(manifest).toMatchObject({ tags: [], rank: 0 });
  });

  it('derives the categories from what the templates are for, each service once, in the order a template names it', () => {
    expect(read().categories).toEqual(['fashion', 'beauty-cosmetics']);
    expect(servicesServedBy(['womens-fashion', 'fashion', 'not-a-business'])).toEqual(['fashion']);
  });

  it('previews at the bare slug for one template, and at the main template for a gallery', () => {
    const single = read({ 'theme.config.json': JSON.stringify({ ...TWIN, demos: [] }) });
    expect(single.preview_url).toBe('/demo');
    expect(read().preview_url).toBe('/demo~fashion');
  });

  it('knows the preview image from the screenshot bytes alone, and has none without a screenshot', () => {
    const sha = createHash('sha256').update(SHOT).digest('hex').slice(0, 16);
    expect(read({ 'theme.jpg': SHOT }).preview_image).toBe(`https://media.usequeek.com/theme-assets/demo/${sha}.jpg`);
    expect(read().preview_image).toBeNull();
  });

  it('keys the demo art by section type and variant, keeping the richest instance, and omits it when the demo has none', () => {
    expect(read({ 'demo.json': JSON.stringify(DEMO) }).variant_images).toEqual({
      'gallery/slider': ['https://media.usequeek.com/theme-assets/demo/b.jpg', 'https://media.usequeek.com/theme-assets/demo/c.jpg'],
      'image/default': ['https://media.usequeek.com/theme-assets/demo/d.jpg'],
    });
    expect(read()).not.toHaveProperty('variant_images');
    expect(variantImagesOf({ pages: [{ slug: 'home', content: [{ type: 'content', variant: 'x', data: { title: 'no art' } }] }] })).toBeUndefined();
  });

  it('emits none of them for a theme with no config, and takes the config it is given when the folder holds only theme.config.ts', () => {
    const dir = theme();
    const bare = readLiquidTheme(dir, 'demo').manifest;
    for (const key of ['tags', 'rank', 'categories', 'preview_url', 'preview_image', 'variant_images', 'demos']) expect(bare).not.toHaveProperty(key);
    expect(readLiquidTheme(dir, 'demo', { config: TWIN }).manifest).toMatchObject({ tags: ['light', 'warm'], rank: 3, categories: ['fashion', 'beauty-cosmetics'] });
  });

  it('lists every design as a card reads it, the main one first, with the registry\'s own names', () => {
    const sha = createHash('sha256').update('another screenshot').digest('hex').slice(0, 16);
    const demos = read({ 'theme.jpg': SHOT, 'demos/beauty.jpg': 'another screenshot' }).demos as Array<Record<string, unknown>>;
    expect(demos.map((design) => design.id)).toEqual(['default', 'beauty']);
    expect(demos[0]).toMatchObject({ template: 'fashion', template_label: 'Fashion', design_index: 1, design_label: null, label: 'Fashion', for: ['fashion', 'womens-fashion'], description: 'x', preview_url: '/demo~fashion', screenshot_file: 'theme.jpg' });
    expect(demos[1]).toMatchObject({ template: 'beauty', label: 'Beauty', preview_url: '/demo~beauty', screenshot_file: 'demos/beauty.jpg', preview_image: `https://media.usequeek.com/theme-assets/demo/${sha}.jpg` });
    expect(read().demos).toEqual(expect.arrayContaining([expect.objectContaining({ preview_image: null })]));
  });

  it('lists the variants a theme implements: its section files and core variants, scope and ids sorted', () => {
    const { implemented_variants: implemented, variants } = read();
    expect(Object.keys(implemented as object)).toEqual(Object.keys(variants).sort());
    for (const [scope, ids] of Object.entries(implemented as Record<string, string[]>)) expect(ids, scope).toEqual(variants[scope].map((variant) => variant.id as string).sort());
  });

  it('reads the pages of a demo store as a list (a page with no slug is no page) or as a map (the key stands in)', () => {
    expect(demoPages({ pages: [{ slug: 'home' }, { title: 'no slug' }, null] }).map((entry) => entry.slug)).toEqual(['home']);
    expect(demoPages({ pages: { home: { slug: 'start' }, about: {} } }).map((entry) => entry.slug)).toEqual(['start', 'about']);
    expect(demoPages({})).toEqual([]);
  });

  it('leaves what the section schemas and theme_info say as they were', () => {
    const dir = theme({ 'theme.config.json': JSON.stringify(TWIN) });
    const withRow = readLiquidTheme(dir, 'demo').manifest;
    const { tags: _t, rank: _r, categories: _c, preview_url: _u, preview_image: _i, variant_images: _v, demos: _d, ...rest } = withRow;
    expect(rest).toEqual(readLiquidTheme(dir, 'demo', { config: null }).manifest);
    expect(Object.keys(rest.variants).length).toBeGreaterThan(0);
  });
});

// `_`-prefixed folders are templates (the starter), never published, so never in the registry.
const names = existsSync(THEMES_DIR) ? readdirSync(THEMES_DIR).filter((name) => !name.startsWith('_') && existsSync(join(THEMES_DIR, name, 'layout', 'theme.liquid'))).sort() : [];
type Entry = Record<string, unknown>;
const registry: Entry[] = names.length > 0 ? JSON.parse(readFileSync(join(THEMES_DIR, 'registry.json'), 'utf8')) : [];
const enriched: Entry[] | null = ENRICHED ? (JSON.parse(readFileSync(ENRICHED, 'utf8')) as Entry[]) : null;

describe("Queek's own themes: the row keys read from the theme's files equal today's registry", () => {
  if (names.length === 0) {
    it.runIf(REQUIRED)('finds the Queek themes', () => {
      throw new Error(`QUEEK_THEMES_REQUIRED=1 but no Liquid theme is under ${THEMES_DIR} (set QUEEK_THEMES_DIR)`);
    });
    return;
  }

  // Required runs prove variant_images against the registry the storefront serves, not against the reader itself.
  it.runIf(REQUIRED)('has the live registry to compare variant_images with', () => {
    expect(ENRICHED, 'QUEEK_REGISTRY_ENRICHED=<a /api/theme-registry snapshot>').toBeDefined();
  });

  it('covers every theme the registry lists', () => {
    expect(names).toEqual(registry.map((entry) => entry.slug as string).sort());
  });

  const DESIGN_KEYS = ['id', 'template', 'template_label', 'design_index', 'design_label', 'label', 'for', 'description', 'preview_url', 'preview_image'];

  names.forEach((slug) => {
    it(`${slug}: tags, rank, categories, preview, designs and implemented variants equal registry.json${enriched ? ', variant_images equals the live registry' : ''}`, async () => {
      const dir = join(THEMES_DIR, slug);
      const jiti = createJiti(join(dir, 'theme.config.ts'), { moduleCache: false, fsCache: false, interopDefault: true });
      const config = await jiti.import<Record<string, unknown>>(join(dir, 'theme.config.ts'), { default: true });
      const { manifest } = readLiquidTheme(dir, slug, { config });
      const published = registry.find((entry) => entry.slug === slug) as Entry;
      for (const key of ['tags', 'rank', 'categories', 'preview_url', 'preview_image', 'implemented_variants']) expect(manifest[key], `${slug} ${key}`).toEqual(published[key]);
      const designs = manifest.demos as Array<Record<string, unknown>>;
      const publishedDesigns = published.demos as Array<Record<string, unknown>>;
      expect(designs.map((design) => design.id)).toEqual(publishedDesigns.map((design) => design.id));
      designs.forEach((design, at) => {
        for (const key of DESIGN_KEYS) expect(design[key], `${slug}~${design.id} ${key}`).toEqual(publishedDesigns[at][key]);
      });
      // What the check service stores is this entry: the backend refuses a registry over 256 KB (UploadedThemeRegistry::MAX_BYTES).
      const bytes = Buffer.byteLength(JSON.stringify(manifest));
      console.log(`[registry size] ${slug}: ${bytes} bytes`);
      expect(bytes, `${slug} registry bytes`).toBeLessThan(256 * 1024);
      const live = enriched?.find((entry) => entry.slug === slug);
      if (live) expect(manifest.variant_images, `${slug} variant_images`).toEqual(live.variant_images);
    });
  });
});
