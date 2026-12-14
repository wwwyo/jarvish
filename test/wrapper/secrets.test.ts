import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Extensions, McpServerEntry } from '../../wrapper/extensions.ts';
import { withSecrets } from '../../wrapper/mcp-client.ts';
import {
  headersScript,
  launcherScripts,
  movedName,
  moveKeptHeaders,
  runScript,
  writeLaunchers,
} from '../../wrapper/secrets.ts';
import { fakeLegacyHeaderSecrets, fakeSecrets } from './helpers.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function folder(): string {
  const made = mkdtempSync(join(tmpdir(), 'jarvis-secrets-'));
  folders.push(made);
  return made;
}

const placeholder = (name: string) => `\${${name}}`;

function run(script: string, values: Record<string, string>, args: string[] = []): string {
  const dir = folder();
  const security = join(dir, 'security');
  const cases = Object.entries(values)
    .map(([name, value]) => `    ${name}) printf '%s\\n' '${value.replaceAll("'", `'\\''`)}' ;;`)
    .join('\n');
  writeFileSync(
    security,
    `#!/bin/sh\nwhile [ "$1" != "-a" ]; do shift; done\ncase "$2" in\n${cases}\n    *) exit 44 ;;\nesac\n`,
    { mode: 0o700 },
  );
  const path = join(dir, 'launcher.sh');
  writeFileSync(path, script.replaceAll('/usr/bin/security', security), { mode: 0o700 });
  return execFileSync('/bin/sh', [path, ...args], { encoding: 'utf8' });
}

describe('the secrets kept in Jarvis', () => {
  it('prints the headers that name one, filled from the Keychain, as JSON with no value in the script', () => {
    const kept = new Set(['TEAM_TOKEN']);
    const script = headersScript(
      { Authorization: `Bearer ${placeholder('TEAM_TOKEN')}`, 'X-Team': 'team-42', 'X-Env': placeholder('FROM_ENV') },
      kept,
    );
    expect(script).not.toBeNull();
    expect(script).not.toContain('X-Team');
    expect(script).not.toContain('X-Env');
    const value = 'a"b\\c d$(x)`y`';
    expect(script).not.toContain(value);
    expect(JSON.parse(run(script ?? '', { TEAM_TOKEN: value }))).toEqual({ Authorization: `Bearer ${value}` });
    expect(headersScript({ 'X-Team': 'team-42' }, kept)).toBeNull();
  });

  it('stops when a value is missing rather than print an empty key', () => {
    const script = headersScript({ Authorization: placeholder('TEAM_TOKEN') }, new Set(['TEAM_TOKEN'])) ?? '';
    expect(() => run(script, {})).toThrow();
  });

  it('starts a stdio server with the values it names, quoted as one word each', () => {
    const entry: McpServerEntry = {
      name: 'files',
      type: 'stdio',
      command: '/bin/sh',
      args: ['-c', 'printf "%s|%s|%s" "$1" "$FILES_KEY" "$OTHER"', 'x', `--key=${placeholder('FILES_KEY')}`],
      env: ['FILES_KEY', 'OTHER'],
    };
    const script = runScript(entry, new Set(['FILES_KEY'])) ?? '';
    expect(script).toContain('exec ');
    expect(script).not.toContain('k e y');
    expect(run(script, { FILES_KEY: "k e y'" })).toBe("--key=k e y'|k e y'|");
    expect(runScript({ ...entry, args: [], env: ['OTHER'] }, new Set(['FILES_KEY']))).toBeNull();
  });

  it('writes a launcher only for a server that names one, in a folder only the owner opens', () => {
    const added: McpServerEntry[] = [
      { name: 'notes', type: 'http', url: 'https://notes.example/mcp', headers: { Authorization: placeholder('KEY') } },
      { name: 'plain', type: 'http', url: 'https://plain.example/mcp', headers: { 'X-Team': 't' } },
    ];
    const scripts = launcherScripts(added, new Set(['KEY']));
    expect(Object.keys(scripts)).toEqual(['notes.sh']);
    const where = join(folder(), 'mcp-run');
    const paths = writeLaunchers(
      where,
      Object.fromEntries(Object.entries(scripts).map(([file, { script }]) => [file, script])),
    );
    expect(statSync(where).mode & 0o777).toBe(0o700);
    expect(statSync(paths['notes.sh'] ?? '').mode & 0o777).toBe(0o700);
    expect(readFileSync(paths['notes.sh'] ?? '', 'utf8')).toContain('-a KEY -w');
    writeLaunchers(where, {});
    expect(() => statSync(where)).toThrow();
  });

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
