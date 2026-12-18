import { type ActionRequest, ALLOW, ALWAYS, DENY } from '@navie/shared/action.ts';
import { describe, expect, it } from 'vitest';

import { Control, FORBIDDEN, NOT_ALLOWED, NOT_REACHABLE, type Rule } from '../../control/control.ts';
import { DEFAULT_POLICY, type Policy } from '../../control/policy.ts';
import type { Extensions, McpServerEntry } from '../../extensions.ts';
import { ToolPermissions } from '../../tool-permissions.ts';
import { ja } from '../../words/index.ts';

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
    rules: async (_token, role) => (role === 'mac' ? (options.rule ?? { type: 'own' }) : { type: 'own' }),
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

describe("Navie's control", () => {
  it("lets Navie's own MCP servers' tools run, and leaves them nothing to consume", async () => {
    const it = made();
    expect(await it.decide('mcp__screen__frame_add')).toEqual({ allowed: true });
    expect(it.control.passed('t', 'mcp__screen__frame_add', {})).toBe(false);
    expect(it.asked).toEqual([]);
  });

  it("refuses every MCP server but Navie's own, the owner's and their plugins', and the claude.ai connectors", async () => {
    const it = made();
    expect(await it.decide('mcp__notion__search')).toEqual({ allowed: false, reason: NOT_REACHABLE });
    expect(await it.decide('mcp__plugin_core_blender__render')).toEqual({ allowed: false, reason: NOT_REACHABLE });
  });

  it('lets a step it allowed through once, with the same arguments, for the same conversation only', async () => {
    const it = made({ rule: { type: 'mac', kind: 'look', step: 'Read a window' }, policy: { look: 'ask' } });
    expect(await it.decide('mcp__mac__get_window_state', { pid: 1 })).toEqual({ allowed: true });
    expect(it.asked).toHaveLength(1);
    expect(it.control.passed('other', 'mcp__mac__get_window_state', { pid: 1 })).toBe(false);
    expect(it.control.passed('t', 'mcp__mac__get_window_state', { pid: 2 })).toBe(false);
    expect(it.control.passed('t', 'mcp__mac__get_window_state', { pid: 1 })).toBe(true);
    expect(it.control.passed('t', 'mcp__mac__get_window_state', { pid: 1 })).toBe(false);
  });

  it('asks nothing and passes nothing where the policy forbids the step or the owner says no', async () => {
    const forbidden = made({ rule: { type: 'mac', kind: 'look', step: 'Read' }, policy: { look: 'deny' } });
    expect(await forbidden.decide('mcp__mac__list_windows')).toEqual({ allowed: false, reason: FORBIDDEN });
    expect(forbidden.asked).toEqual([]);
    const declined = made({ rule: { type: 'mac', kind: 'look', step: 'Read' }, policy: { look: 'ask' }, answer: DENY });
    expect(await declined.decide('mcp__mac__list_windows')).toEqual({ allowed: false, reason: NOT_ALLOWED });
    expect(declined.control.passed('t', 'mcp__mac__list_windows', {})).toBe(false);
  });

  it("asks on the card before an owner server's tool, and keeps 「常に許可」 on the server", async () => {
    const it = made({
      rule: { type: 'server', server: 'notion', tool: 'search' },
      servers: [{ name: 'notion', type: 'http', url: 'https://notion.example/mcp' }],
      answer: ALWAYS,
    });
    expect(await it.decide('mcp__notion__search', { query: 'x' })).toEqual({ allowed: true });
    expect(it.asked[0]).toMatchObject({ kind: 'permission', detail: '{"query":"x"}' });
    expect(it.asked[0]?.options.map((option) => option.id)).toContain(ALWAYS);
    expect(it.servers[0]?.allowed).toEqual(['search']);
    expect(await it.decide('mcp__notion__search', { query: 'y' })).toEqual({ allowed: true });
    expect(it.asked).toHaveLength(1);
  });

  it('asks before a claude.ai connector’s tool, naming the connector, with no 「常に許可」', async () => {
    const it = made({ answer: ALLOW });
    expect(await it.decide('mcp__claude_ai_Google_Calendar__list_events', {})).toEqual({ allowed: true });
    expect(it.asked[0]?.question).toContain('Google Calendar');
    expect(it.asked[0]?.options.map((option) => option.id)).not.toContain(ALWAYS);
  });
});
