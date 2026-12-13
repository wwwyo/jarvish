import { HEADER_NAME, VARIABLE } from '../src/header-value.ts';
import type { AddedServer, PluginServerView } from '../wrapper/events.ts';
import type { Messages } from './i18n/en.ts';

export const ALL_TOOLS = '*';

export function whereOf(server: AddedServer): string {
  return server.type === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : (server.url ?? '');
}

export function serverPageKey(server: AddedServer): string {
  return JSON.stringify([
    server.name,
    whereOf(server),
    server.headers ?? {},
    server.secretHeaders ?? [],
    server.signedInAt ?? null,
  ]);
}

export function askingOf(server: AddedServer | PluginServerView, t: Messages): string {
  const allowed = server.allowed ?? [];
  if (allowed.includes(ALL_TOOLS)) return t.askingAll;
  if (allowed.length === 0) return t.askingNone;
  return t.askingSome(allowed.join(', '));
}

export type FormProblem = 'needName' | 'needCommand' | 'needUrl' | 'badHeader' | 'badVariable';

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
  args: string;
  env: string;
  values: Record<string, string>;
  added: VariableRow[];
}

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

export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function namedVariables(form: ServerForm): string[] {
  const texts =
    form.type === 'stdio'
      ? [form.command, form.args, ...envNames(form.env).map((name) => `\${${name}}`)]
      : form.headers.map((row) => row.value);
  const names = texts.flatMap((text) => [...text.matchAll(VARIABLE)].map((match) => match[1] ?? ''));
  return [...new Set(names.filter((name) => VARIABLE_NAME.test(name)))];
}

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

export interface ServerInput {
  server: AddedServer;
  variables?: Record<string, string>;
}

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
