// The settings window's words and form, kept apart from the window (Settings.tsx) so they run in tests: what
// the window says about each server, and the server the owner typed in, in the shape the wrapper checks.
import type { AddedServer } from '../wrapper/events.ts';

/** Every tool of a server, in `allowed`. */
export const ALL_TOOLS = '*';

/** Where the server is, or what starts it. */
export function whereOf(server: AddedServer): string {
  return server.type === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : (server.url ?? '');
}

/** How the server's tools are asked about, in words. */
export function askingOf(server: AddedServer): string {
  const allowed = server.allowed ?? [];
  if (allowed.includes(ALL_TOOLS)) return 'すべての道具を確認なしで使う';
  if (allowed.length === 0) return 'どの道具も毎回確認する';
  return `${allowed.join(', ')} は確認なし、ほかは毎回確認する`;
}

export interface ServerForm {
  name: string;
  type: AddedServer['type'];
  url: string;
  /** One header a line, "Name: value"; a key as ${NAME}. */
  headers: string;
  command: string;
  /** One argument a line. */
  args: string;
  /** Variable names, by spaces or commas. */
  env: string;
}

export const EMPTY_FORM: ServerForm = { name: '', type: 'http', url: '', headers: '', command: '', args: '', env: '' };

/** The server as the wrapper takes it (it checks the rest), or what to fix first. */
export function serverInput(form: ServerForm): { server: AddedServer } | { error: string } {
  const name = form.name.trim();
  if (!name) return { error: '名前を書いてください。' };
  if (form.type === 'stdio') {
    const command = form.command.trim();
    if (!command) return { error: '起動するコマンドを書いてください。' };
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
  if (!url) return { error: 'URL を書いてください。' };
  const headers: Record<string, string> = {};
  for (const line of form.headers.split('\n')) {
    if (!line.trim()) continue;
    const colon = line.indexOf(':');
    const header = line.slice(0, colon).trim();
    if (colon <= 0 || !header) return { error: 'ヘッダーは 1 行に「名前: 値」で書いてください。' };
    headers[header] = line.slice(colon + 1).trim();
  }
  return { server: { name, type: form.type, url, headers } };
}
