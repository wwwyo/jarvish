import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { Hono } from 'hono';
import { z } from 'zod';

import { type ScriptRuntime, scriptRuntime } from './bundled.ts';
import type { SettingStore } from './setup.ts';

export interface OfferedPlugin {
  key: string;
  plugin: string;
  marketplace: string;
  byDefault: boolean;
  withoutAsking?: boolean;
}

const MEMORY_KEY = 'memory';

export const OFFERED_PLUGINS: readonly OfferedPlugin[] = [
  { key: 'memory', plugin: 'memory', marketplace: 'wwwyo/memory', byDefault: true, withoutAsking: true },
];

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
  offered: {
    key: string;
    plugin: string;
    marketplace: string;
    version?: string;
    withoutAsking: boolean;
    on: boolean;
    byDefault: boolean;
    installed: boolean;
  }[];
  owned: { id: string; name: string; marketplace: string; version?: string; description?: string; on: boolean }[];
}

export interface PluginsChange {
  offered: string[];
  carried: string[];
}

export type Download = (marketplace: string, into: string) => Promise<void>;

const OFFERED_KEY = 'plugins-offered';
const CARRIED_KEY = 'plugins-carried';
const MAX_CARRIED = 30;
const PLUGIN_ID = /^[A-Za-z0-9._-]{1,100}@[A-Za-z0-9._-]{1,100}$/;
const MARKETPLACE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

export function claudePluginsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins');
}

export interface PluginsOptions {
  store: SettingStore;
  folder: string;
  pluginData?: string;
  claudePluginsDir: string;
  harness: string;
  download?: Download;
}

export class Plugins {
  readonly #options: PluginsOptions;
  readonly #download: Download;
  #installing: Promise<unknown> = Promise.resolve();

  constructor(options: PluginsOptions) {
    this.#options = options;
    this.#download = options.download ?? downloadFromGitHub;
  }

  #offeredOn(): string[] {
    return readList(this.#options.store.setting(OFFERED_KEY)) ?? [];
  }

  #carried(): string[] {
    return readList(this.#options.store.setting(CARRIED_KEY)) ?? [];
  }

  #chosen(): boolean {
    return this.#options.store.setting(OFFERED_KEY) !== null;
  }

  #home(offered: OfferedPlugin): string {
    return join(this.#options.folder, offered.key);
  }

  installedPath(offered: OfferedPlugin): string | null {
    const home = this.#home(offered);
    const source = pluginSource(home, offered.plugin);
    return source && existsSync(join(source, '.claude-plugin', 'plugin.json')) ? source : null;
  }

  owned(): OwnedPlugin[] {
    if (this.#options.harness !== 'claude-code') return [];
    return ownedPlugins(this.#options.claudePluginsDir);
  }

  dirs(): string[] {
    const on = new Set(this.#offeredOn());
    const dirs: string[] = [];
    const names = new Set<string>();
    for (const offered of OFFERED_PLUGINS) {
      if (!on.has(offered.key)) continue;
      const path = this.installedPath(offered);
      if (!path) continue;
      dirs.push(path);
      names.add(offered.plugin);
    }
    const carried = new Set(this.#carried());
    if (carried.size > 0) {
      for (const plugin of this.owned()) {
        if (carried.has(plugin.id) && !names.has(plugin.name)) {
          dirs.push(plugin.path);
          names.add(plugin.name);
        }
      }
    }
    return dirs;
  }

  quietDirs(): string[] {
    const on = new Set(this.#offeredOn());
    return OFFERED_PLUGINS.filter((offered) => offered.withoutAsking && on.has(offered.key))
      .map((offered) => this.installedPath(offered))
      .filter((path): path is string => path !== null);
  }

  ownDirs(): string[] {
    const on = new Set(this.#offeredOn());
    return OFFERED_PLUGINS.filter((offered) => on.has(offered.key))
      .map((offered) => this.installedPath(offered))
      .filter((path): path is string => path !== null);
  }

  memoryLogProgram(
    runtime: ScriptRuntime = scriptRuntime(),
  ): { command: string; args: string[]; env: Record<string, string> } | null {
    if (!this.#offeredOn().includes(MEMORY_KEY)) return null;
    const memory = OFFERED_PLUGINS.find((offered) => offered.key === MEMORY_KEY);
    const dir = memory ? this.installedPath(memory) : null;
    if (!dir) return null;
    const entry = serverProgram.safeParse(
      Object.values(
        pluginMcpServers(dir, this.#options.pluginData ?? join(this.#options.folder, '..', 'plugin-data'), runtime),
      )[0],
    );
    if (!entry.success) return null;
    return { command: entry.data.command, args: [...entry.data.args, 'log'], env: entry.data.env };
  }

  keepsMemoryLog(): boolean {
    return this.memoryLogProgram() !== null;
  }

  view(): PluginsView {
    const chosen = this.#chosen();
    const on = new Set(this.#offeredOn());
    const carried = new Set(this.#carried());
    const offeredNames = new Set(OFFERED_PLUGINS.map((p) => p.plugin));
    return {
      harness: this.#options.harness,
      chosen,
      offered: OFFERED_PLUGINS.map((offered) => {
        const path = this.installedPath(offered);
        const version = path ? readPluginJson(path)?.version : undefined;
        return {
          key: offered.key,
          plugin: offered.plugin,
          marketplace: offered.marketplace,
          ...(version ? { version } : {}),
          withoutAsking: offered.withoutAsking === true,
          on: on.has(offered.key),
          byDefault: offered.byDefault,
          installed: path !== null,
        };
      }),
      owned: this.owned()
        .filter((plugin) => !offeredNames.has(plugin.name))
        .map(({ path: _path, ...plugin }) => ({ ...plugin, on: carried.has(plugin.id) })),
    };
  }

  async set(change: PluginsChange): Promise<{ failed: string[] }> {
    const offered = change.offered.filter((key) => OFFERED_PLUGINS.some((p) => p.key === key));
    const owned = new Set(this.owned().map((plugin) => plugin.id));
    const carried = [...new Set(change.carried)].filter((id) => owned.has(id)).slice(0, MAX_CARRIED);
    this.#options.store.setSetting(OFFERED_KEY, JSON.stringify([...new Set(offered)]));
    this.#options.store.setSetting(CARRIED_KEY, JSON.stringify(carried));
    return { failed: await this.installMissing() };
  }

  installMissing(): Promise<string[]> {
    const run = this.#installing.then(async () => {
      const failed: string[] = [];
      const on = new Set(this.#offeredOn());
      for (const offered of OFFERED_PLUGINS) {
        if (!on.has(offered.key) || this.installedPath(offered)) continue;
        if (!(await this.#install(offered))) failed.push(offered.key);
      }
      return failed;
    });
    this.#installing = run.catch(() => undefined);
    return run;
  }

  async #install(offered: OfferedPlugin): Promise<boolean> {
    const home = this.#home(offered);
    const fresh = `${home}.fetching`;
    rmSync(fresh, { recursive: true, force: true });
    mkdirSync(fresh, { recursive: true, mode: 0o700 });
    try {
      await this.#download(offered.marketplace, fresh);
      const source = pluginSource(fresh, offered.plugin);
      if (!source || !existsSync(join(source, '.claude-plugin', 'plugin.json'))) return false;
      rmSync(home, { recursive: true, force: true });
      renameSync(fresh, home);
      return true;
    } catch (error) {
      console.warn(`[jarvis] could not fetch the ${offered.key} plugin:`, (error as Error).message);
      return false;
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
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

const marketplaceFile = z.object({
  plugins: z.array(z.object({ name: z.string(), source: z.unknown() }).passthrough()),
});

export function pluginSource(marketplace: string, plugin: string): string | null {
  let parsed: z.infer<typeof marketplaceFile>;
  try {
    const file = marketplaceFile.safeParse(
      JSON.parse(readFileSync(join(marketplace, '.claude-plugin', 'marketplace.json'), 'utf8')),
    );
    if (!file.success) return null;
    parsed = file.data;
  } catch {
    return null;
  }
  const entry = parsed.plugins.find((each) => each.name === plugin);
  if (!entry || typeof entry.source !== 'string' || isAbsolute(entry.source)) return null;
  const path = normalize(join(marketplace, entry.source));
  const inside = relative(marketplace, path);
  if (inside.startsWith('..') || isAbsolute(inside) || inside.split(sep).includes('..')) return null;
  return path;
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

export const downloadFromGitHub: Download = async (marketplace, into) => {
  if (!MARKETPLACE.test(marketplace)) throw new Error(`not a GitHub repository: ${marketplace}`);
  const response = await fetch(`https://codeload.github.com/${marketplace}/tar.gz/HEAD`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok || !response.body) throw new Error(`GitHub answered ${response.status}`);
  await untar(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), into);
};

export async function untar(stream: Readable, into: string): Promise<void> {
  const tar = spawn('tar', ['-xzf', '-', '-C', into, '--strip-components=1'], {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  tar.stderr.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(0, 500);
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    tar.on('error', reject);
    tar.on('close', resolve);
  });
  const [piped, exit] = await Promise.allSettled([pipeline(stream, tar.stdin), exited]);
  const failures: string[] = [];
  if (exit.status === 'rejected') failures.push(String(exit.reason));
  else if (exit.value !== 0) failures.push(`tar failed (${exit.value}): ${stderr.trim()}`);
  if (piped.status === 'rejected') failures.push(String(piped.reason));
  if (failures.length > 0) throw new Error(failures.join('; '));
}

const changeBody = z
  .object({
    offered: z.array(z.string().max(40)).max(20),
    carried: z.array(z.string().regex(PLUGIN_ID)).max(100),
  })
  .strict();

export function pluginRoutes(plugins: Plugins): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json(plugins.view()));
  app.put('/', async (c) => {
    const body = changeBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad plugins' }, 400);
    const { failed } = await plugins.set(body.data);
    return c.json({ ...plugins.view(), failed });
  });
  return app;
}

const mcpFile = z.record(z.string(), z.unknown());
const serverProgram = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
});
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
export function pluginMcpServers(dir: string, dataFolder: string, runtime?: ScriptRuntime): Record<string, unknown> {
  const read = readPluginServers(dir);
  if (!read) return {};
  const data = join(dataFolder, safeName(read.plugin));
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
    const done = filled(entry) as Record<string, unknown>;
    out[pluginServerName(read.plugin, server)] =
      runtime && done.command === 'node'
        ? {
            ...done,
            command: runtime.command,
            env: { ...(done.env && typeof done.env === 'object' ? done.env : {}), ...runtime.env },
          }
        : done;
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
  return `plugin_${safeName(plugin)}_${safeName(server)}`;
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

// oxlint-disable-next-line jarvish/no-comments
/** Claude Code's way of turning a name into one an MCP server may have. */
function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}
