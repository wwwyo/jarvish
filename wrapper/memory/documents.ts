import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import { MemoryError } from './memory.ts';

export interface ImportSource {
  origin: string;
  from: string;
}

export interface SourceDocument {
  name: string;
  path: string;
  text: string;
  hash: string;
}

const DOCUMENT = /\.(md|markdown|txt)$/i;
export const MAX_DOCUMENTS = 1_000;
export const DOCUMENT_NAME = /^[^\s,[\]\p{Cc}](?:[^,[\]\p{Cc}]*[^\s,[\]\p{Cc}])?$/u;

export function originOf(from: string): string {
  const path = resolve(from);
  let isFolder = false;
  try {
    isFolder = statSync(path).isDirectory();
  } catch {}
  return basename(isFolder ? path : dirname(path));
}

export class NoSuchSource extends MemoryError {}
export class TooManyDocuments extends MemoryError {}

export function sourceDocuments({ origin, from }: ImportSource): SourceDocument[] {
  const root = resolve(from);
  let isFolder: boolean;
  try {
    isFolder = statSync(root).isDirectory();
  } catch {
    throw new NoSuchSource(`no such file or folder: ${from}`);
  }
  const paths = isFolder ? documentsIn(root) : [root];
  if (paths.length > MAX_DOCUMENTS)
    throw new TooManyDocuments(`${from} holds ${paths.length} documents; bring in at most ${MAX_DOCUMENTS} at a time`);
  const base = isFolder ? root : dirname(root);
  return paths
    .map((path) => ({ name: `${origin}/${relative(base, path).split(sep).join('/')}`, path }))
    .filter(({ name }) => DOCUMENT_NAME.test(name))
    .flatMap(({ name, path }) => {
      try {
        const text = readFileSync(path, 'utf8');
        return text.trim() === '' ? [] : [{ name, path, text, hash: hashOf(text) }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function documentsIn(folder: string): string[] {
  const tracked = gitFiles(folder);
  const paths = tracked === undefined ? walk(folder) : tracked.map((path) => join(folder, path));
  return paths.filter((path) => {
    if (
      relative(folder, path)
        .split(sep)
        .some((part) => part.startsWith('.'))
    )
      return false;
    if (!DOCUMENT.test(path)) return false;
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

function gitFiles(folder: string): string[] | undefined {
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: folder, encoding: 'utf8' });
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') return undefined;
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'], {
    cwd: folder,
    encoding: 'utf8',
    maxBuffer: 256 << 20,
  });
  if (listed.status !== 0) throw new MemoryError(`could not list the files in ${folder} with git`);
  return [...new Set(listed.stdout.split('\0').filter(Boolean))];
}

function walk(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.isFile() ? [path] : [];
  });
}
