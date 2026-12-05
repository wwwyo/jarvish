import { describe, expect, it } from 'vitest';

import { en } from '../../app/i18n/en.ts';
import { ja } from '../../app/i18n/ja.ts';
import { askingOf, EMPTY_FORM, formOf, serverInput, whereOf } from '../../app/settings-form.ts';

const variable = (name: string) => `\${${name}}`;

describe('the settings window’s words', () => {
  it('says where a server is and how its tools are asked about', () => {
    expect(whereOf({ name: 'n', type: 'http', url: 'https://n.example/mcp' })).toBe('https://n.example/mcp');
    expect(whereOf({ name: 'f', type: 'stdio', command: 'npx', args: ['-y', 'files'] })).toBe('npx -y files');
    expect(askingOf({ name: 'n', type: 'http' }, ja)).toBe('毎回聞く');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['*'] }, ja)).toBe('すべて常に許可');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['add', 'search'] }, ja)).toBe('常に許可: add, search');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['add'] }, en)).toBe('Always allowed: add');
  });
});

describe('the server the owner types in', () => {
  it('keeps a header written as a variable and sends one typed as it is to the Keychain', () => {
    expect(
      serverInput({
        ...EMPTY_FORM,
        name: ' notion ',
        url: 'https://mcp.notion.com/mcp',
        headers: [
          { name: 'Authorization', value: ` Bearer ${variable('NOTION_TOKEN')} ` },
          { name: '', value: '' },
          { name: 'X-Team', value: 'a:b' },
        ],
      }),
    ).toEqual({
      server: {
        name: 'notion',
        type: 'http',
        url: 'https://mcp.notion.com/mcp',
        headers: { Authorization: `Bearer ${variable('NOTION_TOKEN')}` },
      },
      secrets: { 'X-Team': 'a:b' },
    });
    expect(
      serverInput({
        ...EMPTY_FORM,
        name: 'n',
        url: 'https://x',
        headers: [{ name: 'Authorization', value: 'Bearer t' }],
      }),
    ).toEqual({
      server: { name: 'n', type: 'http', url: 'https://x', headers: {} },
      secrets: { Authorization: 'Bearer t' },
    });
    expect(serverInput({ ...EMPTY_FORM, name: 'n', url: 'https://x' })).toEqual({
      server: { name: 'n', type: 'http', url: 'https://x', headers: {} },
    });
  });

  it('asks for a header with a name and a value, each name once', () => {
    const bad = (headers: { name: string; value: string }[]) =>
      serverInput({ ...EMPTY_FORM, name: 'n', url: 'https://x', headers });
    expect(bad([{ name: '', value: 'x' }])).toEqual({ problem: 'badHeader' });
    expect(bad([{ name: 'Authorization', value: ' ' }])).toEqual({ problem: 'badHeader' });
    expect(bad([{ name: 'Bad name', value: 'x' }])).toEqual({ problem: 'badHeader' });
    expect(
      bad([
        { name: 'X-Key', value: 'a' },
        { name: 'x-key', value: 'b' },
      ]),
    ).toEqual({ problem: 'badHeader' });
  });

  it('reads a command with an argument a line and variables by spaces or commas', () => {
    expect(
      serverInput({
        ...EMPTY_FORM,
        name: 'files',
        type: 'stdio',
        command: 'npx',
        args: '-y\n @scope/server \n',
        env: 'A_KEY, B_KEY  C',
      }),
    ).toEqual({
      server: {
        name: 'files',
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@scope/server'],
        env: ['A_KEY', 'B_KEY', 'C'],
      },
    });
  });

  it('says what is missing first', () => {
    expect(serverInput(EMPTY_FORM)).toEqual({ problem: 'needName' });
    expect(serverInput({ ...EMPTY_FORM, name: 'n' })).toEqual({ problem: 'needUrl' });
    expect(serverInput({ ...EMPTY_FORM, name: 'n', type: 'stdio' })).toEqual({ problem: 'needCommand' });
  });
});

describe('the form a server is changed with', () => {
  const server = {
    name: 'notion',
    type: 'http' as const,
    url: 'https://mcp.notion.com/mcp',
    headers: { 'X-Workspace': variable('WORKSPACE') },
    secretHeaders: ['Authorization'],
  };

  it('is filled with the server, a Keychain header by its name only', () => {
    const form = formOf(server);
    expect(form.headers).toEqual([
      { name: 'X-Workspace', value: variable('WORKSPACE') },
      { name: 'Authorization', value: '', kept: 'Authorization' },
    ]);
    expect(formOf({ name: 'f', type: 'stdio', command: 'npx', args: ['-y', 'files'], env: ['A', 'B'] })).toMatchObject({
      command: 'npx',
      args: '-y\nfiles',
      env: 'A B',
      headers: [{ name: '', value: '' }],
    });
  });

  it('keeps a Keychain value left empty, replaces one typed, and drops one taken out', () => {
    const form = formOf(server);
    expect(serverInput(form)).toEqual({
      server: { name: 'notion', type: 'http', url: server.url, headers: server.headers },
      keep: ['Authorization'],
    });
    const typed = { ...form, headers: [form.headers[0]!, { ...form.headers[1]!, value: 'Bearer new' }] };
    expect(serverInput(typed)).toMatchObject({ secrets: { Authorization: 'Bearer new' } });
    expect(serverInput(typed)).not.toHaveProperty('keep');
    expect(serverInput({ ...form, headers: [form.headers[0]!] })).not.toHaveProperty('keep');
    // Renamed and left empty, it has no value to keep.
    expect(serverInput({ ...form, headers: [{ ...form.headers[1]!, name: 'X-Key' }] })).toEqual({
      problem: 'badHeader',
    });
  });
});
