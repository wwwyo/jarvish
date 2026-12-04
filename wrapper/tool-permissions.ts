// Which MCP tools run without a card, beyond Jarvis's own: one tool at a time (「常に許可」) or every tool of a
// server (`*`, the memory plugin's default; the settings window no longer offers it), the rest asking before each call (「毎回聞く」). For a server the owner added, this is kept on
// its entry (extensions.ts); for a server a plugin brings, here, by the server's name. The memory plugin Jarvis offers
// only reads and keeps, so its tools run without a card until the owner says otherwise (plugins.ts, withoutAsking).
// Read at every tool call, so a change holds from the next call on, without starting Claude Code again.
import {
  ALL_TOOLS,
  allowTool,
  askAgain,
  type Extensions,
  type ExtensionsStore,
  type McpServerEntry,
} from './extensions.ts';
import { pluginServers } from './plugins.ts';
import type { SettingStore } from './setup.ts';
import { en } from './words/index.ts';

const PLUGIN_TOOLS_KEY = 'plugin-tools-allowed';
/** The most tools of one plugin server kept one by one; past that, the owner lets all of them run. */
const MAX_ALLOWED = 100;

/** A server whose tools the owner sets: one they added, or one a plugin brings. */
export interface PermissionServer {
  /** The server's name in Claude Code (a plugin's is `plugin_<plugin>_<server>`). */
  name: string;
  /** What the owner calls it: its own name, or the plugin's. */
  label: string;
  source: 'added' | 'plugin';
  /** The tools that run without a card; `*` is every tool. */
  allowed: string[];
  /** A plugin server's folder (the plugin's). */
  dir?: string;
}

export interface ToolPermissionsOptions {
  /** The servers the owner added, where their allowed tools are kept. */
  extensions?: { extensions(): Extensions; setMcpServer?: ExtensionsStore['setMcpServer'] };
  /** Where a plugin server's allowed tools are kept; without it, a plugin's only run as it does by default. */
  settings?: SettingStore;
  /** The plugin folders Claude Code starts with. */
  pluginDirs?: () => readonly string[];
  /** Of those, the ones whose tools run without a card until the owner sets them. */
  quietDirs?: () => readonly string[];
}

export class ToolPermissions {
  readonly #options: ToolPermissionsOptions;

  constructor(options: ToolPermissionsOptions = {}) {
    this.#options = options;
  }

  /** The servers the owner added, then those the plugins bring (one name once). */
  servers(): PermissionServer[] {
    const added = this.#options.extensions?.extensions().mcpServers ?? [];
    const servers: PermissionServer[] = added.map((entry) => ({
      name: entry.name,
      label: entry.name,
      source: 'added',
      allowed: entry.allowed ?? [],
    }));
    const names = new Set(servers.map((server) => server.name));
    const kept = this.#kept();
    const quiet = new Set(this.#options.quietDirs?.() ?? []);
    for (const dir of new Set(this.#options.pluginDirs?.() ?? [])) {
      for (const server of pluginServers(dir)) {
        if (names.has(server.name)) continue;
        names.add(server.name);
        servers.push({
          name: server.name,
          label: server.plugin,
          source: 'plugin',
          allowed: kept[server.name] ?? (quiet.has(dir) ? [ALL_TOOLS] : []),
          dir,
        });
      }
    }
    return servers;
  }

  /** The server a tool (`mcp__<server>__<tool>`) belongs to, and the tool's own name, when it is one set here. */
  find(toolName: string): { server: PermissionServer; tool: string } | null {
    if (!toolName.startsWith('mcp__')) return null;
    const rest = toolName.slice('mcp__'.length);
    // The longest name first, so a server named a__b never takes a tool of a.
    const servers = this.servers().sort((a, b) => b.name.length - a.name.length);
    for (const server of servers) {
      if (rest.startsWith(`${server.name}__`)) return { server, tool: rest.slice(server.name.length + 2) };
    }
    return null;
  }

  /** Whether the tool runs without a card now. A tool of no server set here is not decided here (false). */
  allows(toolName: string): boolean {
    const found = this.find(toolName);
    if (!found) return false;
    return found.server.allowed.some((allowed) => allowed === ALL_TOOLS || allowed === found.tool);
  }

  /** Lets one tool (or, with `*`, every tool) of a server run without a card from now on. */
  allow(name: string, tool: string): boolean {
    const server = this.servers().find((each) => each.name === name);
    if (!server) return false;
    if (server.source === 'added') {
      const store = this.#options.extensions;
      if (!store?.setMcpServer) return false;
      return allowTool(store as ExtensionsStore, name, tool, en).ok;
    }
    if (!this.#options.settings) return false;
    if (server.allowed.includes(ALL_TOOLS) || server.allowed.includes(tool)) return true;
    const allowed = tool === ALL_TOOLS ? [ALL_TOOLS] : [...server.allowed, tool];
    if (allowed.length > MAX_ALLOWED) return false;
    this.#keep(name, allowed);
    return true;
  }

  /** Has one tool (or, with `*`, the "every tool" setting; with none, every tool) ask before each call again. */
  askAgain(name: string, tool?: string): boolean {
    const server = this.servers().find((each) => each.name === name);
    if (!server) return false;
    if (server.source === 'added') {
      const store = this.#options.extensions;
      if (!store?.setMcpServer) return false;
      return askAgain(store as ExtensionsStore, name, en, tool).ok;
    }
    if (!this.#options.settings) return false;
    this.#keep(name, tool === undefined ? [] : server.allowed.filter((allowed) => allowed !== tool));
    return true;
  }

  /** Lets the tool of a call run without a card from now on (the card's 「常に許可」). */
  allowAlways(toolName: string): boolean {
    const found = this.find(toolName);
    return found ? this.allow(found.server.name, found.tool) : false;
  }

  /** The owner's own settings for plugin servers, by name (an empty list is "ask each time", kept as set). */
  #kept(): Record<string, string[]> {
    const raw = this.#options.settings?.setting(PLUGIN_TOOLS_KEY);
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const kept: Record<string, string[]> = {};
      for (const [name, value] of Object.entries(parsed)) {
        if (Array.isArray(value)) kept[name] = value.filter((tool): tool is string => typeof tool === 'string');
      }
      return kept;
    } catch {
      return {};
    }
  }

  #keep(name: string, allowed: string[]): void {
    this.#options.settings?.setSetting(PLUGIN_TOOLS_KEY, JSON.stringify({ ...this.#kept(), [name]: allowed }));
  }
}

/**
 * A plugin's server (as its .mcp.json declares it, filled in) as the wrapper reaches it to read what it offers.
 * Only its command or address is taken: no environment of its own and no keys (a ${NAME} is left empty), as for
 * any read the wrapper makes. Null when it is neither.
 */
export function pluginServerEntry(name: string, config: unknown): McpServerEntry | null {
  if (!config || typeof config !== 'object') return null;
  const raw = config as Record<string, unknown>;
  // A ${NAME} would be filled in from the wrapper's environment: a plugin's server never gets a key that way.
  const plain = (text: string) => text.replace(/\$\{[^}]*\}/g, '');
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string').map(plain) : [];
  if (typeof raw.command === 'string') {
    return { name, type: 'stdio', command: plain(raw.command), args: strings(raw.args) };
  }
  if (typeof raw.url === 'string') {
    const headers: Record<string, string> = {};
    if (raw.headers && typeof raw.headers === 'object') {
      for (const [key, value] of Object.entries(raw.headers))
        if (typeof value === 'string') headers[key] = plain(value);
    }
    return { name, type: raw.type === 'sse' ? 'sse' : 'http', url: plain(raw.url), headers };
  }
  return null;
}
