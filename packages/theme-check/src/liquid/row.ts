/**
 * The keys of a theme's registry entry that no section schema holds and the backend keeps on the theme's own row: the
 * tags and rank a developer sets in `theme.config.json`, the categories its templates serve, the art each variant was
 * designed around, and where its preview is. They are read from the theme's own files, so a theme released from a
 * version writes the same row a registry sync does (the storefront's `registry.json` is only a cache of this).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundledVocabularyView, servicesServedBy, type VocabularyView } from '../utils/business-vocabulary.js';
import { variantImagesOf } from '../utils/theme-demo-images.js';
import { PRIMARY_DEMO_ID, demoFilePath } from '../utils/theme-demos.js';
import { designIndexEntry, designParam, designsOf, hasGallery, type ThemeDesign, type ThemeDesignsConfig } from '../utils/theme-designs.js';
import { screenshotFile, screenshotUrl } from '../utils/theme-templates.js';
import { UPLOAD_CONFIG_FILE } from './registry.js';

/** What of the theme config the row reads: the designs, and the two listing keys. */
export interface ThemeRowConfig extends ThemeDesignsConfig {
  tags?: unknown;
  rank?: unknown;
}

/**
 * One design of the theme as a listing card reads it: the registry's own names for the fields it shares (`label`,
 * `description`, `for`, `preview_url`, `preview_image`), and `screenshot_file`, the screenshot's path inside the theme.
 * Compositions and demo art are the demo store's (`ThemeDemoSource`), not listing data.
 */
export interface ThemeDesignListing {
  id: string;
  /** The template's key (`food`); null only for a main design that declares none. */
  template: string | null;
  /** The business the template is dressed as (`Restaurant & kitchen`): the card's industry. */
  template_label: string;
  design_index: number;
  /** What tells the design from its template's others; null when it names none. */
  design_label: string | null;
  /** The design's name: the template label, or `template — design` on every design of a template with more than one. */
  label: string;
  /** The businesses the template is for, in the vocabulary of `business-vocabulary.json`. */
  for: string[];
  description: string | null;
  preview_url: string;
  preview_image: string | null;
  screenshot_file: string;
}

export interface ThemeRowKeys {
  tags: string[];
  categories: string[];
  rank: number;
  /** The main design's preview path (`/medley~beauty`; `/allure` for a single-template theme). */
  preview_url: string;
  /** The main design's screenshot on Queek's media host, known from its bytes alone; null when the theme ships none. */
  preview_image: string | null;
  /** `{type}/{variant}` → the demo art, from `demo.json`; absent when the demo has none. */
  variant_images?: Record<string, string[]>;
  /** Every design, the main one (`demo.json`) first, then `demos[]` order. */
  demos: ThemeDesignListing[];
}

/** The twin (`theme.config.json`) of a theme folder, or null when it is missing or is not a JSON object. */
export function readThemeConfig(themeDir: string): ThemeRowConfig | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(themeDir, UPLOAD_CONFIG_FILE), 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ThemeRowConfig) : null;
  } catch {
    return null;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** The row keys of the theme in `themeDir` described by `config`. */
export function themeRowKeys(themeDir: string, slug: string, config: ThemeRowConfig, vocabulary: VocabularyView = bundledVocabularyView): ThemeRowKeys {
  const designs = designsOf(config);
  const index = designIndexEntry(config);
  const exists = (relative: string): boolean => existsSync(join(themeDir, relative));
  const gallery = hasGallery(index);
  const listing = (design: ThemeDesign): ThemeDesignListing => {
    const file = screenshotFile(design.id, exists);
    return {
      id: design.id,
      template: design.template,
      template_label: design.templateLabel,
      design_index: design.designIndex,
      design_label: design.designLabel,
      label: design.label,
      for: design.for,
      description: design.description,
      preview_url: `/${designParam(slug, design.id, index.main, gallery)}`,
      preview_image: exists(file) ? screenshotUrl(slug, readFileSync(join(themeDir, file)), file) : null,
      screenshot_file: file,
    };
  };
  const demos = designs.map(listing);
  const variantImages = variantImagesOf(readJson(demoFilePath(themeDir, PRIMARY_DEMO_ID)));
  return {
    tags: Array.isArray(config.tags) ? config.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    categories: servicesServedBy(designs.flatMap((design) => design.for), vocabulary),
    rank: typeof config.rank === 'number' ? config.rank : 0,
    preview_url: demos[0].preview_url,
    preview_image: demos[0].preview_image,
    ...(variantImages ? { variant_images: variantImages } : {}),
    demos,
  };
}
