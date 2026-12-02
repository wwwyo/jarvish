// What the settings window (app/Settings.tsx) reads and changes: the MCP servers, plugins and skills the owner
// added to Jarvis, and which tools of a server run without asking. The same changes Jarvis's own tools make
// (extensions.ts), but here the owner's own click in the window is the yes, so no card is asked. Only the app
// reaches these routes: app.ts checks the host, the origin and the install token before any of them.
import { Hono } from 'hono';
import * as v from 'valibot';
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
  SERVER_NAME,
  SKILL_NAME,
  saveMcpServer,
  savePlugin,
  TOOL_NAME,
} from './extensions.ts';

const toolBody = v.object({ tool: TOOL_NAME });

export function settingsRoutes(store: ExtensionsStore): Hono {
  const app = new Hono();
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
    const entry = checkMcpServer(await c.req.json().catch(() => null));
    if (typeof entry === 'string') return c.json({ error: entry }, 400);
    const change = saveMcpServer(store, entry);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  app.delete('/mcp-servers/:name', (c) => {
    const name = v.safeParse(SERVER_NAME, c.req.param('name'));
    if (!name.success) return c.json({ error: 'サーバーの名前が正しくありません。' }, 400);
    const change = removeMcpServer(store, name.output);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  // A tool of the server, or `*` for all of them, runs without asking from the next message on.
  app.post('/mcp-servers/:name/allowed', async (c) => {
    const name = v.safeParse(SERVER_NAME, c.req.param('name'));
    const body = v.safeParse(toolBody, await c.req.json().catch(() => null));
    if (!name.success || !body.success) return c.json({ error: '道具の名前（すべてなら *）を渡してください。' }, 400);
    const change = allowTool(store, name.output, body.output.tool);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  // Asks again before the tool (or, with `*`, the "all tools" setting) runs.
  app.delete('/mcp-servers/:name/allowed/:tool', (c) => {
    const name = v.safeParse(SERVER_NAME, c.req.param('name'));
    const tool = v.safeParse(TOOL_NAME, c.req.param('tool'));
    if (!name.success || !tool.success) return c.json({ error: '道具の名前が正しくありません。' }, 400);
    const change = askAgain(store, name.output, tool.output);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  app.post('/plugins', async (c) => {
    const checked = checkPlugin(await c.req.json().catch(() => null));
    if (typeof checked === 'string') return c.json({ error: checked }, 400);
    const change = savePlugin(store, checked.path);
    return c.json(answer(change), change.ok ? 200 : 409);
  });

  app.delete('/plugins', (c) => {
    const checked = v.safeParse(v.pipe(v.string(), v.minLength(1), v.maxLength(1000)), c.req.query('path'));
    if (!checked.success) return c.json({ error: '外すプラグインのフォルダを渡してください。' }, 400);
    const change = removePlugin(store, checked.output);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  app.delete('/skills/:name', (c) => {
    const name = v.safeParse(SKILL_NAME, c.req.param('name'));
    if (!name.success) return c.json({ error: 'スキルの名前が正しくありません。' }, 400);
    const change = removeSkill(store, name.output);
    return c.json(answer(change), change.ok ? 200 : 404);
  });

  return app;
}
