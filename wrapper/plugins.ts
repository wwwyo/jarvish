import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { Hono } from 'hono';
import { z } from 'zod';

import type { SettingStore } from './setup.ts';

export interface OwnedPlugin {
  id: string;
  name: string;
  marketplace: string;
  version?: string;
  description?: string;
  path: string;
}

export interface PluginsView {
  harness: string;
  chosen: boolean;
  owned: { id: string; name: string; marketplace: string; version?: string; description?: string; on: boolean }[];
}

export interface PluginsChange {
  carried: string[];
}

const CARRIED_KEY = 'plugins-carried';
const MAX_CARRIED = 30;
const PLUGIN_ID = /^[A-Za-z0-9._-]{1,100}@[A-Za-z0-9._-]{1,100}$/;

export function claudePluginsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins');
}

export interface PluginsOptions {
  store: SettingStore;
  claudePluginsDir: string;
  harness: string;
}

export class Plugins {
  readonly #options: PluginsOptions;

  constructor(options: PluginsOptions) {
    this.#options = options;
  }

  #carried(): string[] {
    return readList(this.#options.store.setting(CARRIED_KEY)) ?? [];
  }

  owned(): OwnedPlugin[] {
    if (this.#options.harness !== 'claude-code') return [];
    return ownedPlugins(this.#options.claudePluginsDir);
  }

  dirs(): string[] {
    const carried = new Set(this.#carried());
    if (carried.size === 0) return [];
    const names = new Set<string>();
    const dirs: string[] = [];
    for (const plugin of this.owned()) {
      if (carried.has(plugin.id) && !names.has(plugin.name)) {
        dirs.push(plugin.path);
        names.add(plugin.name);
      }
    }
    return dirs;
  }

  view(): PluginsView {
    const carried = new Set(this.#carried());
    return {
      harness: this.#options.harness,
      chosen: this.#options.store.setting(CARRIED_KEY) !== null,
      owned: this.owned().map(({ path: _path, ...plugin }) => ({ ...plugin, on: carried.has(plugin.id) })),
    };
  }

  set(change: PluginsChange): void {
    const owned = new Set(this.owned().map((plugin) => plugin.id));
    const carried = [...new Set(change.carried)].filter((id) => owned.has(id)).slice(0, MAX_CARRIED);
    this.#options.store.setSetting(CARRIED_KEY, JSON.stringify(carried));
  }
}

function readList(value: string | null): string[] | null {
  if (value === null) return null;
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const installEntry = z
  .object({
    installPath: z.string(),
    version: z.string().optional(),
    scope: z.string().optional(),
    projectPath: z.string().optional(),
  })
  .passthrough();
const installedFile = z.object({
  plugins: z.record(z.string(), z.union([installEntry, z.array(installEntry)])),
});
const pluginJson = z
  .object({ name: z.string().optional(), description: z.string().optional(), version: z.string().optional() })
  .passthrough();

export function ownedPlugins(pluginsDir: string): OwnedPlugin[] {
  let file: z.infer<typeof installedFile>;
  try {
    const parsed = installedFile.safeParse(
      JSON.parse(readFileSync(join(pluginsDir, 'installed_plugins.json'), 'utf8')),
    );
    if (!parsed.success) return [];
    file = parsed.data;
  } catch {
    return [];
  }
  const owned: OwnedPlugin[] = [];
  for (const [id, entries] of Object.entries(file.plugins)) {
    if (!PLUGIN_ID.test(id)) continue;
    const entry = (Array.isArray(entries) ? entries : [entries]).find(
      (each) => (each.scope ?? 'user') === 'user' && !each.projectPath,
    );
    if (!entry || !isAbsolute(entry.installPath) || !existsSync(entry.installPath)) continue;
    const [name = '', marketplace = ''] = id.split('@');
    const about = readPluginJson(entry.installPath);
    owned.push({
      id,
      name,
      marketplace,
      version: entry.version ?? about?.version,
      description: about?.description?.slice(0, 300),
      path: entry.installPath,
    });
  }
  return owned.sort((a, b) => a.id.localeCompare(b.id));
}

function readPluginJson(path: string): z.infer<typeof pluginJson> | null {
  try {
    const parsed = pluginJson.safeParse(JSON.parse(readFileSync(join(path, '.claude-plugin', 'plugin.json'), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const changeBody = z.object({ carried: z.array(z.string().regex(PLUGIN_ID)).max(100) }).strict();

export function pluginRoutes(plugins: Plugins): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json(plugins.view()));
  app.put('/', async (c) => {
    const body = changeBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad plugins' }, 400);
    plugins.set(body.data);
    return c.json(plugins.view());
  });
  return app;
}

const mcpFile = z.record(z.string(), z.unknown());
const PLUGIN_ROOT = ['$', '{CLAUDE_PLUGIN_ROOT}'].join('');
const PLUGIN_DATA = ['$', '{CLAUDE_PLUGIN_DATA}'].join('');

// oxlint-disable-next-line jarvish/no-comments
/**
 * A plugin's MCP servers, as Jarvis's mcp.json holds them. Jarvis's Claude Code runs with --strict-mcp-config, which
 * also leaves out the MCP servers plugins bring, so the wrapper writes them in itself: from the plugin's .mcp.json
 * (or plugin.json's mcpServers), ${CLAUDE_PLUGIN_ROOT} put in as the plugin's folder and ${CLAUDE_PLUGIN_DATA} as a
 * folder of Jarvis's own for it. Each is named `plugin_<plugin>_<server>`, as Claude Code names a plugin's server,
 * so its tools keep the names the plugin's own skills use (mcp__plugin_<plugin>_<server>__<tool>).
 */
export function pluginMcpServers(dir: string, dataFolder: string): Record<string, unknown> {
  const read = readPluginServers(dir);
  if (!read) return {};
  const data = join(dataFolder, claudeCodeSafeName(read.plugin));
  const filled = (value: unknown): unknown =>
    typeof value === 'string'
      ? value.replaceAll(PLUGIN_ROOT, dir).replaceAll(PLUGIN_DATA, data)
      : Array.isArray(value)
        ? value.map(filled)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, filled(inner)]))
          : value;
  const out: Record<string, unknown> = {};
  for (const [server, entry] of Object.entries(read.servers)) {
    if (JSON.stringify(entry).includes(PLUGIN_DATA)) mkdirSync(data, { recursive: true, mode: 0o700 });
    out[pluginServerName(read.plugin, server)] = filled(entry);
  }
  return out;
}

export interface PluginServer {
  name: string;
  plugin: string;
  dir: string;
}

export function pluginServers(dir: string): PluginServer[] {
  const read = readPluginServers(dir);
  if (!read) return [];
  return Object.keys(read.servers).map((server) => ({
    name: pluginServerName(read.plugin, server),
    plugin: read.plugin,
    dir,
  }));
}

function pluginServerName(plugin: string, server: string): string {
  return `plugin_${claudeCodeSafeName(plugin)}_${claudeCodeSafeName(server)}`;
}

function readPluginServers(dir: string): { plugin: string; servers: Record<string, object> } | null {
  const about = readPluginJson(dir);
  const name = typeof about?.name === 'string' ? about.name : null;
  if (!name) return null;
  // oxlint-disable-next-line jarvish/no-comments
  // As Claude Code does: .mcp.json first, then what plugin.json declares, which wins on the same name.
  let declared: unknown = about?.mcpServers;
  if (typeof declared === 'string') declared = readJson(join(dir, declared));
  const servers: Record<string, object> = {};
  for (const [server, entry] of Object.entries({
    ...serversIn(readJson(join(dir, '.mcp.json'))),
    ...serversIn(declared),
  })) {
    if (entry && typeof entry === 'object') servers[server] = entry;
  }
  return { plugin: name, servers };
}

function serversIn(content: unknown): Record<string, unknown> {
  const file = mcpFile.safeParse(content);
  if (!file.success) return {};
  const servers = mcpFile.safeParse(file.data.mcpServers ?? file.data);
  return servers.success ? servers.data : {};
}

function claudeCodeSafeName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}
