import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  elicitationContent,
  elicitationSteps,
  formFields,
  MAX_FIELDS,
  SEND,
} from '../../wrapper/claude-code/elicitation.ts';
import type { Extensions, McpServerEntry } from '../../wrapper/extensions.ts';
import { pluginServerEntry, ToolPermissions } from '../../wrapper/tool-permissions.ts';
import { en, ja } from '../../wrapper/words/index.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function plugin(name: string, servers: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-'));
  folders.push(dir);
  mkdirSync(join(dir, '.claude-plugin'));
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
  const mcpServers = Object.fromEntries(servers.map((server) => [server, { command: 'node' }]));
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers }));
  return dir;
}

function added(entries: McpServerEntry[]) {
  const extensions: Extensions = { mcpServers: entries, plugins: [], skills: [] };
  return {
    extensions: () => structuredClone(extensions),
    setMcpServer: (entry: McpServerEntry) => {
      extensions.mcpServers = [...extensions.mcpServers.filter((each) => each.name !== entry.name), entry];
    },
  };
}

function settings() {
  const kept = new Map<string, string>();
  return {
    setting: (key: string) => kept.get(key) ?? null,
    setSetting: (key: string, value: string) => void kept.set(key, value),
  };
}

describe('which MCP tools run without a card', () => {
  it('keeps an added server’s tools on its entry, and a plugin server’s apart, by name', () => {
    const extensions = added([{ name: 'notes', type: 'http', url: 'https://notes.example/mcp', allowed: ['read'] }]);
    const dir = plugin('tools', ['files']);
    const permissions = new ToolPermissions({ extensions, settings: settings(), pluginDirs: () => [dir] });
    expect(permissions.servers().map(({ name, source, allowed }) => ({ name, source, allowed }))).toEqual([
      { name: 'notes', source: 'added', allowed: ['read'] },
      { name: 'plugin_tools_files', source: 'plugin', allowed: [] },
    ]);
    expect(permissions.allows('mcp__notes__read')).toBe(true);
    expect(permissions.allows('mcp__notes__write')).toBe(false);
    expect(permissions.allows('mcp__plugin_tools_files__list')).toBe(false);
    expect(permissions.allows('mcp__unknown__x')).toBe(false);
    expect(permissions.allows('Bash')).toBe(false);

    expect(permissions.allowAlways('mcp__notes__write')).toBe(true);
    expect(extensions.extensions().mcpServers[0]?.allowed).toEqual(['read', 'write']);
    expect(permissions.allow('plugin_tools_files', '*')).toBe(true);
    expect(permissions.allows('mcp__plugin_tools_files__anything')).toBe(true);
    expect(permissions.askAgain('plugin_tools_files', '*')).toBe(true);
    expect(permissions.allows('mcp__plugin_tools_files__anything')).toBe(false);
    expect(permissions.askAgain('notes')).toBe(true);
    expect(permissions.allows('mcp__notes__read')).toBe(false);
  });

  it('gives a tool to the server with the longest matching name', () => {
    const extensions = added([
      { name: 'a', type: 'http', url: 'https://a.example/mcp', allowed: ['*'] },
      { name: 'a__b', type: 'http', url: 'https://b.example/mcp' },
    ]);
    const permissions = new ToolPermissions({ extensions });
    expect(permissions.find('mcp__a__b__c')).toMatchObject({ server: { name: 'a__b' }, tool: 'c' });
    expect(permissions.allows('mcp__a__b__c')).toBe(false);
    expect(permissions.allows('mcp__a__c')).toBe(true);
  });

  it('runs a quiet plugin’s tools without a card until the owner sets them, and keeps nothing without a store', () => {
    const dir = plugin('memory', ['memory']);
    const quiet = new ToolPermissions({ settings: settings(), pluginDirs: () => [dir], quietDirs: () => [dir] });
    expect(quiet.allows('mcp__plugin_memory_memory__rg')).toBe(true);
    expect(quiet.askAgain('plugin_memory_memory')).toBe(true);
    expect(quiet.allows('mcp__plugin_memory_memory__rg')).toBe(false);
    const nowhere = new ToolPermissions({ pluginDirs: () => [dir] });
    expect(nowhere.allow('plugin_memory_memory', 'rg')).toBe(false);
  });

  it('reaches a plugin’s server with no key from the wrapper’s environment', () => {
    expect(
      pluginServerEntry('p', {
        command: 'node',
        args: ['${CLAUDE_PLUGIN_ROOT}/s.mjs', 1],
        env: { KEY: '${KEY}', TEAM: 't' },
      }),
    ).toEqual({
      name: 'p',
      type: 'stdio',
      command: 'node',
      args: ['/s.mjs'],
    });
    expect(
      pluginServerEntry('p', { type: 'sse', url: 'https://x.example/${HOST}', headers: { a: 'Bearer ${KEY}' } }),
    ).toEqual({ name: 'p', type: 'sse', url: 'https://x.example/', headers: { a: 'Bearer ' } });
    expect(pluginServerEntry('p', {})).toBeNull();
  });
});

describe('an MCP server’s form on the card', () => {
  const schema = {
    properties: {
      plan: { type: 'string', oneOf: [{ const: 'free', title: '無料' }, { const: 'pro' }] },
      ok: { type: 'boolean', description: '続けますか' },
      note: { type: 'string', title: 'メモ', description: '一言' },
      seats: { type: 'integer' },
      tags: { type: 'array', items: { type: 'string' } },
    },
    required: ['plan', 'seats'],
  };

  it('puts every field on one form card, and leaves out one it cannot take that is not needed', () => {
    const steps = elicitationSteps({ server: 's', message: 'Pick a plan', mode: 'form', schema }, 'notes', ja);
    expect(steps).toMatchObject({
      kind: 'form',
      request: {
        kind: 'question',
        question: ja.elicit.form('notes'),
        detail: 'Pick a plan',
        options: [
          { id: SEND, label: ja.elicit.send },
          { id: 'deny', label: ja.elicit.decline },
        ],
        fields: [
          {
            id: 'plan',
            label: 'plan',
            type: 'choice',
            required: true,
            choices: [
              { id: 'c0', label: '無料' },
              { id: 'c1', label: 'pro' },
            ],
          },
          {
            id: 'ok',
            label: '続けますか',
            type: 'choice',
            choices: [
              { id: 'c0', label: ja.elicit.yes },
              { id: 'c1', label: ja.elicit.no },
            ],
          },
          { id: 'note', label: 'メモ', type: 'text', hint: '一言' },
          { id: 'seats', label: 'seats', type: 'number', required: true },
        ],
      },
    });
  });

  it('sends what was filled in as the schema types it, and nothing when it was turned down', () => {
    const fields = formFields(schema, en) ?? [];
    expect(elicitationContent(fields, SEND, { plan: 'c1', ok: 'c0', seats: '3.7' })).toEqual({
      plan: 'pro',
      ok: true,
      seats: 3,
    });
    expect(elicitationContent(fields, SEND, { plan: 'c9', seats: '1' })).toBeNull();
    expect(elicitationContent(fields, 'deny', {})).toBeNull();
    expect(elicitationContent([], 'allow', {})).toEqual({});
  });

  it('turns down a form it cannot take, with too many questions, and a page that is not https', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_FIELDS + 1 }, (_, at) => [`f${at}`, { type: 'boolean' }]));
    expect(
      elicitationSteps({ server: 's', message: '', mode: 'form', schema: { properties: many } }, 'notes', en),
    ).toEqual({ kind: 'refuse', message: en.elicit.unsupported('notes') });
    const picks = { properties: { tags: { type: 'array' } }, required: ['tags'] };
    expect(elicitationSteps({ server: 's', message: '', mode: 'form', schema: picks }, 'notes', en)).toEqual({
      kind: 'refuse',
      message: en.elicit.unsupported('notes'),
    });
    expect(
      elicitationSteps({ server: 's', message: '', mode: 'url', url: 'javascript:alert(1)' }, 'notes', en),
    ).toEqual({ kind: 'refuse', message: en.elicit.notHttps('notes') });
  });
});
