import { describe, expect, it } from 'vitest';

import { en } from '../../app/i18n/en.ts';
import { ja } from '../../app/i18n/ja.ts';
import { askingOf, EMPTY_FORM, serverInput, whereOf } from '../../app/settings-form.ts';

const variable = (name: string) => `\${${name}}`;

describe('the settings window’s words', () => {
  it('says where a server is and how its tools are asked about', () => {
    expect(whereOf({ name: 'n', type: 'http', url: 'https://n.example/mcp' })).toBe('https://n.example/mcp');
    expect(whereOf({ name: 'f', type: 'stdio', command: 'npx', args: ['-y', 'files'] })).toBe('npx -y files');
    expect(askingOf({ name: 'n', type: 'http' }, ja)).toBe('どの道具も毎回確認する');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['*'] }, ja)).toBe('すべての道具を確認なしで使う');
    expect(askingOf({ name: 'n', type: 'http', allowed: ['add', 'search'] }, ja)).toBe(
      'add, search は確認なし、ほかは毎回確認する',
    );
    expect(askingOf({ name: 'n', type: 'http', allowed: ['add'] }, en)).toBe(
      'add without confirmation, the rest ask every time',
    );
  });
});

describe('the server the owner types in', () => {
  it('reads headers a line each, keeping a key as a variable', () => {
    expect(
      serverInput({
        ...EMPTY_FORM,
        name: ' notion ',
        url: 'https://mcp.notion.com/mcp',
        headers: `Authorization: Bearer ${variable('NOTION_TOKEN')}\n\nX-Team: a:b`,
      }),
    ).toEqual({
      server: {
        name: 'notion',
        type: 'http',
        url: 'https://mcp.notion.com/mcp',
        headers: { Authorization: `Bearer ${variable('NOTION_TOKEN')}`, 'X-Team': 'a:b' },
      },
    });
    expect(serverInput({ ...EMPTY_FORM, name: 'n', url: 'https://x', headers: 'no colon' })).toEqual({
      problem: 'badHeader',
    });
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
