import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { EXTENSION_IDS, NATIVE_HOST } from '../../src/chrome.ts';
import { BUNDLED, ROOT } from '../bundled.ts';
import { CHROME_SOCKET_ENV } from './chrome-host.ts';

export const EXTENSION_FILES = ['manifest.json', 'background.js', 'page.js'] as const;

export const ASSET_SUFFIX = '.asset';

export const EXTENSION_FOLDER = 'chrome-extension';

export const HOST_LAUNCHER = 'chrome-host';

export const BUILT_EXTENSION = join(ROOT, 'dist', 'extension');

const SUPPORT = ['Library', 'Application Support'];

export function hostProgram(bundled: boolean = BUNDLED): string[] {
  return bundled ? [process.execPath] : [process.execPath, join(ROOT, 'wrapper', 'bin.ts')];
}

export const BROWSERS: readonly { name: string; dir: readonly string[]; always?: true }[] = [
  { name: 'Google Chrome', dir: ['Google', 'Chrome'], always: true },
  { name: 'Google Chrome Beta', dir: ['Google', 'Chrome Beta'] },
  { name: 'Google Chrome Canary', dir: ['Google', 'Chrome Canary'] },
  { name: 'Chromium', dir: ['Chromium'] },
  { name: 'Brave', dir: ['BraveSoftware', 'Brave-Browser'] },
  { name: 'Microsoft Edge', dir: ['Microsoft Edge'] },
  { name: 'Arc', dir: ['Arc', 'User Data'] },
  { name: 'Vivaldi', dir: ['Vivaldi'] },
];

export function extensionId(publicKey: string): string {
  const hash = createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 32);
  return [...hash].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

export function hostManifest(launcher: string): string {
  const manifest = {
    name: NATIVE_HOST,
    description: 'Jarvis on this Mac',
    path: launcher,
    type: 'stdio',
    allowed_origins: EXTENSION_IDS.map((id) => `chrome-extension://${id}/`),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function registerHost(home: string, launcher: string): string[] {
  const written: string[] = [];
  const body = hostManifest(launcher);
  for (const browser of BROWSERS) {
    const root = join(home, ...SUPPORT, ...browser.dir);
    if (!browser.always && !existsSync(root)) continue;
    const path = join(root, 'NativeMessagingHosts', `${NATIVE_HOST}.json`);
    keep(path, body, 0o644);
    written.push(path);
  }
  return written;
}

export function hostLauncher(program: readonly string[], socketPath: string): string {
  return `#!/bin/sh\n${CHROME_SOCKET_ENV}=${quote(socketPath)} exec ${program.map(quote).join(' ')} "$@"\n`;
}

export function writeLauncher(path: string, program: readonly string[], socketPath: string): void {
  keep(path, hostLauncher(program, socketPath), 0o700);
}

export function installExtension(built: string, folder: string): 'installed' | 'not-built' {
  const files = EXTENSION_FILES.map((name) => [name, join(built, `${name}${ASSET_SUFFIX}`)] as const);
  if (!files.every(([, from]) => existsSync(from))) return 'not-built';
  for (const [name, from] of files) keep(join(folder, name), readFileSync(from, 'utf8'), 0o644);
  return 'installed';
}

function keep(path: string, body: string, mode: number): void {
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path) || readFileSync(path, 'utf8') !== body) writeFileSync(path, body, { mode });
  chmodSync(path, mode);
}

function quote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}
