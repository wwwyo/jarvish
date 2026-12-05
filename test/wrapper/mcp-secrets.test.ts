import { describe, expect, it } from 'vitest';

import { headersFor } from '../../wrapper/mcp-client.ts';
import { areHeaderValues, headersHelper, McpSecrets } from '../../wrapper/mcp-secrets.ts';
import { fakeSecrets } from './helpers.ts';

/** A ${NAME} reference, written out. */
const variable = (name: string) => `\${${name}}`;
const typed = { Authorization: 'Bearer not-a-real-token', 'X-Team': 'a "quoted" team' };

describe('header values kept in the Keychain', () => {
  it('keeps a server’s values with no value on a command line, reads them back and lets them go', async () => {
    const { secrets, kept, commands } = fakeSecrets();
    expect(await secrets.save('notion', typed)).toBe(true);
    // The values go on security's input, as hexadecimal; the command line holds only names.
    expect(commands[0]).toEqual(['-i']);
    expect(commands.flat().join(' ')).not.toContain('not-a-real-token');
    expect(JSON.parse(kept.get('notion') ?? '')).toEqual(typed);
    expect(await secrets.read('notion')).toEqual(typed);

    expect(await secrets.remove('notion')).toBe(true);
    expect(kept.has('notion')).toBe(false);
    expect(await secrets.read('notion')).toBeNull();
  });

  it('keeps nothing off macOS, for a bad name or values HTTP would not take, and reads nothing it cannot check', async () => {
    const off = new McpSecrets({ available: false, run: async () => 0, read: async () => '{}' });
    expect(await off.save('notion', typed)).toBe(false);
    expect(await off.read('notion')).toBeNull();

    const { secrets, kept } = fakeSecrets();
    expect(await secrets.save('bad name', typed)).toBe(false);
    expect(await secrets.save('notion', { Authorization: 'two\nlines' })).toBe(false);
    expect(await secrets.save('notion', { 'Bad Name': 'x' })).toBe(false);
    expect(kept.size).toBe(0);
    kept.set('notion', 'not json');
    expect(await secrets.read('notion')).toBeNull();
    kept.set('notion', JSON.stringify({ Authorization: 7 }));
    expect(await secrets.read('notion')).toBeNull();
  });

  it('says it did not keep them when the item is not there afterwards', async () => {
    const { secrets } = fakeSecrets({ failSave: true });
    expect(await secrets.save('notion', typed)).toBe(false);
  });

  it('checks header values: HTTP names, one line each, each name once', () => {
    expect(areHeaderValues(typed)).toBe(true);
    expect(areHeaderValues({ authorization: 'a', Authorization: 'b' })).toBe(false);
    expect(areHeaderValues(['a'])).toBe(false);
    expect(areHeaderValues({ A: '' })).toBe(false);
  });

  it('gives Claude Code a command that prints the server’s item, and only for a safe name', () => {
    expect(headersHelper('notion')).toBe('/usr/bin/security find-generic-password -s jarvish.mcp-headers -a notion -w');
    expect(() => headersHelper('a; rm -rf /')).toThrow();
  });

  it('sends the kept values only for the headers the entry names as kept', async () => {
    const entry = {
      name: 'notion',
      type: 'http' as const,
      url: 'https://mcp.notion.com/mcp',
      headers: { 'X-Workspace': variable('WORKSPACE') },
      secretHeaders: ['Authorization'],
    };
    const read = async () => ({ Authorization: 'Bearer not-a-real-token', Cookie: 'never' });
    expect(await headersFor(entry, { WORKSPACE: 'w1' }, read)).toEqual({
      'X-Workspace': 'w1',
      Authorization: 'Bearer not-a-real-token',
    });
    expect(await headersFor({ ...entry, secretHeaders: [] }, {}, read)).toEqual({ 'X-Workspace': '' });
  });
});
