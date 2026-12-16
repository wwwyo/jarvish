import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PLACEHOLDER } from '@meow/shared/header-value.ts';
import { z } from 'zod';

import {
  type Change,
  type ExtensionsStore,
  type McpServerEntry,
  passesToServer,
  placeholdersOf,
} from './extensions.ts';
import { type ReadSecurity, readSecurity, type RunSecurity, runSecurity, SECURITY } from './keychain.ts';
import type { LegacyHeaderSecrets } from './legacy-header-secrets.ts';
import type { Words } from './words/index.ts';

export const SECRETS_SERVICE = 'jarvish.env';
const NOT_FOUND = 44;
export const MAX_SECRETS = 50;
const MAX_VALUE = 4000;

const SHELL_NAMES = new Set([
  'CDPATH',
  'ENV',
  'HOME',
  'IFS',
  'LANG',
  'LOGNAME',
  'OLDPWD',
  'OPTARG',
  'OPTIND',
  'PATH',
  'PPID',
  'PS1',
  'PS2',
  'PS4',
  'PWD',
  'SHELL',
  'TERM',
  'TMPDIR',
  'USER',
]);

export const SECRET_NAME = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
  .refine((name) => passesToServer(name) && !SHELL_NAMES.has(name) && !name.startsWith('LC_'));

export interface KeptSecret {
  name: string;
  setAt: number;
}

export function isSecretValue(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_VALUE) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export interface SecretsKeychainOptions {
  available?: boolean;
  run?: RunSecurity;
  read?: ReadSecurity;
}

export class SecretsKeychain {
  readonly available: boolean;
  readonly #run: RunSecurity;
  readonly #read: ReadSecurity;

  constructor(options: SecretsKeychainOptions = {}) {
    this.available = options.available ?? process.platform === 'darwin';
    this.#run = options.run ?? runSecurity;
    this.#read = options.read ?? readSecurity;
  }

  async save(name: string, value: string): Promise<boolean> {
    if (!this.available || !SECRET_NAME.safeParse(name).success || !isSecretValue(value)) return false;
    const hex = Buffer.from(value, 'utf8').toString('hex');
    const command = `add-generic-password -U -s ${SECRETS_SERVICE} -a ${name} -X ${hex}\n`;
    if ((await this.#run(['-i'], command)) !== 0) return false;
    // oxlint-disable-next-line jarvish/no-comments
    // `security -i` ends well even when a command inside failed, so look for the item.
    return (await this.#run(['find-generic-password', '-s', SECRETS_SERVICE, '-a', name])) === 0;
  }

  async read(name: string): Promise<string | null> {
    if (!this.available || !SECRET_NAME.safeParse(name).success) return null;
    return this.#read(['find-generic-password', '-s', SECRETS_SERVICE, '-a', name, '-w']);
  }

  async remove(name: string): Promise<boolean> {
    if (!this.available || !SECRET_NAME.safeParse(name).success) return true;
    await this.#run(['delete-generic-password', '-s', SECRETS_SERVICE, '-a', name]);
    return (await this.#run(['find-generic-password', '-s', SECRETS_SERVICE, '-a', name])) === NOT_FOUND;
  }
}

export const secretsKeychain = new SecretsKeychain();

export async function keepSecret(
  store: ExtensionsStore,
  secrets: SecretsKeychain,
  name: string,
  value: string,
  w: Words,
): Promise<Change> {
  const say = w.extensions;
  if (!SECRET_NAME.safeParse(name).success) return { ok: false, message: say.badSecretName };
  if (!isSecretValue(value)) return { ok: false, message: say.badSecretValue };
  const kept = store.extensions().secrets ?? [];
  if (!kept.some((each) => each.name === name) && kept.length >= MAX_SECRETS) {
    return { ok: false, message: say.secretsMax(MAX_SECRETS) };
  }
  if (!secrets.available) return { ok: false, message: say.noKeychain };
  if (!(await secrets.save(name, value))) return { ok: false, message: say.secretNotKept };
  store.setSecret({ name, setAt: Date.now() });
  return { ok: true, message: say.secretSaved(name) };
}

export async function dropSecret(
  store: ExtensionsStore,
  secrets: SecretsKeychain,
  name: string,
  w: Words,
): Promise<Change & { missing?: true }> {
  const say = w.extensions;
  const { mcpServers, secrets: kept = [] } = store.extensions();
  if (!kept.some((each) => each.name === name)) return { ok: false, message: say.noSecret(name), missing: true };
  const users = mcpServers.filter((entry) => placeholdersOf(entry).includes(name)).map((entry) => entry.name);
  if (users.length > 0) return { ok: false, message: say.secretInUse(name, users) };
  if (!(await secrets.remove(name))) return { ok: false, message: say.secretNotLetGo };
  store.removeSecret(name);
  return { ok: true, message: say.secretRemoved(name) };
}

function named(text: string, kept: ReadonlySet<string>): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '').filter((name) => kept.has(name));
}

export function keptSecretsOf(entry: McpServerEntry, kept: ReadonlySet<string>): string[] {
  const texts =
    entry.type === 'stdio'
      ? [entry.command ?? '', ...(entry.args ?? []), ...(entry.env ?? []).map((name) => `\${${name}}`)]
      : Object.values(entry.headers ?? {});
  return [...new Set(texts.flatMap((text) => named(text, kept)))];
}

export function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function shellText(text: string): string {
  const parts: string[] = [];
  let at = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    if (match.index > at) parts.push(shellWord(text.slice(at, match.index)));
    parts.push(`"\${${match[1]}}"`);
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push(shellWord(text.slice(at)));
  return parts.length > 0 ? parts.join('') : "''";
}

function readLines(names: readonly string[]): string[] {
  return names.flatMap((name) => [
    `${name}="$(${SECURITY} find-generic-password -s ${SECRETS_SERVICE} -a ${name} -w)" || exit 1`,
    `export ${name}`,
  ]);
}

export function headersScript(headers: Record<string, string>, kept: ReadonlySet<string>): string | null {
  const filled = Object.entries(headers).filter(([, value]) => named(value, kept).length > 0);
  if (filled.length === 0) return null;
  const names = [...new Set(filled.flatMap(([, value]) => named(value, kept)))];
  const format = `{${filled.map(([header]) => `"${header}":"%s"`).join(',')}}\\n`;
  return [
    '#!/bin/sh',
    '# Written by Jarvis: prints the headers that name a secret kept in the Keychain. No value is in this file.',
    ...readLines(names),
    `json() { printf '%s' "$1" | /usr/bin/sed 's/[\\\\"]/\\\\&/g'; }`,
    `printf '${format}' ${filled.map(([, value]) => `"$(json ${shellText(value)})"`).join(' ')}`,
    '',
  ].join('\n');
}

export function runScript(entry: McpServerEntry, kept: ReadonlySet<string>): string | null {
  const names = keptSecretsOf(entry, kept);
  if (names.length === 0) return null;
  const words = [entry.command ?? '', ...(entry.args ?? [])].map(shellText);
  return [
    '#!/bin/sh',
    '# Written by Jarvis: starts the server with the secrets kept in the Keychain. No value is in this file.',
    ...readLines(names),
    `exec ${words.join(' ')}`,
    '',
  ].join('\n');
}

export function writeLaunchers(folder: string, scripts: Record<string, string>): Record<string, string> {
  rmSync(folder, { recursive: true, force: true });
  const paths: Record<string, string> = {};
  if (Object.keys(scripts).length === 0) return paths;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const [file, script] of Object.entries(scripts)) {
    const path = join(folder, file);
    writeFileSync(path, script, { mode: 0o700 });
    paths[file] = path;
  }
  return paths;
}

export function launcherScripts(
  added: readonly McpServerEntry[],
  kept: ReadonlySet<string>,
): Record<string, { server: string; script: string }> {
  const scripts: Record<string, { server: string; script: string }> = {};
  for (const entry of added) {
    const script = entry.type === 'stdio' ? runScript(entry, kept) : headersScript(entry.headers ?? {}, kept);
    if (script) scripts[`${entry.name}.sh`] = { server: entry.name, script };
  }
  return scripts;
}

export function movedName(server: string, header: string, taken: ReadonlySet<string>): string {
  let base = `${server}_${header}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (!SECRET_NAME.safeParse(base).success) base = `MCP_${base}`;
  base = base.slice(0, 60);
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
  return name;
}

export async function moveKeptHeaders(
  store: Pick<ExtensionsStore, 'extensions' | 'setMcpServer' | 'setSecret'>,
  legacy: Pick<LegacyHeaderSecrets, 'available' | 'read' | 'remove'>,
  keychain: Pick<SecretsKeychain, 'available' | 'save' | 'remove'>,
): Promise<string[]> {
  if (!legacy.available || !keychain.available) return [];
  const moved: string[] = [];
  for (const entry of store.extensions().mcpServers) {
    const headers = entry.secretHeaders ?? [];
    if (headers.length === 0) continue;
    const values = await legacy.read(entry.name);
    if (!values) continue;
    const kept = store.extensions().secrets ?? [];
    if (kept.length + headers.length > MAX_SECRETS) continue;
    const taken = new Set(kept.map((secret) => secret.name));
    const saved: Record<string, string> = {};
    for (const header of headers) {
      const value = values[header];
      if (value === undefined) break;
      const name = movedName(entry.name, header, taken);
      if (!(await keychain.save(name, value))) break;
      taken.add(name);
      saved[header] = name;
    }
    if (Object.keys(saved).length !== headers.length) {
      for (const name of Object.values(saved)) await keychain.remove(name);
      continue;
    }
    const setAt = Date.now();
    for (const name of Object.values(saved)) store.setSecret({ name, setAt });
    const { secretHeaders: _headers, secretsAt: _at, ...rest } = entry;
    const named = Object.fromEntries(Object.entries(saved).map(([header, name]) => [header, `\${${name}}`]));
    store.setMcpServer({ ...rest, headers: { ...entry.headers, ...named } });
    await legacy.remove(entry.name);
    moved.push(entry.name);
  }
  return moved;
}
