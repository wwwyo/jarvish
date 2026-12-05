// What the settings window (app/Settings.tsx) reads and changes: the MCP servers, plugins and skills the owner
// added to Jarvis and the variables for those servers (each added, read, changed and removed there), and which tools of a server (one they added, or one a plugin brings) run without asking. The same changes Jarvis's own tools make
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
  checkSkill,
  type ExtensionsStore,
  keptInUrl,
  keptThrough,
  MAX_SERVERS,
  type McpServerEntry,
  oldAndKept,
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
  variablesOf,
} from './extensions.ts';
import type { LanguageStore } from './language.ts';
import { type Inspect, inspectServer } from './mcp-inspect.ts';
import { type McpSecrets, mcpSecrets } from './mcp-secrets.ts';
import type { ToolPermissions } from './tool-permissions.ts';
import { isVariableValue, MAX_VARIABLES, VARIABLE_NAME, type VariableSecrets, variableSecrets } from './variables.ts';
import { wordsFor } from './words/index.ts';

const toolBody = z.object({ tool: TOOL_NAME });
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
 * offers (mcp-inspect.ts). `secrets` holds header values from before variables (mcp-secrets.ts), let go with their
 * server. `skillsFolder` is Claude Code's skills folder, to refuse a new skill the name of one the owner placed there
 * themselves. `variables` keeps the variables' values (variables.ts).
 */
export function settingsRoutes(
  store: ExtensionsStore,
  language: LanguageStore,
  inspect: Inspect = (entry) => inspectServer(entry),
  plugin?: PluginServerRoutes,
  secrets: McpSecrets = mcpSecrets,
  skillsFolder?: string,
  variables: VariableSecrets = variableSecrets,
): Hono {
  const app = new Hono();
  const words = () => wordsFor(language.language());
  const answer = (change: Change) => (change.ok ? { message: change.message } : { error: change.message });

  app.get('/', (c) => {
    const { mcpServers, plugins, skills, variables = [] } = store.extensions();
    const settings: SettingsView = {
      mcpServers,
      variables,
      pluginServers: (plugin?.permissions.servers() ?? [])
        .filter((server) => server.source === 'plugin')
        .map(({ name, label, allowed }) => ({ name, plugin: label, allowed })),
      plugins,
      skills: skills.map(({ name, description }) => ({ name, description })),
    };
    return c.json(settings);
  });

  // A server's header values are kept as they are; a key is kept in a variable (below) and named as ${NAME}. A new
  // server never takes the name of one already added.
  app.post('/mcp-servers', async (c) => {
    const w = words();
    const checked = checkMcpServer(await c.req.json().catch(() => null), w);
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    const { mcpServers, variables = [] } = store.extensions();
    const inUrl = keptInUrl(checked, variables);
    if (inUrl.length > 0) return c.json({ error: w.extensions.keptInUrl(inUrl) }, 400);
    if (mcpServers.some((server) => server.name === checked.name)) {
      return c.json({ error: w.extensions.serverExists(checked.name) }, 409);
    }
    if (mcpServers.length >= MAX_SERVERS) return c.json({ error: w.extensions.serversMax(MAX_SERVERS) }, 409);
    const change = saveMcpServer(store, checked, w);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  // Changes an added server, its name kept. The tools that ran without asking keep doing so while the server stays
  // where it was (samePlace). Header values from before variables (kept in the Keychain by the server's name, which
  // the wrapper moves into variables when it starts) stay as Jarvis's own tool keeps them (keptThrough).
  app.put('/mcp-servers/:name', async (c) => {
    const w = words();
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badServerName }, 400);
    const { mcpServers, variables = [] } = store.extensions();
    const before = mcpServers.find((server) => server.name === name.data);
    if (!before) return c.json({ error: w.extensions.noServer(name.data) }, 404);
    const checked = checkMcpServer(await c.req.json().catch(() => null), w);
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    if (checked.name !== before.name) return c.json({ error: w.extensions.badServerName }, 400);
    const inUrl = keptInUrl(checked, variables);
    if (inUrl.length > 0) return c.json({ error: w.extensions.keptInUrl(inUrl) }, 400);
    const kept = keptThrough(before, checked);
    let entry: McpServerEntry =
      kept.length > 0 ? { ...checked, secretHeaders: kept, secretsAt: before.secretsAt ?? 0 } : checked;
    if (oldAndKept(entry, variables)) return c.json({ error: w.extensions.oldHeaders(entry.name) }, 409);
    if (before.allowed?.length && samePlace(before, checked)) entry = { ...entry, allowed: before.allowed };
    const change = saveMcpServer(store, entry, w);
    if (change.ok && kept.length === 0 && before.secretHeaders?.length) await secrets.remove(name.data);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  // The variables the owner keeps for the servers: the value goes to the Keychain (variables.ts) and is never
  // answered back; the settings keep the name and when it was set, so the servers start again with the new one.
  app.put('/variables/:name', async (c) => {
    const w = words();
    const name = VARIABLE_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badVariableName }, 400);
    const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
    if (!isVariableValue(body?.value)) return c.json({ error: w.extensions.badVariableValue }, 400);
    const kept = store.extensions().variables ?? [];
    if (!kept.some((each) => each.name === name.data) && kept.length >= MAX_VARIABLES) {
      return c.json({ error: w.extensions.variablesMax(MAX_VARIABLES) }, 409);
    }
    if (!variables.available) return c.json({ error: w.extensions.noKeychain }, 501);
    if (!(await variables.save(name.data, body.value))) return c.json({ error: w.extensions.variableNotKept }, 500);
    store.setVariable({ name: name.data, setAt: Date.now() });
    return c.json({ message: w.extensions.variableSaved(name.data) });
  });

  // A variable a server still names stays, so no server is left with an empty key.
  app.delete('/variables/:name', async (c) => {
    const w = words();
    const name = VARIABLE_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badVariableName }, 400);
    const { mcpServers, variables: kept = [] } = store.extensions();
    if (!kept.some((each) => each.name === name.data))
      return c.json({ error: w.extensions.noVariable(name.data) }, 404);
    const users = mcpServers.filter((entry) => variablesOf(entry).includes(name.data)).map((entry) => entry.name);
    if (users.length > 0) return c.json({ error: w.extensions.variableInUse(name.data, users) }, 409);
    if (!(await variables.remove(name.data))) return c.json({ error: w.extensions.variableNotLetGo }, 500);
    store.removeVariable(name.data);
    return c.json({ message: w.extensions.variableRemoved(name.data) });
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
