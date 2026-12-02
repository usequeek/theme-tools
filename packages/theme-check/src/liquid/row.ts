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
import { designIndexEntry, designParam, designsOf, hasGallery, type ThemeDesignsConfig } from '../utils/theme-designs.js';
import { screenshotFile, screenshotUrl } from '../utils/theme-templates.js';
import { UPLOAD_CONFIG_FILE } from './registry.js';

/** What of the theme config the row reads: the designs, and the two listing keys. */
export interface ThemeRowConfig extends ThemeDesignsConfig {
  tags?: unknown;
  rank?: unknown;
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
  const file = screenshotFile(PRIMARY_DEMO_ID, (relative) => existsSync(join(themeDir, relative)));
  const variantImages = variantImagesOf(readJson(demoFilePath(themeDir, PRIMARY_DEMO_ID)));
  return {
    tags: Array.isArray(config.tags) ? config.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    categories: servicesServedBy(designs.flatMap((design) => design.for), vocabulary),
    rank: typeof config.rank === 'number' ? config.rank : 0,
    preview_url: `/${designParam(slug, PRIMARY_DEMO_ID, index.main, hasGallery(index))}`,
    preview_image: existsSync(join(themeDir, file)) ? screenshotUrl(slug, readFileSync(join(themeDir, file)), file) : null,
    ...(variantImages ? { variant_images: variantImages } : {}),
  };
}
