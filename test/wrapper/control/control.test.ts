import { describe, expect, it } from 'vitest';

import { ALLOW, ALWAYS, DENY } from '../../../wrapper/answers.ts';
import {
  Control,
  FORBIDDEN,
  JARVIS_PREFIX,
  NOT_ALLOWED,
  NOT_REACHABLE,
  type Rule,
} from '../../../wrapper/control/control.ts';
import { DEFAULT_POLICY, type Policy } from '../../../wrapper/control/policy.ts';
import type { ActionRequest } from '../../../wrapper/events.ts';
import type { Extensions, McpServerEntry } from '../../../wrapper/extensions.ts';
import { ToolPermissions } from '../../../wrapper/tool-permissions.ts';
import { ja } from '../../../wrapper/words/index.ts';

function made(options: { rule?: Rule; policy?: Partial<Policy>; servers?: McpServerEntry[]; answer?: string } = {}) {
  const servers = options.servers ?? [];
  const asked: ActionRequest[] = [];
  const control = new Control({
    policy: { ...DEFAULT_POLICY, ...options.policy },
    permissions: new ToolPermissions({
      extensions: {
        extensions: () => ({ mcpServers: servers, plugins: [], skills: [] }) as unknown as Extensions,
        setMcpServer: (entry) => {
          const at = servers.findIndex((each) => each.name === entry.name);
          if (at >= 0) servers[at] = entry;
          return true as never;
        },
      },
    }),
    rules: async () => options.rule ?? { type: 'own' },
  });
  const asking = {
    action: async (request: ActionRequest) => {
      asked.push(request);
      return options.answer ?? ALLOW;
    },
    words: () => ja,
  };
  const decide = (tool: string, input: Record<string, unknown> = {}) => control.decide('t', tool, input, asking);
  return { control, asked, decide, servers };
}

describe("Jarvis's control", () => {
  it('lets the jarvis MCP server’s own tools run, and leaves them nothing to consume', async () => {
    const it = made();
    expect(await it.decide(`${JARVIS_PREFIX}frame_add`)).toEqual({ allowed: true });
    expect(it.control.passed('t', 'frame_add', {})).toBe(false);
    expect(it.asked).toEqual([]);
  });

  it('refuses every MCP server but the jarvis MCP server and the claude.ai connectors', async () => {
    const it = made();
    expect(await it.decide('mcp__notion__search')).toEqual({ allowed: false, reason: NOT_REACHABLE });
    expect(await it.decide('mcp__plugin_core_blender__render')).toEqual({ allowed: false, reason: NOT_REACHABLE });
  });

  it('lets a step it allowed through once, with the same arguments, for the same conversation only', async () => {
    const it = made({ rule: { type: 'mac', kind: 'operate', step: 'Click', detail: 'click' } });
    expect(await it.decide(`${JARVIS_PREFIX}mac_click`, { pid: 1, what: 'Save' })).toEqual({ allowed: true });
    expect(it.asked).toHaveLength(1);
    expect(it.control.passed('other', 'mac_click', { pid: 1 })).toBe(false);
    expect(it.control.passed('t', 'mac_click', { pid: 2 })).toBe(false);
    expect(it.control.passed('t', 'mac_click', { pid: 1 })).toBe(true);
    expect(it.control.passed('t', 'mac_click', { pid: 1 })).toBe(false);
  });

  it('asks nothing and passes nothing where the policy forbids the step or the owner says no', async () => {
    const forbidden = made({ rule: { type: 'mac', kind: 'operate', step: 'Click' }, policy: { operate: 'deny' } });
    expect(await forbidden.decide(`${JARVIS_PREFIX}mac_click`)).toEqual({ allowed: false, reason: FORBIDDEN });
    expect(forbidden.asked).toEqual([]);
    const declined = made({ rule: { type: 'mac', kind: 'operate', step: 'Click' }, answer: DENY });
    expect(await declined.decide(`${JARVIS_PREFIX}mac_click`)).toEqual({ allowed: false, reason: NOT_ALLOWED });
    expect(declined.control.passed('t', 'mac_click', {})).toBe(false);
  });

  it("asks on the card before an owner server's tool, and keeps 「常に許可」 on the server", async () => {
    const it = made({
      rule: { type: 'server', server: 'notion', tool: 'search' },
      servers: [{ name: 'notion', type: 'http', url: 'https://notion.example/mcp' }],
      answer: ALWAYS,
    });
    expect(await it.decide(`${JARVIS_PREFIX}notion__search`, { query: 'x' })).toEqual({ allowed: true });
    expect(it.asked[0]).toMatchObject({ kind: 'permission', detail: '{"query":"x"}' });
    expect(it.asked[0]?.options.map((option) => option.id)).toContain(ALWAYS);
    expect(it.servers[0]?.allowed).toEqual(['search']);
    expect(it.control.passed('t', 'notion__search', { query: 'x' })).toBe(true);
    expect(await it.decide(`${JARVIS_PREFIX}notion__search`, { query: 'y' })).toEqual({ allowed: true });
    expect(it.asked).toHaveLength(1);
  });

  it('asks before a claude.ai connector’s tool, naming the connector, with no 「常に許可」', async () => {
    const it = made({ answer: ALLOW });
    expect(await it.decide('mcp__claude_ai_Google_Calendar__list_events', {})).toEqual({ allowed: true });
    expect(it.asked[0]?.question).toContain('Google Calendar');
    expect(it.asked[0]?.options.map((option) => option.id)).not.toContain(ALWAYS);
  });
});
