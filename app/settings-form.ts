// The settings window's words and form, kept apart from the window (Settings.tsx) so they run in tests: what
// the window says about each server, and the server the owner typed in, in the shape the wrapper checks.
import { HEADER_NAME, VARIABLE } from '../src/header-value.ts';
import type { AddedServer, PluginServerView } from '../wrapper/events.ts';
import type { Messages } from './i18n/en.ts';

/** Every tool of a server, in `allowed`. */
export const ALL_TOOLS = '*';

/** Where the server is, or what starts it. */
export function whereOf(server: AddedServer): string {
  return server.type === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : (server.url ?? '');
}

/** How the server's tools are asked about, in the owner's words. */
export function askingOf(server: AddedServer | PluginServerView, t: Messages): string {
  const allowed = server.allowed ?? [];
  if (allowed.includes(ALL_TOOLS)) return t.askingAll;
  if (allowed.length === 0) return t.askingNone;
  return t.askingSome(allowed.join(', '));
}

/** What to fix in the form first, by its key in the words (i18n/). */
export type FormProblem = 'needName' | 'needCommand' | 'needUrl' | 'badHeader' | 'badVariable';

/** One header row of the form: its name and its value, kept as they are written (a key as ${NAME}). */
export interface HeaderRow {
  name: string;
  value: string;
}

export interface ServerForm {
  name: string;
  type: AddedServer['type'];
  url: string;
  headers: HeaderRow[];
  command: string;
  /** One argument a line. */
  args: string;
  /** Variable names, by spaces or commas. */
  env: string;
  /**
   * The values typed for the variables the server names, by name: kept in Jarvis (the macOS Keychain) before the
   * server is saved. One left empty stays as it is, or is read from the environment when Jarvis keeps none.
   */
  values: Record<string, string>;
  /** Variables added on the form by name and value, a row each, whether or not the server names them yet. */
  added: VariableRow[];
}

/** A variable typed on the form: its name and its value. */
export interface VariableRow {
  name: string;
  value: string;
}

const NO_ROW: VariableRow = { name: '', value: '' };

export const EMPTY_FORM: ServerForm = {
  name: '',
  type: 'http',
  url: '',
  headers: [{ name: '', value: '' }],
  command: '',
  args: '',
  env: '',
  values: {},
  added: [NO_ROW],
};

/**
 * The form filled with an added server, to change it. Header values from before variables (kept in the Keychain by
 * the server) are not on it: they stay while the server stays where it is.
 */
export function formOf(server: AddedServer): ServerForm {
  const headers: HeaderRow[] = Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value }));
  return {
    name: server.name,
    type: server.type,
    url: server.url ?? '',
    headers: headers.length > 0 ? headers : [{ name: '', value: '' }],
    command: server.command ?? '',
    args: (server.args ?? []).join('\n'),
    env: (server.env ?? []).join(' '),
    values: {},
    added: [NO_ROW],
  };
}

/** A variable's name as Jarvis keeps it: letters, digits and _, not starting with a digit. */
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** The names the form's server reads as ${NAME} (in its headers, or its command line and env), in order, once each. */
export function namedVariables(form: ServerForm): string[] {
  const texts =
    form.type === 'stdio'
      ? [form.command, form.args, ...envNames(form.env).map((name) => `\${${name}}`)]
      : form.headers.map((row) => row.value);
  const names = texts.flatMap((text) => [...text.matchAll(VARIABLE)].map((match) => match[1] ?? ''));
  return [...new Set(names.filter((name) => VARIABLE_NAME.test(name)))];
}

/** The variables the server names that were not added by name on the form: their rows take only a value. */
export function namedOnly(form: ServerForm): string[] {
  const added = new Set(form.added.map((row) => row.name.trim()));
  return namedVariables(form).filter((name) => !added.has(name));
}

function envNames(env: string): string[] {
  return env
    .split(/[\s,、]+/)
    .map((word) => word.trim())
    .filter(Boolean);
}

/** The server as the wrapper takes it, and the variables' values typed beside it, to keep first. */
export interface ServerInput {
  server: AddedServer;
  /** The values typed for the variables the server names, by name (only those typed). */
  variables?: Record<string, string>;
}

/** The server as the wrapper takes it (it checks the rest), or what to fix first. */
export function serverInput(form: ServerForm): ServerInput | { problem: FormProblem } {
  const name = form.name.trim();
  if (!name) return { problem: 'needName' };
  const named = new Set(namedOnly(form));
  const typed = Object.entries(form.values).filter(([key, value]) => named.has(key) && value !== '');
  for (const row of form.added) {
    const variable = row.name.trim();
    if (!variable && !row.value) continue;
    if (!VARIABLE_NAME.test(variable) || !row.value) return { problem: 'badVariable' };
    typed.push([variable, row.value]);
  }
  const variables = typed.length > 0 ? { variables: Object.fromEntries(typed) } : {};
  if (form.type === 'stdio') {
    const command = form.command.trim();
    if (!command) return { problem: 'needCommand' };
    const args = form.args
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    return { server: { name, type: 'stdio', command, args, env: envNames(form.env) }, ...variables };
  }
  const url = form.url.trim();
  if (!url) return { problem: 'needUrl' };
  const headers: Record<string, string> = {};
  const seen = new Set<string>();
  for (const row of form.headers) {
    const header = row.name.trim();
    const value = row.value.trim();
    if (!header && !value) continue;
    if (!HEADER_NAME.test(header) || !value || seen.has(header.toLowerCase())) return { problem: 'badHeader' };
    seen.add(header.toLowerCase());
    headers[header] = value;
  }
  return { server: { name, type: form.type, url, headers }, ...variables };
}
