import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

import type { CliResult } from './cli.ts';

export interface InstalledApp {
  name: string;
  shown?: string;
}

export const SPOTLIGHT_ARGS = ['-attr', 'kMDItemDisplayName', "kMDItemContentType == 'com.apple.application-bundle'"];

const SPOTLIGHT_LINE = /^(\/.*?\.app)(?:\s+kMDItemDisplayName = (.*))?$/;

export function appFolders(home: string = homedir()): string[] {
  return [
    '/Applications',
    '/Applications/Utilities',
    '/System/Applications',
    '/System/Applications/Utilities',
    '/System/Library/CoreServices/Applications',
    join(home, 'Applications'),
  ];
}

const FINDER = '/System/Library/CoreServices/Finder.app';

export function appRoots(home: string = homedir()): string[] {
  return [
    '/Applications',
    '/System/Applications',
    '/System/Library/CoreServices/Applications',
    join(home, 'Applications'),
  ];
}

export async function installedApps(): Promise<CliResult> {
  if (process.platform !== 'darwin') {
    return { ok: false, code: 'PLATFORM_NOT_SUPPORTED', message: 'Installed apps can only be listed on macOS.' };
  }
  const found = appsFromSpotlight(await spotlight(), appRoots());
  return { ok: true, data: found.length > 0 ? found : appsInFolders(appFolders()) };
}

export function appsFromSpotlight(output: string, roots: readonly string[]): InstalledApp[] {
  const isApp = (path: string) => path === FINDER || roots.some((root) => path.startsWith(`${root}/`));
  const apps = output.split('\n').flatMap((line): InstalledApp[] => {
    const match = SPOTLIGHT_LINE.exec(line.trim());
    if (!match) return [];
    const [, path, shown] = match as unknown as [string, string, string | undefined];
    if (!isApp(path) || path.slice(0, -'.app'.length).includes('.app/') || path.includes('/.')) return [];
    return [app(path, shown)];
  });
  return sorted(apps);
}

export function appsInFolders(
  folders: readonly string[],
  list: (folder: string) => string[] = (folder) => readdirSync(folder),
): InstalledApp[] {
  const apps = folders.flatMap((folder) => {
    try {
      return list(folder)
        .filter((entry) => entry.endsWith('.app') && !entry.startsWith('.'))
        .map((entry) => app(join(folder, entry)));
    } catch {
      return [];
    }
  });
  return sorted(apps);
}

function app(path: string, shown?: string): InstalledApp {
  const name = basename(path, '.app');
  const display = shown?.trim().replace(/\.app$/, '');
  return display && display !== '(null)' && display !== name ? { name, shown: display } : { name };
}

function sorted(apps: InstalledApp[]): InstalledApp[] {
  const byName = new Map<string, InstalledApp>();
  for (const each of apps) if (!byName.has(each.name)) byName.set(each.name, each);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function spotlight(): Promise<string> {
  return new Promise((resolve) => {
    execFile('/usr/bin/mdfind', SPOTLIGHT_ARGS, { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (error, out) =>
      resolve(error ? '' : String(out)),
    );
  });
}
