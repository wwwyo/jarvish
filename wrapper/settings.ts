// What the settings window (app/Settings.tsx) reads and changes: the MCP servers, plugins and skills the owner
// added to Jarvis, and which tools of a server (one they added, or one a plugin brings) run without asking. The same changes Jarvis's own tools make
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
  type ExtensionsStore,
  MAX_SERVERS,
  type McpServerEntry,
  removeMcpServer,
  removePlugin,
  removeSkill,
  saveMcpServer,
  savePlugin,
  SERVER_NAME,
  SKILL_NAME,
  TOOL_NAME,
} from './extensions.ts';
import type { LanguageStore } from './language.ts';
import { type Inspect, inspectServer } from './mcp-inspect.ts';
import { type McpSecrets, mcpSecrets } from './mcp-secrets.ts';
import type { ToolPermissions } from './tool-permissions.ts';
import { wordsFor } from './words/index.ts';

const toolBody = z.object({ tool: TOOL_NAME });
/** A plugin server's name (`plugin_<plugin>_<server>`). */
const PLUGIN_SERVER = z.string().regex(/^plugin_[A-Za-z0-9_-]{1,200}$/);

export interface PluginServerRoutes {
  permissions: ToolPermissions;
  /** The server as the wrapper reaches it to read what it offers, or null when no plugin brings it now. */
  entry(name: string): McpServerEntry | null;
}

/**
 * `language` is where the owner's pick is kept: what a change came to is said in it. `inspect` reads what a server
 * offers (mcp-inspect.ts). `secrets` keeps the header values the owner types here (mcp-secrets.ts).
 */
export function settingsRoutes(
  store: ExtensionsStore,
  language: LanguageStore,
  inspect: Inspect = (entry) => inspectServer(entry),
  plugin?: PluginServerRoutes,
  secrets: McpSecrets = mcpSecrets,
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
  // settings: the entry keeps their names only. The same name typed again replaces the server and its values.
  app.post('/mcp-servers', async (c) => {
    const w = words();
    const body: unknown = await c.req.json().catch(() => null);
    const checked = checkMcpServer(body, w);
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    const typed = checkSecretHeaders(checked, (body as { secrets?: unknown }).secrets, w);
    if (typeof typed === 'string') return c.json({ error: typed }, 400);
    const before = store.extensions().mcpServers.find((server) => server.name === checked.name);
    if (!before && store.extensions().mcpServers.length >= MAX_SERVERS) {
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
    if (change.ok && names.length === 0 && before?.secretHeaders?.length) await secrets.remove(checked.name);
    if (!change.ok && names.length > 0 && !before) await secrets.remove(checked.name);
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

  app.delete('/plugins', (c) => {
    const checked = z.string().min(1).max(1000).safeParse(c.req.query('path'));
    if (!checked.success) return c.json({ error: words().extensions.needPlugin }, 400);
    const change = removePlugin(store, checked.data, words());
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
