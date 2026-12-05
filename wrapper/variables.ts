// The variables the owner keeps in Jarvis for the MCP servers they add: a key or a token, set once under a name in the
// settings window (the MCP tab, or right from a server's form) and written into a server as ${NAME}, in a header's
// value or a stdio server's arguments and environment. A header's value can be written as it is (a team's id, a
// version); what must stay secret goes in a variable. A variable's value is kept only in the macOS Keychain on the
// owner's Mac (one item a variable, service `jarvish.env`, its account the variable's name), never in the wrapper's
// files, its settings, its logs, Claude Code's MCP config, Claude Code's environment or anything the model reads; the
// settings keep the name and when the value was set. The wrapper reads a value only for its own connection to a
// server (mcp-client.ts), in memory. Claude Code gets it through a small script beside its MCP config that holds only
// names (launchers below): a server's `headersHelper`, which prints the headers that name a variable, or the command
// that starts a stdio server, which hands the values to that server alone. A ${NAME} that no variable here holds is
// filled from the environment, as before.
import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { VARIABLE } from '../src/header-value.ts';
import { type Change, type ExtensionsStore, type McpServerEntry, passesToServer, variablesOf } from './extensions.ts';
import { type RunSecurity, runSecurity, SECURITY } from './keychain.ts';
import type { McpSecrets } from './mcp-secrets.ts';
import type { Words } from './words/index.ts';

/** Where the values are kept in the login keychain: one item a variable, its account the variable's name. */
export const VARIABLES_SERVICE = 'jarvish.env';
/** `security`'s exit code when the item is not there (errSecItemNotFound). */
const NOT_FOUND = 44;
export const MAX_VARIABLES = 50;
/** The longest value a variable holds. */
const MAX_VALUE = 4000;

/** Names the shell or the launcher scripts already use, which a variable kept in Jarvis would break. */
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

/** A variable's name, as a shell and Claude Code's ${NAME} take it. */
export const VARIABLE_NAME = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
  .refine((name) => passesToServer(name) && !SHELL_NAMES.has(name) && !name.startsWith('LC_'));

/** A variable kept: its name, and when its value was last set (so a new value starts the servers again). */
export interface KeptVariable {
  name: string;
  setAt: number;
}

/** Whether this is a value a variable can hold: one line, no control characters, as a header or an environment takes it. */
export function isVariableValue(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_VALUE) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Reads an item's secret: what `security -w` prints, or null when it is not there or could not be read. */
export type ReadSecurity = (args: readonly string[]) => Promise<string | null>;

export interface VariableSecretsOptions {
  /** False off macOS, where there is no Keychain. */
  available?: boolean;
  run?: RunSecurity;
  read?: ReadSecurity;
}

/** The variables' values in the Keychain. */
export class VariableSecrets {
  readonly available: boolean;
  readonly #run: RunSecurity;
  readonly #read: ReadSecurity;

  constructor(options: VariableSecretsOptions = {}) {
    this.available = options.available ?? process.platform === 'darwin';
    this.#run = options.run ?? runSecurity;
    this.#read = options.read ?? readSecurity;
  }

  /**
   * Keeps a variable's value, replacing the one kept before. It goes to `security -i` on its standard input, as
   * hexadecimal (`-X`), so it is never on a command line and no space or quote in it is read as a word of its own.
   */
  async save(name: string, value: string): Promise<boolean> {
    if (!this.available || !VARIABLE_NAME.safeParse(name).success || !isVariableValue(value)) return false;
    const hex = Buffer.from(value, 'utf8').toString('hex');
    const command = `add-generic-password -U -s ${VARIABLES_SERVICE} -a ${name} -X ${hex}\n`;
    if ((await this.#run(['-i'], command)) !== 0) return false;
    // `security -i` ends well even when a command inside failed, so look for the item.
    return (await this.#run(['find-generic-password', '-s', VARIABLES_SERVICE, '-a', name])) === 0;
  }

  /** A variable's value, for the wrapper's own connection to a server and nothing else; null when there is none. */
  async read(name: string): Promise<string | null> {
    if (!this.available || !VARIABLE_NAME.safeParse(name).success) return null;
    return this.#read(['find-generic-password', '-s', VARIABLES_SERVICE, '-a', name, '-w']);
  }

  /** Lets a variable's value go. True when none is kept afterwards. */
  async remove(name: string): Promise<boolean> {
    if (!this.available || !VARIABLE_NAME.safeParse(name).success) return true;
    await this.#run(['delete-generic-password', '-s', VARIABLES_SERVICE, '-a', name]);
    return (await this.#run(['find-generic-password', '-s', VARIABLES_SERVICE, '-a', name])) === NOT_FOUND;
  }
}

/** The one the wrapper uses; tests make their own. */
export const variableSecrets = new VariableSecrets();

/**
 * Keeps a variable: its value in the Keychain, its name in the settings. Done on the owner's own act only, in the
 * settings window or on a form card, where they typed the value. The words are the owner's.
 */
export async function keepVariable(
  store: ExtensionsStore,
  secrets: VariableSecrets,
  name: string,
  value: string,
  w: Words,
): Promise<Change> {
  const say = w.extensions;
  if (!VARIABLE_NAME.safeParse(name).success) return { ok: false, message: say.badVariableName };
  if (!isVariableValue(value)) return { ok: false, message: say.badVariableValue };
  const kept = store.extensions().variables ?? [];
  if (!kept.some((each) => each.name === name) && kept.length >= MAX_VARIABLES) {
    return { ok: false, message: say.variablesMax(MAX_VARIABLES) };
  }
  if (!secrets.available) return { ok: false, message: say.noKeychain };
  if (!(await secrets.save(name, value))) return { ok: false, message: say.variableNotKept };
  store.setVariable({ name, setAt: Date.now() });
  return { ok: true, message: say.variableSaved(name) };
}

/** Lets a variable go, unless a server still names it, so no server is left with an empty key. */
export async function dropVariable(
  store: ExtensionsStore,
  secrets: VariableSecrets,
  name: string,
  w: Words,
): Promise<Change & { missing?: true }> {
  const say = w.extensions;
  const { mcpServers, variables: kept = [] } = store.extensions();
  if (!kept.some((each) => each.name === name)) return { ok: false, message: say.noVariable(name), missing: true };
  const users = mcpServers.filter((entry) => variablesOf(entry).includes(name)).map((entry) => entry.name);
  if (users.length > 0) return { ok: false, message: say.variableInUse(name, users) };
  if (!(await secrets.remove(name))) return { ok: false, message: say.variableNotLetGo };
  store.removeVariable(name);
  return { ok: true, message: say.variableRemoved(name) };
}

/** Nothing `security` prints goes anywhere but the caller: not to a log, a file or an error. */
function readSecurity(args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(SECURITY, [...args], { timeout: 15_000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      resolve(error ? null : stdout.replace(/\n$/, ''));
    });
  });
}

/** The variables kept here that a text names, as ${NAME}. */
function named(text: string, kept: ReadonlySet<string>): string[] {
  return [...text.matchAll(VARIABLE)].map((match) => match[1] ?? '').filter((name) => kept.has(name));
}

/** The variables kept here that a server names, in its headers (http, sse) or its command line and env (stdio). */
export function keptVariablesOf(entry: McpServerEntry, kept: ReadonlySet<string>): string[] {
  const texts =
    entry.type === 'stdio'
      ? [entry.command ?? '', ...(entry.args ?? []), ...(entry.env ?? []).map((name) => `\${${name}}`)]
      : Object.values(entry.headers ?? {});
  return [...new Set(texts.flatMap((text) => named(text, kept)))];
}

/** A text as one word in a POSIX shell: in single quotes, a single quote closed, escaped and reopened. */
export function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** A text with its ${NAME}s left for the shell to fill: literal parts quoted, each ${NAME} in double quotes. */
function shellText(text: string): string {
  const parts: string[] = [];
  let at = 0;
  for (const match of text.matchAll(VARIABLE)) {
    if (match.index > at) parts.push(shellWord(text.slice(at, match.index)));
    parts.push(`"\${${match[1]}}"`);
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push(shellWord(text.slice(at)));
  return parts.length > 0 ? parts.join('') : "''";
}

/** The lines that read each variable from the Keychain into the shell's environment; the script stops if one is missing. */
function readLines(names: readonly string[]): string[] {
  return names.flatMap((name) => [
    `${name}="$(${SECURITY} find-generic-password -s ${VARIABLES_SERVICE} -a ${name} -w)" || exit 1`,
    `export ${name}`,
  ]);
}

/**
 * The `headersHelper` script for an http or sse server: it prints, as JSON, the headers that name a variable kept
 * here, filled from the Keychain. The script holds names only; the values live in its process for that one run.
 */
export function headersScript(headers: Record<string, string>, kept: ReadonlySet<string>): string | null {
  const filled = Object.entries(headers).filter(([, value]) => named(value, kept).length > 0);
  if (filled.length === 0) return null;
  const names = [...new Set(filled.flatMap(([, value]) => named(value, kept)))];
  // Header names are letters, digits and -, so they go into the format as they are; the values are escaped for JSON.
  const format = `{${filled.map(([header]) => `"${header}":"%s"`).join(',')}}\\n`;
  return [
    '#!/bin/sh',
    '# Written by Jarvis: prints the headers that name a variable kept in the Keychain. No value is in this file.',
    ...readLines(names),
    `json() { printf '%s' "$1" | /usr/bin/sed 's/[\\\\"]/\\\\&/g'; }`,
    `printf '${format}' ${filled.map(([, value]) => `"$(json ${shellText(value)})"`).join(' ')}`,
    '',
  ].join('\n');
}

/**
 * The script that starts a stdio server whose command line or env names a variable kept here: it reads those
 * values from the Keychain into its own environment and becomes the server, so they reach that server alone.
 */
export function runScript(entry: McpServerEntry, kept: ReadonlySet<string>): string | null {
  const names = keptVariablesOf(entry, kept);
  if (names.length === 0) return null;
  const words = [entry.command ?? '', ...(entry.args ?? [])].map(shellText);
  return [
    '#!/bin/sh',
    '# Written by Jarvis: starts the server with the variables kept in the Keychain. No value is in this file.',
    ...readLines(names),
    `exec ${words.join(' ')}`,
    '',
  ].join('\n');
}

/** Where the scripts are written: a folder only the owner can open, made afresh for each start. */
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

/** The script file for each added server that names a variable kept here, by its file's name in the launchers' folder. */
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

/** A variable's name for a header value kept before variables: the server's name and the header's, as one word. */
export function movedName(server: string, header: string, taken: ReadonlySet<string>): string {
  let base = `${server}_${header}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (!VARIABLE_NAME.safeParse(base).success) base = `MCP_${base}`;
  base = base.slice(0, 60);
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
  return name;
}

/**
 * Moves the header values the owner typed before variables (mcp-secrets.ts: one Keychain item a server) into
 * variables, once, when the wrapper starts: each value becomes a variable named after its server and header, the
 * header names it as ${NAME}, and the old item is let go. A server whose values cannot be moved is left as it was,
 * and Claude Code still reads them through its old headersHelper. No value is logged or answered.
 */
export async function moveKeptHeaders(
  store: Pick<ExtensionsStore, 'extensions' | 'setMcpServer' | 'setVariable'>,
  legacy: Pick<McpSecrets, 'available' | 'read' | 'remove'>,
  variables: Pick<VariableSecrets, 'available' | 'save' | 'remove'>,
): Promise<string[]> {
  if (!legacy.available || !variables.available) return [];
  const moved: string[] = [];
  for (const entry of store.extensions().mcpServers) {
    const headers = entry.secretHeaders ?? [];
    if (headers.length === 0) continue;
    const values = await legacy.read(entry.name);
    if (!values) continue;
    const kept = store.extensions().variables ?? [];
    if (kept.length + headers.length > MAX_VARIABLES) continue;
    const taken = new Set(kept.map((variable) => variable.name));
    const saved: Record<string, string> = {};
    for (const header of headers) {
      const value = values[header];
      if (value === undefined) break;
      const name = movedName(entry.name, header, taken);
      if (!(await variables.save(name, value))) break;
      taken.add(name);
      saved[header] = name;
    }
    if (Object.keys(saved).length !== headers.length) {
      for (const name of Object.values(saved)) await variables.remove(name);
      continue;
    }
    const setAt = Date.now();
    for (const name of Object.values(saved)) store.setVariable({ name, setAt });
    const { secretHeaders: _headers, secretsAt: _at, ...rest } = entry;
    const named = Object.fromEntries(Object.entries(saved).map(([header, name]) => [header, `\${${name}}`]));
    store.setMcpServer({ ...rest, headers: { ...entry.headers, ...named } });
    await legacy.remove(entry.name);
    moved.push(entry.name);
  }
  return moved;
}
