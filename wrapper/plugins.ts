// The Claude Code plugins Jarvis's Claude Code starts with, picked in the first-run steps and the settings
// window's Agent section: the ones Jarvis offers (memory, checked by default), fetched into Jarvis's own data
// folder, and the ones the owner's own Claude Code already has, carried over only when the owner ticks them (off by
// default), so they need not be installed again. Carrying one over only reads the owner's Claude Code (where it
// keeps its installed plugins); nothing there is written or changed, and Jarvis's Claude Code still loads only the
// folders named here (--plugin-dir). The owner's click in those windows is the yes, so nothing is asked on the card.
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

/** A plugin Jarvis offers: where it is installed from, a GitHub repository that is a Claude Code marketplace. */
export interface OfferedPlugin {
  /** What the app calls it (its words and mark are the app's). */
  key: string;
  /** The plugin's name in the marketplace. */
  plugin: string;
  /** The marketplace, as `owner/repo` on GitHub. */
  marketplace: string;
  /** Checked when the owner has not chosen yet. */
  byDefault: boolean;
  /**
   * Its MCP servers' tools run without a card until the owner says otherwise (tool-permissions.ts): only for a
   * plugin whose tools read and keep, never send or delete anything outside it.
   */
  withoutAsking?: boolean;
}

/** The key of the memory, whose raw log Jarvis also writes (memory-log.ts). */
const MEMORY_KEY = 'memory';

/** What Jarvis offers. Only where each is installed from is kept here, nothing of what it does. */
export const OFFERED_PLUGINS: readonly OfferedPlugin[] = [
  { key: 'memory', plugin: 'memory', marketplace: 'wwwyo/memory', byDefault: true, withoutAsking: true },
];

/** A plugin the owner's own Claude Code has installed, which they can carry over. */
export interface OwnedPlugin {
  /** `name@marketplace`, as Claude Code names it. */
  id: string;
  name: string;
  marketplace: string;
  version?: string;
  description?: string;
  /** The folder Claude Code installed it in. */
  path: string;
}

/** What the app shows and changes. */
export interface PluginsView {
  /** The harness the wrapper runs; plugins are Claude Code's own. */
  harness: string;
  /** False until the owner has chosen, so the app shows what is checked by default. */
  chosen: boolean;
  /** on: kept as on (none before the owner chose); byDefault: checked in the first-run steps until they choose. */
  offered: {
    key: string;
    plugin: string;
    marketplace: string;
    /** From the fetched plugin's plugin.json, once fetched. */
    version?: string;
    /** Its tools run without a card until the owner sets them (tool-permissions.ts). */
    withoutAsking: boolean;
    on: boolean;
    byDefault: boolean;
    installed: boolean;
  }[];
  /** The owner's own Claude Code's plugins, and whether each is carried over. */
  owned: { id: string; name: string; marketplace: string; version?: string; description?: string; on: boolean }[];
}

export interface PluginsChange {
  /** The offered plugins to turn on, by key; the others go off. */
  offered: string[];
  /** The owner's plugins to carry over, by id; the others are not. */
  carried: string[];
}

/** Fetches a marketplace from GitHub into an empty folder (its files at the folder's top). */
export type Download = (marketplace: string, into: string) => Promise<void>;

const OFFERED_KEY = 'plugins-offered';
const CARRIED_KEY = 'plugins-carried';
const MAX_CARRIED = 30;
const PLUGIN_ID = /^[A-Za-z0-9._-]{1,100}@[A-Za-z0-9._-]{1,100}$/;
const MARKETPLACE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * Where Claude Code keeps its installed plugins: CLAUDE_CODE_PLUGIN_CACHE_DIR, or plugins/ in its own folder
 * (CLAUDE_CONFIG_DIR, or ~/.claude). Jarvis's Claude Code shares that folder with the owner's.
 */
export function claudePluginsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins');
}

export interface PluginsOptions {
  store: SettingStore;
  /** Where the offered plugins are fetched to (inside the wrapper's data folder). */
  folder: string;
  /**
   * The folder for the plugins' own data (CLAUDE_PLUGIN_DATA), as the harness gives it to their servers:
   * plugin-data beside `folder` unless given.
   */
  pluginData?: string;
  /** Where the owner's Claude Code keeps its installed plugins (read only). */
  claudePluginsDir: string;
  harness: string;
  download?: Download;
}

export class Plugins {
  readonly #options: PluginsOptions;
  readonly #download: Download;
  /** One install at a time, so two clicks never fetch into the same folder. */
  #installing: Promise<unknown> = Promise.resolve();

  constructor(options: PluginsOptions) {
    this.#options = options;
    this.#download = options.download ?? downloadFromGitHub;
  }

  /** The offered plugins turned on, by key. Before the owner chose, none: nothing is fetched or loaded unasked. */
  #offeredOn(): string[] {
    return readList(this.#options.store.setting(OFFERED_KEY)) ?? [];
  }

  #carried(): string[] {
    return readList(this.#options.store.setting(CARRIED_KEY)) ?? [];
  }

  #chosen(): boolean {
    return this.#options.store.setting(OFFERED_KEY) !== null;
  }

  /** Where an offered plugin is fetched to. */
  #home(offered: OfferedPlugin): string {
    return join(this.#options.folder, offered.key);
  }

  /** The folder of an offered plugin once fetched (with its .claude-plugin/plugin.json), or null. */
  installedPath(offered: OfferedPlugin): string | null {
    const home = this.#home(offered);
    const source = pluginSource(home, offered.plugin);
    return source && existsSync(join(source, '.claude-plugin', 'plugin.json')) ? source : null;
  }

  /** The owner's own Claude Code's installed plugins, read afresh. */
  owned(): OwnedPlugin[] {
    if (this.#options.harness !== 'claude-code') return [];
    return ownedPlugins(this.#options.claudePluginsDir);
  }

  /**
   * The folders Jarvis's Claude Code starts with: the offered plugins that are on and fetched, and the owner's
   * plugins carried over that are still installed (where Claude Code keeps them now, so an update follows). A
   * plugin of the same name as an offered one that is on is not carried twice.
   */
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

  /** The folders of the offered plugins that are on and fetched whose tools run without a card by default. */
  quietDirs(): string[] {
    const on = new Set(this.#offeredOn());
    return OFFERED_PLUGINS.filter((offered) => offered.withoutAsking && on.has(offered.key))
      .map((offered) => this.installedPath(offered))
      .filter((path): path is string => path !== null);
  }

  /** The folders of the plugins Jarvis offers that are on and fetched: their `node` runs on Jarvis's own runtime. */
  ownDirs(): string[] {
    const on = new Set(this.#offeredOn());
    return OFFERED_PLUGINS.filter((offered) => on.has(offered.key))
      .map((offered) => this.installedPath(offered))
      .filter((path): path is string => path !== null);
  }

  /**
   * How to append to the memory's raw log (`memory log`, memory-log.ts) while the memory plugin is on and fetched:
   * the plugin's own server program, run as its MCP server is, with `log`. Null otherwise, so nothing is kept.
   */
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

  /** True while the wrapper keeps the talk in the memory's raw log itself, so the plugin's hooks are told not to. */
  keepsMemoryLog(): boolean {
    return this.memoryLogProgram() !== null;
  }

  view(): PluginsView {
    const chosen = this.#chosen();
    // What loads, never the defaults: those are only the first-run steps' draft until the owner goes on.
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
      // One Jarvis offers is picked above, not carried over.
      owned: this.owned()
        .filter((plugin) => !offeredNames.has(plugin.name))
        .map(({ path: _path, ...plugin }) => ({ ...plugin, on: carried.has(plugin.id) })),
    };
  }

  /**
   * Keeps the owner's picks and fetches the offered plugins turned on that are not fetched yet. The picks are kept
   * even when a fetch fails, so it is tried again at the next start of the picks (or a click). Answers which
   * offered plugins could not be fetched.
   */
  async set(change: PluginsChange): Promise<{ failed: string[] }> {
    const offered = change.offered.filter((key) => OFFERED_PLUGINS.some((p) => p.key === key));
    const owned = new Set(this.owned().map((plugin) => plugin.id));
    const carried = [...new Set(change.carried)].filter((id) => owned.has(id)).slice(0, MAX_CARRIED);
    this.#options.store.setSetting(OFFERED_KEY, JSON.stringify([...new Set(offered)]));
    this.#options.store.setSetting(CARRIED_KEY, JSON.stringify(carried));
    return { failed: await this.installMissing() };
  }

  /** Fetches each offered plugin that is on and not fetched yet; answers the keys that failed. */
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

  /** Fetches into a fresh folder beside the plugin's, and only moves it in once it holds the plugin. */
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

/**
 * The folder of a plugin inside a fetched marketplace, from its .claude-plugin/marketplace.json. Only a plugin
 * kept in the marketplace itself (a relative `source`) is taken, and never a path that leads out of it.
 */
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

/**
 * The plugins the owner's Claude Code has installed for every folder (not those installed for one project only),
 * from installed_plugins.json in its plugins folder; only those still on disk. Read only.
 */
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

/**
 * Fetches the default branch of a GitHub repository as a tarball and unpacks it with the Mac's own tar (no git
 * needed), dropping the tarball's top folder. tar keeps every file inside the folder.
 */
export const downloadFromGitHub: Download = async (marketplace, into) => {
  if (!MARKETPLACE.test(marketplace)) throw new Error(`not a GitHub repository: ${marketplace}`);
  const response = await fetch(`https://codeload.github.com/${marketplace}/tar.gz/HEAD`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok || !response.body) throw new Error(`GitHub answered ${response.status}`);
  await untar(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), into);
};

/** Unpacks a .tar.gz stream into the folder, without its top folder. */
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
  // Both watched from the start, so tar failing to start never goes unhandled, and its own message is kept.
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

/** The plugin routes, under /setup/plugins. app.ts checks the Host, the Origin and the install token first. */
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
/** A server run as a program, as the memory's is. */
const serverProgram = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
});
/** The variables Claude Code fills in for a plugin, written here to fill them in the same way. */
const PLUGIN_ROOT = ['$', '{CLAUDE_PLUGIN_ROOT}'].join('');
const PLUGIN_DATA = ['$', '{CLAUDE_PLUGIN_DATA}'].join('');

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
    // A plugin of Jarvis's own runs its `node` on Jarvis's runtime (bundled.ts), so the Mac needs no Node for it.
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

/** A plugin's MCP server as Jarvis's Claude Code names it, and the plugin it comes with. */
export interface PluginServer {
  /** `plugin_<plugin>_<server>`. */
  name: string;
  /** The plugin's own name (plugin.json). */
  plugin: string;
  /** The plugin's folder. */
  dir: string;
}

/** The MCP servers a plugin folder brings, by the names Jarvis's Claude Code gives them. Only reads. */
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

/** A plugin's name and its MCP servers as declared, nothing filled in yet. */
function readPluginServers(dir: string): { plugin: string; servers: Record<string, object> } | null {
  const about = readPluginJson(dir);
  const name = typeof about?.name === 'string' ? about.name : null;
  if (!name) return null;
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

/** The servers in an MCP file's contents: under `mcpServers`, or the whole object. */
function serversIn(content: unknown): Record<string, unknown> {
  const file = mcpFile.safeParse(content);
  if (!file.success) return {};
  const servers = mcpFile.safeParse(file.data.mcpServers ?? file.data);
  return servers.success ? servers.data : {};
}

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
