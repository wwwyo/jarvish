// Sharing an MCP server the owner added to Jarvis with the other AI tools on their Mac (the setup's "other AIs"
// step): the server's command is written into each tool's own user-level MCP list, so that tool starts the same
// server too. Only on the owner's click, only for the tools they ticked, only stdio servers that need no
// variables (their values never leave the owner's shell), and never over an entry of the same name that is
// already there: nothing in another tool's list is changed or removed.
import { execFile } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { signInEnv } from './claude-code/sign-in.ts';
import { type McpServerEntry, variablesOf } from './extensions.ts';

export type ClientId = 'claude-code' | 'codex' | 'gemini' | 'claude-desktop' | 'cursor' | 'opencode' | 'kiro';
export type ShareResult = 'added' | 'already' | 'not-found' | 'failed';

export interface ClientInfo {
  id: ClientId;
  name: string;
  /** Whether the tool looks installed (its folder is there). */
  found: boolean;
  /** Where its list is (shown to the owner before they tick it). */
  where: string;
}

/** Runs a command; resolves with its exit code (127 when it is not there). */
export type RunCommand = (file: string, args: readonly string[]) => Promise<number>;

export interface ShareOptions {
  home?: string;
  claudeBin: string;
  /** Overrides CLAUDE_CONFIG_DIR (tests). */
  claudeConfigDir?: string;
  run?: RunCommand;
}

interface JsonClient {
  id: Exclude<ClientId, 'claude-code' | 'codex'>;
  name: string;
  /** The folder whose presence says the tool is installed. */
  folder: string[];
  file: string[];
  /** The key that holds the servers, and how one server is written there. */
  key: 'mcpServers' | 'mcp';
}

const JSON_CLIENTS: JsonClient[] = [
  { id: 'gemini', name: 'Gemini CLI', folder: ['.gemini'], file: ['.gemini', 'settings.json'], key: 'mcpServers' },
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    folder: ['Library', 'Application Support', 'Claude'],
    file: ['Library', 'Application Support', 'Claude', 'claude_desktop_config.json'],
    key: 'mcpServers',
  },
  { id: 'cursor', name: 'Cursor', folder: ['.cursor'], file: ['.cursor', 'mcp.json'], key: 'mcpServers' },
  {
    id: 'opencode',
    name: 'OpenCode',
    folder: ['.config', 'opencode'],
    file: ['.config', 'opencode', 'opencode.json'],
    key: 'mcp',
  },
  { id: 'kiro', name: 'Kiro', folder: ['.kiro'], file: ['.kiro', 'settings', 'mcp.json'], key: 'mcpServers' },
];

/** A server another tool can start as it is: stdio, and no variables to fill in. */
export function shareable(entry: McpServerEntry): boolean {
  return entry.type === 'stdio' && typeof entry.command === 'string' && variablesOf(entry).length === 0;
}

export class Share {
  readonly #home: string;
  readonly #claudeBin: string;
  readonly #run: RunCommand;
  /** Where the owner's Claude Code keeps its config, when their shell moves it (CLAUDE_CONFIG_DIR). */
  readonly #claudeConfigDir: string | undefined;

  constructor(options: ShareOptions) {
    this.#home = options.home ?? homedir();
    this.#claudeConfigDir = options.claudeConfigDir ?? (options.home ? undefined : process.env.CLAUDE_CONFIG_DIR);
    this.#claudeBin = options.claudeBin;
    this.#run = options.run ?? runCommand;
  }

  clients(): ClientInfo[] {
    const home = this.#home;
    return [
      {
        id: 'claude-code',
        name: 'Claude Code',
        found:
          (this.#claudeConfigDir !== undefined && existsSync(this.#claudeConfigDir)) ||
          existsSync(join(home, '.claude')) ||
          existsSync(join(home, '.claude.json')),
        where: 'claude mcp add --scope user',
      },
      {
        id: 'codex',
        name: 'Codex',
        found: existsSync(join(home, '.codex')),
        where: join(home, '.codex', 'config.toml'),
      },
      ...JSON_CLIENTS.map((client) => ({
        id: client.id,
        name: client.name,
        found: existsSync(join(home, ...client.folder)),
        where: join(home, ...client.file),
      })),
    ];
  }

  /** Adds the server to each tool; each tool's answer on its own, so one failing leaves the others done. */
  async add(entry: McpServerEntry, ids: readonly ClientId[]): Promise<Partial<Record<ClientId, ShareResult>>> {
    const results: Partial<Record<ClientId, ShareResult>> = {};
    if (!shareable(entry)) return results;
    const found = new Map(this.clients().map((client) => [client.id, client.found]));
    for (const id of new Set(ids)) {
      if (!found.has(id)) continue;
      if (!found.get(id)) {
        results[id] = 'not-found';
        continue;
      }
      try {
        results[id] = await this.#addTo(id, entry);
      } catch {
        results[id] = 'failed';
      }
    }
    return results;
  }

  async #addTo(id: ClientId, entry: McpServerEntry): Promise<ShareResult> {
    const command = entry.command as string;
    const args = entry.args ?? [];
    if (id === 'claude-code') {
      // The owner's own Claude Code, in their user scope: its own command keeps its list as it likes. Whether one
      // of the same name is already there is read (never written) from that scope alone, the top-level
      // `mcpServers` of its config; `claude mcp get` would also count a project's entry of that name.
      if (this.#claudeUserHas(entry.name)) return 'already';
      const added = await this.#run(this.#claudeBin, [
        'mcp',
        'add',
        '--scope',
        'user',
        entry.name,
        '--',
        command,
        ...args,
      ]);
      return added === 0 ? 'added' : 'failed';
    }
    if (id === 'codex') return this.#addToml(join(this.#home, '.codex', 'config.toml'), entry.name, command, args);
    const client = JSON_CLIENTS.find((each) => each.id === id) as JsonClient;
    const server =
      client.key === 'mcp' ? { type: 'local', command: [command, ...args], enabled: true } : { command, args };
    return addJson(join(this.#home, ...client.file), client.key, entry.name, server);
  }

  #claudeUserHas(name: string): boolean {
    const dir = this.#claudeConfigDir ?? this.#home;
    const path = join(dir, '.claude.json');
    if (!existsSync(path)) return false;
    try {
      const config = JSON.parse(readFileSync(path, 'utf8')) as { mcpServers?: unknown };
      const servers = config.mcpServers;
      return !!servers && typeof servers === 'object' && Object.hasOwn(servers, name);
    } catch {
      return false;
    }
  }

  #addToml(path: string, name: string, command: string, args: readonly string[]): ShareResult {
    const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
    // The table can be written with either key bare, double- or single-quoted, spaced around the dot.
    const parent = `(?:"mcp_servers"|'mcp_servers'|mcp_servers)`;
    const key = `(?:"${escapeRegExp(name)}"|'${escapeRegExp(name)}'|${escapeRegExp(name)})`;
    // `[mcp_servers.notes]`, `["mcp_servers".'notes']` and the like, and their sub-tables.
    const header = new RegExp(`^\\s*\\[\\s*${parent}\\s*\\.\\s*${key}\\s*[\\].]`, 'm');
    if (header.test(text)) return 'already';
    // Servers written another way are not read here, so the file is left alone rather than risk a second table
    // of the same name: a bare `[mcp_servers]` table, dotted or inline keys, or a server name with escapes.
    const other = [
      new RegExp(`^\\s*\\[\\s*${parent}\\s*\\]`, 'm'),
      new RegExp(`^\\s*${parent}\\s*[.=]`, 'm'),
      new RegExp(`^\\s*\\[\\s*${parent}\\s*\\.[^\\]\\n]*\\\\`, 'm'),
    ];
    if (other.some((pattern) => pattern.test(text))) return 'failed';
    const block = [
      `[mcp_servers.${JSON.stringify(name)}]`,
      `command = ${JSON.stringify(command)}`,
      `args = [${args.map((arg) => JSON.stringify(arg)).join(', ')}]`,
    ].join('\n');
    const separator = text === '' || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    writeKeepingMode(path, `${text}${separator}${block}\n`);
    return 'added';
  }
}

/** Adds one server under `key` in a JSON file, keeping everything else in it. A file that is no JSON is left. */
function addJson(path: string, key: string, name: string, server: unknown): ShareResult {
  let config: Record<string, unknown> = {};
  if (existsSync(path)) {
    const text = readFileSync(path, 'utf8');
    if (text.trim() !== '') {
      try {
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'failed';
        config = parsed as Record<string, unknown>;
      } catch {
        // Comments or a broken file: rather left as it is than rewritten.
        return 'failed';
      }
    }
  }
  const servers = config[key];
  if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) return 'failed';
  const list = (servers ?? {}) as Record<string, unknown>;
  if (Object.hasOwn(list, name)) return 'already';
  config[key] = { ...list, [name]: server };
  writeKeepingMode(path, `${JSON.stringify(config, null, 2)}\n`);
  return 'added';
}

/** Writes through a file beside it, so a crash never leaves half a file; keeps the old file's mode. */
function writeKeepingMode(at: string, text: string): void {
  // A list kept elsewhere (a link into the owner's dotfiles) stays linked: its target is what is written, even
  // when the target is not there yet.
  const path = linkTarget(at);
  mkdirSync(dirname(path), { recursive: true });
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  const next = `${path}.jarvis-${process.pid}`;
  writeFileSync(next, text, { mode });
  renameSync(next, path);
}

/** Where a path ends up once its links are followed, also when the last one points at nothing yet. */
function linkTarget(at: string): string {
  let path = at;
  for (let hops = 0; hops < 40; hops += 1) {
    let link: boolean;
    try {
      link = lstatSync(path).isSymbolicLink();
    } catch {
      return path;
    }
    if (!link) return path;
    path = resolve(dirname(path), readlinkSync(path));
  }
  throw new Error('too many links');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const runCommand: RunCommand = (file, args) =>
  new Promise((resolve) => {
    execFile(file, [...args], { env: signInEnv(), timeout: 30_000 }, (error) => {
      if (!error) return resolve(0);
      const code = (error as NodeJS.ErrnoException).code;
      resolve(code === 'ENOENT' ? 127 : typeof code === 'number' ? code : 1);
    });
  });
