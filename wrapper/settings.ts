import { Hono } from 'hono';
import { z } from 'zod';

import type { SettingsView } from './events.ts';
import {
  ALL_TOOLS,
  allowTool,
  askAgain,
  carrySignIn,
  type Change,
  checkMcpServer,
  checkPlugin,
  checkSkill,
  type ExtensionsStore,
  keepsSignIn,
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
} from './extensions.ts';
import type { LanguageStore } from './language.ts';
import { type Inspect, inspectServer } from './mcp-inspect.ts';
import { isSignInNeeded, type McpOAuth } from './mcp-oauth.ts';
import { type McpSecrets, mcpSecrets } from './mcp-secrets.ts';
import { PLUGIN_SERVER_NAME } from './plugins.ts';
import type { ToolPermissions } from './tool-permissions.ts';
import {
  dropVariable,
  isVariableValue,
  keepVariable,
  VARIABLE_NAME,
  type VariableSecrets,
  variableSecrets,
} from './variables.ts';
import { wordsFor } from './words/index.ts';

const toolBody = z.object({ tool: TOOL_NAME });
const pluginFrom = z.object({ from: z.string().min(1).max(1000) });
const PLUGIN_SERVER = z.string().regex(PLUGIN_SERVER_NAME);

export interface PluginServerRoutes {
  permissions: ToolPermissions;
  entry(name: string): McpServerEntry | null;
}

export function settingsRoutes(
  store: ExtensionsStore,
  language: LanguageStore,
  inspect: Inspect = (entry) => inspectServer(entry),
  plugin?: PluginServerRoutes,
  secrets: McpSecrets = mcpSecrets,
  skillsFolder?: string,
  variables: VariableSecrets = variableSecrets,
  oauth?: McpOAuth,
): Hono {
  const app = new Hono();
  const words = () => wordsFor(language.language());
  const answer = (change: Change) => (change.ok ? { message: change.message } : { error: change.message });

  app.get('/', (c) => {
    const { mcpServers, plugins, skills, variables = [] } = store.extensions();
    const settings: SettingsView = {
      mcpServers: mcpServers.map((entry) => {
        const signIn = oauth?.state(entry) ?? null;
        return signIn ? { ...entry, signIn } : entry;
      }),
      variables,
      pluginServers: (plugin?.permissions.servers() ?? [])
        .filter((server) => server.source === 'plugin')
        .map(({ name, label, allowed }) => ({ name, plugin: label, allowed })),
      plugins,
      skills: skills.map(({ name, description }) => ({ name, description })),
    };
    return c.json(settings);
  });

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
    entry = carrySignIn(before, entry);
    if (!keepsSignIn(before, entry) && oauth && !(await oauth.forget(name.data))) {
      return c.json({ error: w.oauth.notMoved }, 500);
    }
    const change = saveMcpServer(store, entry, w);
    if (change.ok && kept.length === 0 && before.secretHeaders?.length) await secrets.remove(name.data);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  app.put('/variables/:name', async (c) => {
    const w = words();
    const name = VARIABLE_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badVariableName }, 400);
    const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
    if (!isVariableValue(body?.value)) return c.json({ error: w.extensions.badVariableValue }, 400);
    if (!variables.available) return c.json({ error: w.extensions.noKeychain }, 501);
    const change = await keepVariable(store, variables, name.data, body.value, w);
    if (change.ok) return c.json({ message: change.message });
    return c.json({ error: change.message }, change.message === w.extensions.variableNotKept ? 500 : 409);
  });

  app.delete('/variables/:name', async (c) => {
    const w = words();
    const name = VARIABLE_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badVariableName }, 400);
    const change = await dropVariable(store, variables, name.data, w);
    if (change.ok) return c.json({ message: change.message });
    const status = change.missing ? 404 : change.message === w.extensions.variableNotLetGo ? 500 : 409;
    return c.json({ error: change.message }, status);
  });

  app.get('/mcp-servers/:name/inside', async (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: words().extensions.badServerName }, 400);
    const entry = store.extensions().mcpServers.find((server) => server.name === name.data);
    if (!entry) return c.json({ error: words().extensions.badServerName }, 404);
    try {
      return c.json(await inspect(entry));
    } catch (error) {
      if (isSignInNeeded(error) || oauth?.needsSignIn(entry)) return c.json({ signIn: 'needed' });
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ unreachable: message.length > 160 ? `${message.slice(0, 159)}…` : message }, 502);
    }
  });

  app.delete('/mcp-servers/:name', async (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: words().extensions.badServerName }, 400);
    if (!store.extensions().mcpServers.some((server) => server.name === name.data)) {
      return c.json({ error: words().extensions.noServer(name.data) }, 404);
    }
    if (oauth && !(await oauth.forget(name.data))) return c.json({ error: words().oauth.notSignedOut }, 500);
    const change = removeMcpServer(store, name.data, words());
    if (change.ok) await secrets.remove(name.data);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  app.post('/mcp-servers/:name/sign-in', async (c) => {
    const w = words();
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badServerName }, 400);
    const entry = store.extensions().mcpServers.find((server) => server.name === name.data);
    if (!entry) return c.json({ error: w.extensions.noServer(name.data) }, 404);
    if (!oauth) return c.json({ error: w.oauth.refused['no-oauth'] }, 501);
    const found = await oauth.signIn(entry);
    if ('refused' in found) return c.json({ error: w.oauth.refused[found.refused] }, 409);
    return c.json({ authorizationHost: found.authorizationHost }, 202);
  });

  app.delete('/mcp-servers/:name/sign-in', async (c) => {
    const w = words();
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: w.extensions.badServerName }, 400);
    const entry = store.extensions().mcpServers.find((server) => server.name === name.data);
    if (!entry) return c.json({ error: w.extensions.noServer(name.data) }, 404);
    if (!(await oauth?.signOut(entry.name))) return c.json({ error: w.oauth.notSignedOut }, 409);
    return c.json({ message: w.oauth.signedOut(entry.name) });
  });

  app.post('/mcp-servers/:name/allowed', async (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    const body = toolBody.safeParse(await c.req.json().catch(() => null));
    if (!name.success || !body.success) return c.json({ error: words().extensions.needTool }, 400);
    const change = allowTool(store, name.data, body.data.tool, words());
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  app.delete('/mcp-servers/:name/allowed/:tool', (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    const tool = TOOL_NAME.safeParse(c.req.param('tool'));
    if (!name.success || !tool.success) return c.json({ error: words().extensions.badToolName }, 400);
    const change = askAgain(store, name.data, words(), tool.data);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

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
