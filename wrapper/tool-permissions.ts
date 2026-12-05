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
const MAX_ALLOWED = 100;

export interface PermissionServer {
  name: string;
  label: string;
  source: 'added' | 'plugin';
  allowed: string[];
  dir?: string;
}

export interface ToolPermissionsOptions {
  extensions?: { extensions(): Extensions; setMcpServer?: ExtensionsStore['setMcpServer'] };
  settings?: SettingStore;
  pluginDirs?: () => readonly string[];
  quietDirs?: () => readonly string[];
}

export class ToolPermissions {
  readonly #options: ToolPermissionsOptions;

  constructor(options: ToolPermissionsOptions = {}) {
    this.#options = options;
  }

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

  find(toolName: string): { server: PermissionServer; tool: string } | null {
    if (!toolName.startsWith('mcp__')) return null;
    const rest = toolName.slice('mcp__'.length);
    const servers = this.servers().sort((a, b) => b.name.length - a.name.length);
    for (const server of servers) {
      if (rest.startsWith(`${server.name}__`)) return { server, tool: rest.slice(server.name.length + 2) };
    }
    return null;
  }

  allows(toolName: string): boolean {
    const found = this.find(toolName);
    if (!found) return false;
    return found.server.allowed.some((allowed) => allowed === ALL_TOOLS || allowed === found.tool);
  }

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

  allowAlways(toolName: string): boolean {
    const found = this.find(toolName);
    return found ? this.allow(found.server.name, found.tool) : false;
  }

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

export function pluginServerEntry(name: string, config: unknown): McpServerEntry | null {
  if (!config || typeof config !== 'object') return null;
  const raw = config as Record<string, unknown>;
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
