import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  UPLOAD_CONFIG_FILE, UPLOAD_FOLDERS, UPLOAD_MAX_FILE_BYTES, UPLOAD_MAX_FILES, UPLOAD_MAX_TOTAL_BYTES, UPLOAD_NAME, UPLOAD_ROOT_FILES,
} from '../liquid/registry.js';
import { at } from '../liquid/source.js';
import type { Finding, Rule, ThemeContext } from '../types.js';

/**
 * What an uploaded theme may hold. The tree is read with `lstat` only, before any rule reads a file. A tree that is
 * unsafe to read (a link, a device or pipe, an unreadable entry, a file or a total past the limits) stops the check
 * after this rule, so no other rule ever opens a file through a link or reads an oversized one.
 */

export interface UploadProblem {
  path: string;
  /** True when reading the tree further would be unsafe: the check stops after this rule. */
  unsafe: boolean;
  found: string;
  fix: string;
}

const MB = 1024 * 1024;
const CODE = /\.(?:[cm]?tsx?|[cm]?jsx?|wasm|node|php|rb|py|sh)$|^package(?:-lock)?\.json$|^node_modules$|^(?:pnpm-lock\.yaml|yarn\.lock)$/i;
const NO_CODE = `An upload is checked and served without running any of its code. Describe the theme in \`${UPLOAD_CONFIG_FILE}\` (the JSON twin of \`theme.config.ts\`), put browser scripts in \`assets/\`, and leave TypeScript, packages and server code out.`;

function names(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** Every problem with the tree of an uploaded theme, in path order. */
export function scanUpload(dir: string): UploadProblem[] {
  const problems: UploadProblem[] = [];
  let files = 0;
  let bytes = 0;
  let stopped = false;
  const add = (path: string, unsafe: boolean, found: string, fix: string): void => {
    problems.push({ path, unsafe, found, fix });
  };

  /** `outside`: inside a folder already reported, so only unsafe entries and the limits are reported below it. */
  const visit = (path: string, depth: number, outside: boolean): void => {
    if (stopped) return;
    const name = path.slice(path.lastIndexOf('/') + 1);
    let stat;
    try {
      stat = lstatSync(join(dir, path));
    } catch {
      add(path, true, 'the entry cannot be read', 'Upload the theme again.');
      return;
    }
    if (stat.isSymbolicLink()) {
      add(path, true, 'the entry is a link', 'Upload the file itself. A link can point outside the theme, so an upload may not hold one.');
      return;
    }
    if (!stat.isFile() && !stat.isDirectory()) {
      add(path, true, 'the entry is not a file or a folder', 'Upload only files and folders.');
      return;
    }
    const top = path.split('/')[0] ?? '';
    const folder = depth === 1 ? UPLOAD_FOLDERS[top] : undefined;
    let reported = outside;
    if (!reported && !UPLOAD_NAME.test(name)) {
      add(path, false, name.startsWith('.') ? 'a hidden entry' : 'the name holds a character an upload may not use', 'Name files and folders with letters, digits, `.`, `_` and `-`, starting with a letter or digit. Hidden files are never checked, so an upload may not hold them.');
      reported = true;
    }

    if (stat.isDirectory()) {
      if (!reported && (depth > 0 || UPLOAD_FOLDERS[name] === undefined)) {
        const code = CODE.test(name);
        add(path, false, code ? 'a folder of code' : depth > 0 ? 'a folder inside a theme folder' : 'a folder a theme does not have', code ? NO_CODE : `Theme folders are flat. Use only ${Object.keys(UPLOAD_FOLDERS).join(', ')}.`);
        reported = true;
      }
      for (const child of names(join(dir, path))) visit(`${path}/${child}`, depth + 1, reported);
      return;
    }

    files += 1;
    bytes += stat.size;
    if (files > UPLOAD_MAX_FILES) {
      add(path, true, `the theme has more than ${UPLOAD_MAX_FILES} files`, 'Remove the files the theme does not use.');
      stopped = true;
      return;
    }
    if (bytes > UPLOAD_MAX_TOTAL_BYTES) {
      add(path, true, `the theme's files add up to more than ${UPLOAD_MAX_TOTAL_BYTES / MB} MB`, 'Remove unused files, and serve large images from the media library instead of the theme.');
      stopped = true;
      return;
    }
    if (stat.size > UPLOAD_MAX_FILE_BYTES) {
      add(path, true, `the file is ${(stat.size / MB).toFixed(1)} MB, over the ${UPLOAD_MAX_FILE_BYTES / MB} MB a theme file may be`, 'Make it smaller, or serve it from the media library instead of the theme.');
      return;
    }
    if (reported) return;
    const allowed = depth === 0 ? UPLOAD_ROOT_FILES.has(name) : folder !== undefined && folder.test(name);
    if (!allowed) {
      const code = CODE.test(name);
      add(path, false, code ? 'a file of code an upload never runs' : 'a file an uploaded theme cannot have here', code ? NO_CODE : depth === 0
        ? `At the top of a theme only ${[...UPLOAD_ROOT_FILES].join(', ')} may sit.`
        : `\`${top}/\` takes only files matching ${String(folder)}.`);
    }
  };

  for (const name of names(dir)) visit(name, 0, false);
  return problems;
}

const scans = new WeakMap<ThemeContext, UploadProblem[]>();

/** The upload problems of the theme a context was loaded from, scanned once per check run. */
export function uploadProblems(context: ThemeContext): UploadProblem[] {
  let problems = scans.get(context);
  if (!problems) {
    problems = scanUpload(context.dir);
    scans.set(context, problems);
  }
  return problems;
}

export const uploadFilesRule: Rule = {
  id: 'upload/files',
  summary: 'An uploaded theme holds only theme files, declares itself in theme.config.json, and stays within the size limits',
  kind: 'static',
  run(context) {
    const findings: Finding[] = uploadProblems(context).map((problem) => at(context, 'upload/files', 'reject', problem.path, null, problem.found, problem.fix));
    if (!context.exists(UPLOAD_CONFIG_FILE)) {
      findings.push(at(context, 'upload/files', 'reject', UPLOAD_CONFIG_FILE, null, `the theme has no \`${UPLOAD_CONFIG_FILE}\``, `Add \`${UPLOAD_CONFIG_FILE}\`: what \`theme.config.ts\` exports, as JSON (\`{ "name": "…", "slug": "…", "version": "1.0.0", … }\`).`));
    } else if (context.themeConfig === null) {
      findings.push(at(context, 'upload/files', 'reject', UPLOAD_CONFIG_FILE, null, 'the file is not a JSON object', 'Write the theme config as one JSON object: `{ "name": "…", "slug": "…", "version": "1.0.0", … }`.'));
    }
    return findings;
  },
};
