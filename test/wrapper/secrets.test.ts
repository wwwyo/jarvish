import { describe, expect, it } from 'vitest';

import type { Extensions, McpServerEntry } from '../../wrapper/extensions.ts';
import { withSecrets } from '../../wrapper/mcp-client.ts';
import { movedName, moveKeptHeaders } from '../../wrapper/secrets.ts';
import { fakeLegacyHeaderSecrets, fakeSecrets } from './helpers.ts';

const placeholder = (name: string) => `\${${name}}`;

describe('the secrets kept in Jarvis', () => {
  it('fills a server’s placeholders for the wrapper’s own connection, from the Keychain first', async () => {
    const entry: McpServerEntry = {
      name: 'notes',
      type: 'http',
      url: 'https://notes.example/mcp',
      headers: {
        Authorization: placeholder('KEY'),
        'X-Other': placeholder('OTHER'),
        'X-Own': placeholder('JARVIS_TOKEN'),
      },
    };
    const env = await withSecrets(entry, { OTHER: 'from-env', KEY: 'from-env' }, async (name) =>
      name === 'KEY' ? 'from-keychain' : null,
    );
    expect(env.KEY).toBe('from-keychain');
    expect(env.OTHER).toBe('from-env');
    expect(env.JARVIS_TOKEN).toBeUndefined();
  });

  it('keeps a value only through `security -i`, never on a command line, and lets it go', async () => {
    const { secrets, kept, commands } = fakeSecrets();
    expect(await secrets.save('KEY', 'value with spaces')).toBe(true);
    expect(kept.get('KEY')).toBe('value with spaces');
    expect(JSON.stringify(commands)).not.toContain('value with spaces');
    expect(await secrets.read('KEY')).toBe('value with spaces');
    expect(await secrets.save('JARVIS_KEY', 'v')).toBe(false);
    expect(await secrets.save('KEY', 'two\nlines')).toBe(false);
    expect(await secrets.remove('KEY')).toBe(true);
    expect(kept.has('KEY')).toBe(false);
  });
});

describe('header values typed before secrets', () => {
  function store(entries: McpServerEntry[]) {
    const extensions: Extensions = { mcpServers: entries, plugins: [], skills: [] };
    return {
      extensions: () => extensions,
      setMcpServer: (entry: McpServerEntry) => {
        extensions.mcpServers = extensions.mcpServers.map((each) => (each.name === entry.name ? entry : each));
      },
      setSecret: (kept: { name: string; setAt: number }) => {
        extensions.secrets = [...(extensions.secrets ?? []).filter((each) => each.name !== kept.name), kept];
      },
    };
  }

  it('become secrets named after the server and the header, once', async () => {
    const old = fakeLegacyHeaderSecrets();
    const { secrets, kept } = fakeSecrets();
    old.kept.set('team-notes', JSON.stringify({ Authorization: 'Bearer old', 'X-Key': 'k' }));
    const s = store([
      {
        name: 'team-notes',
        type: 'http',
        url: 'https://notes.example/mcp',
        headers: { 'X-Team': 't' },
        secretHeaders: ['Authorization', 'X-Key'],
        secretsAt: 1,
      },
      { name: 'plain', type: 'http', url: 'https://plain.example/mcp', headers: {} },
    ]);
    expect(await moveKeptHeaders(s, old.legacy, secrets)).toEqual(['team-notes']);
    expect(s.extensions().mcpServers[0]).toEqual({
      name: 'team-notes',
      type: 'http',
      url: 'https://notes.example/mcp',
      headers: {
        'X-Team': 't',
        Authorization: placeholder('TEAM_NOTES_AUTHORIZATION'),
        'X-Key': placeholder('TEAM_NOTES_X_KEY'),
      },
    });
    expect(kept.get('TEAM_NOTES_AUTHORIZATION')).toBe('Bearer old');
    expect(s.extensions().secrets?.map((each) => each.name)).toEqual(['TEAM_NOTES_AUTHORIZATION', 'TEAM_NOTES_X_KEY']);
    expect(old.kept.has('team-notes')).toBe(false);
    expect(await moveKeptHeaders(s, old.legacy, secrets)).toEqual([]);
  });

  it('stay as they were when they cannot be moved', async () => {
    const old = fakeLegacyHeaderSecrets();
    const failing = fakeSecrets({ failSave: true });
    old.kept.set('notes', JSON.stringify({ Authorization: 'Bearer old' }));
    const entry: McpServerEntry = {
      name: 'notes',
      type: 'http',
      url: 'https://notes.example/mcp',
      headers: {},
      secretHeaders: ['Authorization'],
      secretsAt: 1,
    };
    const s = store([entry]);
    expect(await moveKeptHeaders(s, old.legacy, failing.secrets)).toEqual([]);
    expect(s.extensions().mcpServers[0]).toEqual(entry);
    expect(old.kept.has('notes')).toBe(true);
  });

  it('take a name of their own', () => {
    expect(movedName('notes', 'Authorization', new Set())).toBe('NOTES_AUTHORIZATION');
    expect(movedName('notes', 'Authorization', new Set(['NOTES_AUTHORIZATION']))).toBe('NOTES_AUTHORIZATION_2');
    expect(movedName('9to5', 'X-Key', new Set())).toBe('MCP_9TO5_X_KEY');
    expect(movedName('jarvis-team', 'X-Key', new Set())).toBe('MCP_JARVIS_TEAM_X_KEY');
  });
});
