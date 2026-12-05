// What the settings window (app/Settings.tsx) reads and changes: the MCP servers, plugins and skills the owner
// added to Jarvis (each added, read, changed and removed there), and which tools of a server (one they added, or one a plugin brings) run without asking. The same changes Jarvis's own tools make
// (extensions.ts), and what a server offers (mcp-inspect.ts), but here the owner's own click in the window is the yes, so no card is asked. Only the app
// reaches these routes: app.ts checks the host, the origin and the install token before any of them.
import { Hono } from 'hono';
import { z } from 'zod';

import type { SettingsView } from './events.ts';
import {
  ALL_TOOLS,
  allowTool,
  askAgain,
  type Change,
  checkMcpServer,
  checkPlugin,
  checkSecretHeaders,
  checkSkill,
  type ExtensionsStore,
  keptThrough,
  MAX_SERVERS,
  type McpServerEntry,
  removeMcpServer,
  removePlugin,
  removeSkill,
  replacePlugin,
  samePlace,
  saveMcpServer,
  savePlugin,
  saveSkill,
  SERVER_NAME,
  SKILL_NAME,
  TOOL_NAME,
} from './extensions.ts';
import type { LanguageStore } from './language.ts';
import { type Inspect, inspectServer } from './mcp-inspect.ts';
import { MAX_SECRET_HEADERS, type McpSecrets, mcpSecrets } from './mcp-secrets.ts';
import type { ToolPermissions } from './tool-permissions.ts';
import { wordsFor } from './words/index.ts';

const toolBody = z.object({ tool: TOOL_NAME });
/** The headers kept in the Keychain that a change keeps as they are, by name: the owner left their values empty. */
const keepBody = z.array(z.string().min(1).max(200)).max(MAX_SECRET_HEADERS).optional();
const pluginFrom = z.object({ from: z.string().min(1).max(1000) });
/** A plugin server's name (`plugin_<plugin>_<server>`). */
const PLUGIN_SERVER = z.string().regex(/^plugin_[A-Za-z0-9_-]{1,200}$/);

export interface PluginServerRoutes {
  permissions: ToolPermissions;
  /** The server as the wrapper reaches it to read what it offers, or null when no plugin brings it now. */
  entry(name: string): McpServerEntry | null;
}

/**
 * `language` is where the owner's pick is kept: what a change came to is said in it. `inspect` reads what a server
 * offers (mcp-inspect.ts). `secrets` keeps the header values the owner types here (mcp-secrets.ts). `skillsFolder`
 * is Claude Code's skills folder, to refuse a new skill the name of one the owner placed there themselves.
 */
export function settingsRoutes(
  store: ExtensionsStore,
  language: LanguageStore,
  inspect: Inspect = (entry) => inspectServer(entry),
  plugin?: PluginServerRoutes,
  secrets: McpSecrets = mcpSecrets,
  skillsFolder?: string,
): Hono {
  const app = new Hono();
  const words = () => wordsFor(language.language());
  const answer = (change: Change) => (change.ok ? { message: change.message } : { error: change.message });

  app.get('/', (c) => {
    const { mcpServers, plugins, skills } = store.extensions();
    const settings: SettingsView = {
      mcpServers,
      pluginServers: (plugin?.permissions.servers() ?? [])
        .filter((server) => server.source === 'plugin')
        .map(({ name, label, allowed }) => ({ name, plugin: label, allowed })),
      plugins,
      skills: skills.map(({ name, description }) => ({ name, description })),
    };
    return c.json(settings);
  });

  // The header values typed here (`secrets`) go to the Keychain and are never answered back, logged or kept in the
  // settings: the entry keeps their names only. A new server never takes the name of one already added.
  app.post('/mcp-servers', async (c) => {
    const w = words();
    const body: unknown = await c.req.json().catch(() => null);
    const checked = checkMcpServer(body, w);
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    const typed = checkSecretHeaders(checked, (body as { secrets?: unknown }).secrets, w);
    if (typeof typed === 'string') return c.json({ error: typed }, 400);
    if (store.extensions().mcpServers.some((server) => server.name === checked.name)) {
      return c.json({ error: w.extensions.serverExists(checked.name) }, 409);
    }
    if (store.extensions().mcpServers.length >= MAX_SERVERS) {
      return c.json({ error: w.extensions.serversMax(MAX_SERVERS) }, 409);
    }
    const names = Object.keys(typed);
    let entry: McpServerEntry = checked;
    if (names.length > 0) {
      if (!secrets.available) return c.json({ error: w.extensions.noKeychain }, 501);
      if (!(await secrets.save(checked.name, typed))) return c.json({ error: w.extensions.secretNotKept }, 500);
      entry = { ...checked, secretHeaders: names, secretsAt: Date.now() };
    }
    const change = saveMcpServer(store, entry, w);
    if (!change.ok && names.length > 0) await secrets.remove(checked.name);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  // Changes an added server, its name kept. A header kept in the Keychain whose value the owner left empty (`keep`)
  // keeps its value, read from the Keychain only to be kept again with the new ones, and only while the server stays
  // the same kind at the same origin, so a key never follows it somewhere else. A header typed again replaces its
  // value; one left out lets its value go. The tools that ran without asking keep doing so while the server stays
  // where it was (samePlace).
  app.put('/mcp-servers/:name', async (c) => {
    const w = words();
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badServerName }, 400);
    const before = store.extensions().mcpServers.find((server) => server.name === name.data);
    if (!before) return c.json({ error: w.extensions.noServer(name.data) }, 404);
    const body: unknown = await c.req.json().catch(() => null);
    const checked = checkMcpServer(body, w);
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    if (checked.name !== before.name) return c.json({ error: w.extensions.badServerName }, 400);
    const typed = checkSecretHeaders(checked, (body as { secrets?: unknown }).secrets, w);
    if (typeof typed === 'string') return c.json({ error: typed }, 400);
    const keep = keepBody.safeParse((body as { keep?: unknown }).keep);
    if (!keep.success) return c.json({ error: w.extensions.badSecret }, 400);
    const kept = keep.data ?? [];
    const keychain = before.secretHeaders ?? [];
    if (kept.some((header) => !keychain.includes(header))) return c.json({ error: w.extensions.badSecret }, 400);
    const taken = new Set([...Object.keys(checked.headers ?? {}), ...Object.keys(typed)].map((h) => h.toLowerCase()));
    const twice = kept.find((header) => taken.has(header.toLowerCase()));
    if (twice) return c.json({ error: w.extensions.headerTwice(twice) }, 400);
    if (kept.length > 0 && keptThrough(before, checked).length === 0) {
      return c.json({ error: w.extensions.secretsRetype(kept) }, 400);
    }

    const names = [...kept, ...Object.keys(typed)];
    let entry: McpServerEntry = checked;
    if (names.length > 0) {
      const same = Object.keys(typed).length === 0 && kept.length === keychain.length;
      if (same) entry = { ...checked, secretHeaders: names, secretsAt: before.secretsAt ?? 0 };
      else {
        if (!secrets.available) return c.json({ error: w.extensions.noKeychain }, 501);
        const values: Record<string, string> = { ...typed };
        if (kept.length > 0) {
          const now = await secrets.read(name.data);
          for (const header of kept) {
            const value = now?.[header];
            if (value === undefined) return c.json({ error: w.extensions.secretsRetype([header]) }, 409);
            values[header] = value;
          }
        }
        if (!(await secrets.save(name.data, values))) return c.json({ error: w.extensions.secretNotKept }, 500);
        entry = { ...checked, secretHeaders: names, secretsAt: Date.now() };
      }
    }
    if (before.allowed?.length && samePlace(before, checked)) entry = { ...entry, allowed: before.allowed };
    const change = saveMcpServer(store, entry, w);
    if (change.ok && names.length === 0 && keychain.length > 0) await secrets.remove(name.data);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  // What the server offers, read now for its page: its tools and resources, or why it could not be reached.
  app.get('/mcp-servers/:name/inside', async (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: words().extensions.badServerName }, 400);
    const entry = store.extensions().mcpServers.find((server) => server.name === name.data);
    if (!entry) return c.json({ error: words().extensions.badServerName }, 404);
    try {
      return c.json(await inspect(entry));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ unreachable: message.length > 160 ? `${message.slice(0, 159)}…` : message }, 502);
    }
  });

  app.delete('/mcp-servers/:name', async (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: words().extensions.badServerName }, 400);
    const change = removeMcpServer(store, name.data, words());
    if (change.ok) await secrets.remove(name.data);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  // A tool of the server, or `*` for all of them, runs without asking from the next message on.
  app.post('/mcp-servers/:name/allowed', async (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    const body = toolBody.safeParse(await c.req.json().catch(() => null));
    if (!name.success || !body.success) return c.json({ error: words().extensions.needTool }, 400);
    const change = allowTool(store, name.data, body.data.tool, words());
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  // Asks again before the tool (or, with `*`, the "all tools" setting) runs.
  app.delete('/mcp-servers/:name/allowed/:tool', (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    const tool = TOOL_NAME.safeParse(c.req.param('tool'));
    if (!name.success || !tool.success) return c.json({ error: words().extensions.badToolName }, 400);
    const change = askAgain(store, name.data, words(), tool.data);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  // A plugin's server: what it offers, and which of its tools run without asking. It is the plugin's to remove.
  app.get('/plugin-servers/:name/inside', async (c) => {
    const name = PLUGIN_SERVER.safeParse(c.req.param('name'));
    const entry = name.success ? plugin?.entry(name.data) : null;
    if (!entry) return c.json({ error: words().extensions.badServerName }, 404);
    try {
      return c.json(await inspect(entry));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ unreachable: message.length > 160 ? `${message.slice(0, 159)}…` : message }, 502);
    }
  });

  app.post('/plugin-servers/:name/allowed', async (c) => {
    const name = PLUGIN_SERVER.safeParse(c.req.param('name'));
    const body = toolBody.safeParse(await c.req.json().catch(() => null));
    if (!name.success || !body.success || !plugin) return c.json({ error: words().extensions.needTool }, 400);
    return plugin.permissions.allow(name.data, body.data.tool)
      ? c.json({ message: words().extensions.allowedNow(name.data, toolWords(body.data.tool)) })
      : c.json({ error: words().extensions.noServer(name.data) }, 404);
  });

  app.delete('/plugin-servers/:name/allowed/:tool', (c) => {
    const name = PLUGIN_SERVER.safeParse(c.req.param('name'));
    const tool = TOOL_NAME.safeParse(c.req.param('tool'));
    if (!name.success || !tool.success || !plugin) return c.json({ error: words().extensions.badToolName }, 400);
    return plugin.permissions.askAgain(name.data, tool.data)
      ? c.json({ message: words().extensions.asksNow(name.data, toolWords(tool.data)) })
      : c.json({ error: words().extensions.noServer(name.data) }, 404);
  });
  const toolWords = (tool: string) =>
    tool === ALL_TOOLS ? words().extensions.allTools : words().extensions.tool(tool);

  app.post('/plugins', async (c) => {
    const checked = checkPlugin(await c.req.json().catch(() => null), words());
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    const change = savePlugin(store, checked.path, words());
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  // The plugin moved to another folder: the new one is checked as one being added, and takes the old one's place.
  app.put('/plugins', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const from = pluginFrom.safeParse(body);
    if (!from.success) return c.json({ error: words().extensions.needPlugin }, 400);
    const checked = checkPlugin(body, words());
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    const change = replacePlugin(store, from.data.from, checked.path, words());
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  app.delete('/plugins', (c) => {
    const checked = z.string().min(1).max(1000).safeParse(c.req.query('path'));
    if (!checked.success) return c.json({ error: words().extensions.needPlugin }, 400);
    const change = removePlugin(store, checked.data, words());
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  // A skill whole, its body too, for its page.
  app.get('/skills/:name', (c) => {
    const name = SKILL_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: words().extensions.badSkillName }, 400);
    const skill = store.extensions().skills.find((each) => each.name === name.data);
    return skill ? c.json(skill) : c.json({ error: words().extensions.noSkill(name.data) }, 404);
  });

  app.post('/skills', async (c) => {
    const checked = checkSkill(await c.req.json().catch(() => null), words());
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    const change = saveSkill(store, checked, words(), 'add', skillsFolder);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  // Rewrites a skill, its name kept.
  app.put('/skills/:name', async (c) => {
    const name = SKILL_NAME.safeParse(c.req.param('name'));
    const checked = checkSkill(await c.req.json().catch(() => null), words());
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    if (!name.success || checked.name !== name.data) return c.json({ error: words().extensions.badSkillName }, 400);
    const change = saveSkill(store, checked, words(), 'change');
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  app.delete('/skills/:name', (c) => {
    const name = SKILL_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: words().extensions.badSkillName }, 400);
    const change = removeSkill(store, name.data, words());
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  return app;
}
