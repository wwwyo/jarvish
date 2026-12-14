import { describe, expect, it } from 'vitest';

import { en } from '../../app/i18n/en.ts';
import { ja } from '../../app/i18n/ja.ts';
import {
  askingOf,
  EMPTY_FORM,
  formOf,
  namedOnly,
  namedPlaceholders,
  serverInput,
  serverPageKey,
  whereOf,
} from '../../app/settings-form.ts';

const placeholder = (name: string) => `\${${name}}`;

describe('the settings window’s words', () => {
  it('says where a server is and how its tools are asked about', () => {
    expect(whereOf({ name: 'n', type: 'http', url: 'https://n.example/mcp' })).toBe('https://n.example/mcp');
    expect(whereOf({ name: 'f', type: 'stdio', command: 'npx', args: ['-y', 'files'] })).toBe('npx -y files');
    expect(askingOf({ name: 'n', type: 'http' }, ja)).toBe('毎回聞く');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['*'] }, ja)).toBe('すべて常に許可');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['add', 'search'] }, ja)).toBe('常に許可: add, search');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['add'] }, en)).toBe('Always allowed: add');
  });

  it("reads a server's page again when its headers or sign-in change, not when only its tools do", () => {
    const linear = { name: 'linear', type: 'http' as const, url: 'https://n.example/mcp' };
    const key = serverPageKey(linear);
    expect(serverPageKey({ ...linear, allowed: ['add'] })).toBe(key);
    expect(serverPageKey({ ...linear, headers: { Authorization: 'Bearer ${KEY}' } })).not.toBe(key);
    expect(serverPageKey({ ...linear, secretHeaders: ['Authorization'] })).not.toBe(key);
    expect(serverPageKey({ ...linear, signedInAt: 1 })).not.toBe(key);
  });
});

describe('the server the owner types in', () => {
  it('keeps every header as it is written', () => {
    expect(
      serverInput({
        ...EMPTY_FORM,
        name: ' notion ',
        url: 'https://mcp.notion.com/mcp',
        headers: [
          { name: 'Authorization', value: ` Bearer ${placeholder('NOTION_TOKEN')} ` },
          { name: '', value: '' },
          { name: 'X-Team', value: 'a:b' },
        ],
      }),
    ).toEqual({
      server: {
        name: 'notion',
        type: 'http',
        url: 'https://mcp.notion.com/mcp',
        headers: { Authorization: `Bearer ${placeholder('NOTION_TOKEN')}`, 'X-Team': 'a:b' },
      },
    });
    expect(serverInput({ ...EMPTY_FORM, name: 'n', url: 'https://x' })).toEqual({
      server: { name: 'n', type: 'http', url: 'https://x', headers: {} },
    });
  });

  it('lists the secrets the server names, and sends the values typed for them', () => {
    const form = {
      ...EMPTY_FORM,
      name: 'n',
      url: 'https://x',
      headers: [
        { name: 'Authorization', value: `Bearer ${placeholder('TOKEN')}` },
        { name: 'X-Pair', value: `${placeholder('TEAM')}:${placeholder('TOKEN')}` },
      ],
      values: { TOKEN: 'typed', TEAM: '', GONE: 'left behind' },
    };
    expect(namedPlaceholders(form)).toEqual(['TOKEN', 'TEAM']);
    expect(serverInput(form)).toMatchObject({ secrets: { TOKEN: 'typed' } });
    expect(
      namedPlaceholders({
        ...EMPTY_FORM,
        type: 'stdio',
        command: 'npx',
        args: `--key=${placeholder('A_KEY')}`,
        env: 'B_KEY, A_KEY',
      }),
    ).toEqual(['A_KEY', 'B_KEY']);
  });

  it('sends the secrets added by name and value, and asks for both', () => {
    const form = {
      ...EMPTY_FORM,
      name: 'n',
      url: 'https://x',
      headers: [{ name: 'Authorization', value: `Bearer ${placeholder('TOKEN')}` }],
      values: { TOKEN: 'named' },
      added: [
        { name: ' EXAMPLE_TOKEN ', value: 'added' },
        { name: '', value: '' },
      ],
    };
    expect(serverInput(form)).toMatchObject({ secrets: { TOKEN: 'named', EXAMPLE_TOKEN: 'added' } });
    expect(namedOnly({ ...form, added: [{ name: 'TOKEN', value: 'again' }] })).toEqual([]);
    expect(serverInput({ ...form, added: [{ name: 'TOKEN', value: 'again' }] })).toMatchObject({
      secrets: { TOKEN: 'again' },
    });
    expect(serverInput({ ...form, added: [{ name: 'BAD NAME', value: 'x' }] })).toEqual({ problem: 'badSecret' });
    expect(serverInput({ ...form, added: [{ name: 'KEY', value: '' }] })).toEqual({ problem: 'badSecret' });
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
  it('is filled with the server, leaving out header values kept from before secrets', () => {
    const form = formOf({
      name: 'notion',
      type: 'http',
      url: 'https://mcp.notion.com/mcp',
      headers: { 'X-Workspace': placeholder('WORKSPACE') },
      secretHeaders: ['Authorization'],
    });
    expect(form.headers).toEqual([{ name: 'X-Workspace', value: placeholder('WORKSPACE') }]);
    expect(form.values).toEqual({});
    expect(formOf({ name: 'f', type: 'stdio', command: 'npx', args: ['-y', 'files'], env: ['A', 'B'] })).toMatchObject({
      command: 'npx',
      args: '-y\nfiles',
      env: 'A B',
      headers: [{ name: '', value: '' }],
    });
  });
});
