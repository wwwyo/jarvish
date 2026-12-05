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
export type FormProblem = 'needName' | 'needCommand' | 'needUrl' | 'badHeader';

/** One header row of the form: its name and its value, typed as they are. */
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
}

export const EMPTY_FORM: ServerForm = {
  name: '',
  type: 'http',
  url: '',
  headers: [{ name: '', value: '' }],
  command: '',
  args: '',
  env: '',
};

/** The server as the wrapper takes it, with what goes to the Keychain apart. */
export interface ServerInput {
  server: AddedServer;
  /**
   * The header values typed as they are (a key, a team id), which the wrapper keeps in the macOS Keychain and never
   * shows again. A value naming ${VARIABLE}s stays in the server's headers, read from the environment.
   */
  secrets?: Record<string, string>;
}

/** The server as the wrapper takes it (it checks the rest), or what to fix first. */
export function serverInput(form: ServerForm): ServerInput | { problem: FormProblem } {
  const name = form.name.trim();
  if (!name) return { problem: 'needName' };
  if (form.type === 'stdio') {
    const command = form.command.trim();
    if (!command) return { problem: 'needCommand' };
    const args = form.args
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const env = form.env
      .split(/[\s,、]+/)
      .map((word) => word.trim())
      .filter(Boolean);
    return { server: { name, type: 'stdio', command, args, env } };
  }
  const url = form.url.trim();
  if (!url) return { problem: 'needUrl' };
  const headers: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  const seen = new Set<string>();
  for (const row of form.headers) {
    const header = row.name.trim();
    const value = row.value.trim();
    if (!header && !value) continue;
    if (!HEADER_NAME.test(header) || !value || seen.has(header.toLowerCase())) return { problem: 'badHeader' };
    seen.add(header.toLowerCase());
    if (value.match(VARIABLE)) headers[header] = value;
    else secrets[header] = value;
  }
  const server: AddedServer = { name, type: form.type, url, headers };
  return Object.keys(secrets).length > 0 ? { server, secrets } : { server };
}
