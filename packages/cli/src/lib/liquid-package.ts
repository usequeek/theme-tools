/**
 * The ONE packager of a Liquid theme: the source tree becomes the tree an upload holds (what Queek's check service
 * unpacks, checks and stores by sha256). `queek theme package`, `queek theme check` and Queek's own storefront script
 * (`storefront:publish-theme` packages the nine stored themes through it) all call this, so a developer's package and
 * Queek's own can never differ.
 *
 * The tree (flat contract folders, plain names, no code but browser scripts in `assets/`):
 *   theme.config.json        the source twin without `build`, `slug` and `version` (`theme_info.theme_version`) set
 *   layout/ templates/ sections/ snippets/   the .liquid files
 *   config/settings_schema.json, locales/*.json, demos/*.{json,jpg}, demo.json, theme.jpg, screenshots.json
 *   fonts/*.woff2
 *   assets/theme.css         the `build.styles` files, in order, one after the other, each relative `url()` rewritten to
 *                            the shipped file's `<sha256><ext>` (a stored version is served by sha256 from one folder),
 *                            then minified by esbuild (the sheet blocks rendering: its size is every visitor's first paint)
 *   assets/theme.js          the theme's browser module bundled to ONE ES module (its `assets/js/*` imports inlined)
 *   assets/<other>           any other asset file
 *
 * The result carries the `path → sha256` map of the tree. Given the previous result it rebuilds only the bundle whose
 * inputs changed (the stylesheet, the script) and rewrites only the files whose sha changed, so a save costs what it changed.
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { build, transform } from 'esbuild';
import yazl from 'yazl';

const LIQUID_DIRS = ['layout', 'templates', 'sections', 'snippets'];
const URL_REF = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/g;
const EXTERNAL = /^(?:data:|https?:|\/\/|#)/i;
const TWIN_FILE = 'theme.config.json';
/** The CSS order when `build.styles` is absent: the theme's fonts, then its sheet. */
export const DEFAULT_STYLES: readonly string[] = ['fonts/fonts.css', 'assets/theme.css'];

export interface LiquidPackageState {
  /** `path → sha256` of the tree this state packaged. */
  map: Record<string, string>;
  /** The sheet and the fingerprint of what it was built from (its sources' bytes and the shipped files it names). */
  css: { key: string; bytes: Buffer };
  /**
   * The script, the sha256 of the bytes esbuild read for each file it bundled, and the sha256 of the list of every file
   * under `assets/` (a new file can change what an import resolves to); null when the theme has no `assets/theme.js`.
   */
  js: { inputs: Record<string, string>; tree: string; bytes: Buffer } | null;
}

export interface LiquidPackageOptions {
  /** The theme project: the folder holding `layout/theme.liquid`, `config/` and `theme.config.json`. */
  themeDir: string;
  /** Where the tree is written. A first run empties it; a run with `previous` changes only what differs. */
  outDir: string;
  /** The twin's source. Default: `<themeDir>/theme.config.json`. */
  config?: Record<string, unknown>;
  /** The theme's slug. Default: the twin's. */
  slug?: string;
  /** CSS files in order, relative to `themeDir` with `/`. Default: the twin's `build.styles`, else {@link DEFAULT_STYLES} (the ones that exist). */
  styles?: readonly string[];
  /** The last run's `state`: the unchanged bundle is reused, the unchanged files are left on disk. */
  previous?: LiquidPackageState;
}

export interface LiquidPackage {
  slug: string;
  version: string;
  dir: string;
  files: number;
  bytes: number;
  /** `path → sha256` of every file, paths with `/`, sorted. */
  map: Record<string, string>;
  /** Which bundles were built on this run (false = reused from `previous`). */
  rebuilt: { css: boolean; js: boolean };
  /** Every file's bytes, for the zip. */
  contents: ReadonlyMap<string, Buffer>;
  state: LiquidPackageState;
}

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const nativePath = (root: string, path: string): string => join(root, ...path.split('/'));

/**
 * A link is refused, not followed: the service refuses a link in a zip, and the package must hold the file's own bytes.
 * Every part of the path below the theme folder is looked at, so a linked folder (`assets/js` pointing elsewhere) is caught
 * as well as a linked file; the resolved path must then still be inside the theme folder.
 */
function refuseLink(themeDir: string, path: string): void {
  const parts = relative(resolve(themeDir), resolve(path)).split(/[\\/]/);
  let at = resolve(themeDir);
  for (const part of parts) {
    at = join(at, part);
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${relative(themeDir, at).split('\\').join('/')} is a symbolic link; put the file or folder itself there`);
  }
  const inside = existsSync(path) ? relative(realpathSync(themeDir), realpathSync(path)) : '';
  if (isAbsolute(inside) || inside.split(/[\\/]/)[0] === '..') throw new Error(`${relative(themeDir, path).split('\\').join('/')} resolves outside the theme folder`);
}

function filesIn(themeDir: string, dir: string, match: RegExp): string[] {
  if (!existsSync(dir)) return [];
  refuseLink(themeDir, dir);
  return readdirSync(dir).filter((name) => match.test(name)).sort();
}

/** Every file path under `dir`, relative with `/`, sorted. */
function treeOf(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).map((path) => path.split('\\').join('/')).sort();
}

/** Whether `dir` is a Liquid theme project (`sections/` and `layout/theme.liquid`). */
export function isLiquidProject(dir: string): boolean {
  return existsSync(join(dir, 'sections')) && existsSync(join(dir, 'layout', 'theme.liquid'));
}

/** The theme's `theme_info.theme_version`: the version the upload is published as. */
export function themeInfoVersion(themeDir: string): string {
  const path = join(themeDir, 'config', 'settings_schema.json');
  if (!existsSync(path)) throw new Error(`${basename(themeDir)}: there is no config/settings_schema.json`);
  refuseLink(themeDir, path);
  const schema = JSON.parse(readFileSync(path, 'utf8')) as Array<Record<string, unknown>>;
  const version = schema.find((entry) => entry.name === 'theme_info')?.theme_version;
  if (typeof version !== 'string') throw new Error(`${basename(themeDir)}: settings_schema.json has no theme_info.theme_version`);
  return version;
}

function readTwin(themeDir: string): Record<string, unknown> {
  const path = join(themeDir, TWIN_FILE);
  if (!existsSync(path)) throw new Error(`${basename(themeDir)}: there is no ${TWIN_FILE} (name, slug, version, ...)`);
  refuseLink(themeDir, path);
  let twin: unknown;
  try {
    twin = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${TWIN_FILE} is not JSON: ${(error as Error).message}`);
  }
  if (twin === null || typeof twin !== 'object' || Array.isArray(twin)) throw new Error(`${TWIN_FILE} is not a JSON object`);
  return twin as Record<string, unknown>;
}

/** `build.styles` as declared (every file must exist), or the default list narrowed to the files the theme has. */
function stylesOf(themeDir: string, declared: unknown): readonly string[] {
  if (declared === undefined) {
    const present = DEFAULT_STYLES.filter((style) => existsSync(nativePath(themeDir, style)));
    if (present.length === 0) throw new Error(`${basename(themeDir)}: no stylesheet. Add assets/theme.css, or list your CSS files in ${TWIN_FILE} build.styles`);
    return present;
  }
  if (!Array.isArray(declared) || declared.some((file) => typeof file !== 'string')) throw new Error(`${TWIN_FILE}: build.styles must be a list of CSS file paths`);
  return declared as string[];
}

/** A `/*! hardcoded-colour: intentional - … *\/` marker, the whole comment. */
const COLOUR_MARKER = /\/\*!\s*hardcoded-colour\s*:\s*intentional\b([\s\S]*?)\*\//gi;

/**
 * Every colour marker made distinct before minifying: esbuild keeps ONE copy of identical legal comments (the last), so a
 * reason written twice would leave the earlier rule unmarked. A repeat gains ` (2)`, ` (3)`… at the end of its reason.
 */
export function distinctMarkers(css: string): string {
  const seen = new Map<string, number>();
  return css.replace(COLOUR_MARKER, (whole, rest: string) => {
    const key = rest.trim();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? whole : `/*! hardcoded-colour: intentional${rest.trimEnd()} (${count}) */`;
  });
}

/**
 * The sheet: the style files' bytes one after the other, in order, a newline added to a file that lacks one so a rule
 * never runs into the next file's first line. Every relative `url()` naming a file of the package becomes that file's
 * sha256 name; one that leaves the theme or names a file the package does not ship is an error (it would 404 when served).
 * The result is minified the way the storefront's image build minified a built-in theme's sheet (esbuild `transform`, CSS
 * loader, `minify`, legal comments kept inline), after the `url()`s are rewritten, so the minifier sees the final names.
 */
async function sheetOf(themeDir: string, slug: string, styles: readonly string[], shipped: ReadonlyMap<string, string>, previous: LiquidPackageState['css'] | undefined): Promise<{ bytes: Buffer; key: string; rebuilt: boolean }> {
  const sources: Array<{ file: string; text: string }> = [];
  const seen = new Set<string>();
  for (const style of styles) {
    const path = posix.normalize(style.split('\\').join('/'));
    if (path.startsWith('..') || posix.isAbsolute(path)) throw new Error(`${slug}: style ${style} leaves the theme`);
    if (seen.has(path)) continue;
    seen.add(path);
    if (!existsSync(nativePath(themeDir, path))) throw new Error(`${slug}: style ${style} does not exist`);
    refuseLink(themeDir, nativePath(themeDir, path));
    const text = readFileSync(nativePath(themeDir, path), 'utf8');
    if (/^\s*@import\b/m.test(text)) throw new Error(`${slug}/${path}: @import cannot be concatenated (it must lead its file); inline it in the source`);
    sources.push({ file: path, text });
  }
  const key = sha256(JSON.stringify([sources.map((source) => [source.file, sha256(source.text)]), [...shipped]]));
  if (previous?.key === key) return { bytes: previous.bytes, key, rebuilt: false };

  let css = '';
  for (const source of sources) {
    let text = source.text.replace(URL_REF, (whole, quote: string, target: string) => {
      const url = target.trim();
      if (EXTERNAL.test(url)) return whole;
      const path = posix.normalize(posix.join(posix.dirname(source.file), url.split(/[?#]/)[0]));
      const sha = shipped.get(path);
      if (!sha) throw new Error(`${slug}/${source.file}: url(${url}) names ${path}, which the package does not ship`);
      return `url(${quote}${sha}${extname(path).toLowerCase()}${quote})`;
    });
    if (!text.endsWith('\n')) text += '\n';
    css += text;
  }
  try {
    // Legal comments (`/*! … */`) stay inline, before the rule that follows them: a `/*! hardcoded-colour: intentional - … */`
    // marker must reach the check that reads this sheet (esbuild drops every other comment, and any comment inside a rule).
    css = (await transform(distinctMarkers(css), { loader: 'css', minify: true, legalComments: 'inline', logLevel: 'silent' })).code;
  } catch (error) {
    const messages = (error as { errors?: Array<{ text: string }> }).errors?.map((problem) => problem.text);
    throw new Error(`${slug}: the stylesheet does not parse: ${messages?.length ? messages.join('; ') : (error as Error).message}`);
  }
  return { bytes: Buffer.from(css), key, rebuilt: true };
}

/** The browser module as ONE ES module, its imports inlined; nothing outside `assets/` may be imported. Null when there is none. */
async function scriptOf(themeDir: string, slug: string, previous: LiquidPackageState['js'] | undefined): Promise<{ js: NonNullable<LiquidPackageState['js']>; rebuilt: boolean } | null> {
  const entry = join(themeDir, 'assets', 'theme.js');
  if (!existsSync(entry)) return null;
  const assets = join(themeDir, 'assets');
  const tree = sha256(treeOf(assets).join('\n'));
  const unchanged = previous !== undefined && previous !== null && previous.tree === tree
    && Object.entries(previous.inputs).every(([path, sha]) => existsSync(path) && sha256(readFileSync(path)) === sha);
  if (unchanged) return { js: previous, rebuilt: false };

  // The bytes esbuild bundles are the bytes recorded: each file is read once, in `onLoad`, hashed there and handed over as
  // its contents, so a save while the build runs can never leave a state that matches a different file than the bundle.
  const inputs: Record<string, string> = {};
  let built;
  try {
    built = await build({
      absWorkingDir: themeDir,
      entryPoints: [entry],
      outdir: join(themeDir, '.queek-bundle'),
      write: false,
      bundle: true,
      preserveSymlinks: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2020',
      minify: true,
      legalComments: 'none',
      logLevel: 'silent',
      plugins: [{
        name: 'theme-only',
        setup(context) {
          context.onLoad({ filter: /.*/ }, (args) => {
            try {
              refuseLink(themeDir, args.path);
            } catch (error) {
              return { errors: [{ text: `${slug}: ${(error as Error).message}` }] };
            }
            const bytes = readFileSync(args.path);
            inputs[args.path] = sha256(bytes);
            return { contents: bytes, loader: 'default', resolveDir: dirname(args.path) };
          });
          context.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === 'entry-point') return undefined;
            if (!args.path.startsWith('.')) return { errors: [{ text: `${slug}: theme.js imports "${args.path}", which is not a file of the theme` }] };
            const target = resolve(args.resolveDir, args.path);
            return relative(assets, target).startsWith('..') ? { errors: [{ text: `${slug}: ${args.path} leaves assets/` }] } : undefined;
          });
        },
      }],
    });
  } catch (error) {
    const messages = (error as { errors?: Array<{ text: string }> }).errors?.map((problem) => problem.text);
    throw new Error(messages?.length ? messages.join('\n') : (error as Error).message);
  }
  const output = built.outputFiles.find((file) => file.path.endsWith('.js'));
  if (!output) throw new Error(`${slug}: the bundle of assets/theme.js produced no script`);
  return { js: { inputs, tree, bytes: Buffer.from(output.contents) }, rebuilt: true };
}

/** Writes the tree. A first run empties the folder; with the previous map only the changed files are written and the gone ones removed. */
function writeTree(outDir: string, contents: ReadonlyMap<string, Buffer>, map: Record<string, string>, previous: Record<string, string> | undefined): void {
  if (previous === undefined) {
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
  } else {
    for (const path of Object.keys(previous)) {
      if (path in map) continue;
      rmSync(nativePath(outDir, path), { force: true });
      const folder = dirname(nativePath(outDir, path));
      if (folder !== outDir && existsSync(folder) && readdirSync(folder).length === 0) rmSync(folder, { recursive: true });
    }
  }
  for (const [path, bytes] of contents) {
    const target = nativePath(outDir, path);
    // Skipped only when the file on disk really is these bytes (an earlier run may have died half way, or someone edited it).
    if (previous !== undefined && previous[path] === map[path] && existsSync(target) && sha256(readFileSync(target)) === map[path]) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

export async function packageLiquidTheme(options: LiquidPackageOptions): Promise<LiquidPackage> {
  const themeDir = resolve(options.themeDir);
  const outDir = resolve(options.outDir);
  const twinSource = options.config ?? readTwin(themeDir);
  const { build: buildConfig, ...twin } = twinSource as { build?: { styles?: unknown } } & Record<string, unknown>;
  const slug = options.slug ?? twin.slug;
  if (typeof slug !== 'string' || slug === '') throw new Error(`${TWIN_FILE} has no slug`);
  const version = themeInfoVersion(themeDir);
  if (twin.version !== undefined && twin.version !== version) {
    throw new Error(`${TWIN_FILE} version "${String(twin.version)}" is not theme_info.theme_version "${version}"; make them the same`);
  }

  const contents = new Map<string, Buffer>();
  const take = (path: string): void => {
    refuseLink(themeDir, nativePath(themeDir, path));
    contents.set(path, readFileSync(nativePath(themeDir, path)));
  };
  for (const dir of LIQUID_DIRS) for (const file of filesIn(themeDir, join(themeDir, dir), /\.liquid$/)) take(`${dir}/${file}`);
  take('config/settings_schema.json');
  for (const file of filesIn(themeDir, join(themeDir, 'locales'), /\.json$/)) take(`locales/${file}`);
  for (const file of filesIn(themeDir, join(themeDir, 'demos'), /\.(?:json|jpg)$/)) take(`demos/${file}`);
  for (const file of ['demo.json', 'theme.jpg', 'screenshots.json']) if (existsSync(join(themeDir, file))) take(file);

  // Fonts and assets first: the sheet names them by sha256.
  const shipped = new Map<string, string>();
  for (const file of filesIn(themeDir, join(themeDir, 'fonts'), /\.woff2$/)) {
    take(`fonts/${file}`);
    shipped.set(`fonts/${file}`, sha256(contents.get(`fonts/${file}`)!));
  }
  const styles = options.styles ?? stylesOf(themeDir, buildConfig?.styles);
  const styleFiles = new Set(styles.map((style) => posix.normalize(style.split('\\').join('/'))));
  for (const file of filesIn(themeDir, join(themeDir, 'assets'), /\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|css)$/)) {
    // A stylesheet the theme lists in `build.styles` is already inside theme.css.
    if (file === 'theme.css' || styleFiles.has(`assets/${file}`)) continue;
    take(`assets/${file}`);
    shipped.set(`assets/${file}`, sha256(contents.get(`assets/${file}`)!));
  }

  const sheet = await sheetOf(themeDir, slug, styles, shipped, options.previous?.css);
  contents.set('assets/theme.css', sheet.bytes);
  const script = await scriptOf(themeDir, slug, options.previous?.js);
  if (script) contents.set('assets/theme.js', script.js.bytes);
  contents.set(TWIN_FILE, Buffer.from(`${JSON.stringify({ ...twin, slug, version }, null, 2)}\n`));

  const map: Record<string, string> = {};
  let bytes = 0;
  for (const path of [...contents.keys()].sort()) {
    map[path] = sha256(contents.get(path)!);
    bytes += contents.get(path)!.length;
  }
  writeTree(outDir, contents, map, options.previous?.map);

  return {
    slug,
    version,
    dir: outDir,
    files: contents.size,
    bytes,
    map,
    rebuilt: { css: sheet.rebuilt, js: script?.rebuilt ?? false },
    contents,
    state: { map, css: { key: sheet.key, bytes: sheet.bytes }, js: script?.js ?? null },
  };
}

/**
 * The upload zip: every file of the package at the zip's root, no directory entries, sorted, with one fixed timestamp so
 * the same tree is the same zip.
 */
export async function writeLiquidZip(contents: ReadonlyMap<string, Buffer>, file: string): Promise<void> {
  const zip = new yazl.ZipFile();
  for (const path of [...contents.keys()].sort()) zip.addBuffer(contents.get(path)!, path, { mtime: new Date(2000, 0, 1), mode: 0o100644 });
  zip.end();
  mkdirSync(dirname(file), { recursive: true });
  await new Promise<void>((done, fail) => {
    zip.outputStream.pipe(createWriteStream(file)).on('close', done).on('error', fail);
  });
}
