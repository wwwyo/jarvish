// What the settings window (app/Settings.tsx) reads and changes: the MCP servers, plugins and skills the owner
// added to Jarvis, and which tools of a server run without asking. The same changes Jarvis's own tools make
// (extensions.ts), but here the owner's own click in the window is the yes, so no card is asked. Only the app
// reaches these routes: app.ts checks the host, the origin and the install token before any of them.
import { Hono } from 'hono';
import { z } from 'zod';

import type { SettingsView } from './events.ts';
import {
  allowTool,
  askAgain,
  type Change,
  checkMcpServer,
  checkPlugin,
  type ExtensionsStore,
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
import { wordsFor } from './words/index.ts';

const toolBody = z.object({ tool: TOOL_NAME });

/** `language` is where the owner's pick is kept: what a change came to is said in it. */
export function settingsRoutes(store: ExtensionsStore, language: LanguageStore): Hono {
  const app = new Hono();
  const words = () => wordsFor(language.language());
  const answer = (change: Change) => (change.ok ? { message: change.message } : { error: change.message });

  app.get('/', (c) => {
    const { mcpServers, plugins, skills } = store.extensions();
    const settings: SettingsView = {
      mcpServers,
      plugins,
      skills: skills.map(({ name, description }) => ({ name, description })),
    };
    return c.json(settings);
  });

  app.post('/mcp-servers', async (c) => {
    const entry = checkMcpServer(await c.req.json().catch(() => null), words());
    if (typeof entry === 'string') return c.json({ error: entry }, 400);
    const change = saveMcpServer(store, entry, words());
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  app.delete('/mcp-servers/:name', (c) => {
    const name = SERVER_NAME.safeParse(c.req.param('name'));
    if (!name.success) return c.json({ error: words().extensions.badServerName }, 400);
    const change = removeMcpServer(store, name.data, words());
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
