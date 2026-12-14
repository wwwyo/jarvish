import { describe, expect, it } from 'vitest';

import { areHeaderValues, headersHelper, LegacyHeaderSecrets } from '../../wrapper/legacy-header-secrets.ts';
import { headersFor } from '../../wrapper/mcp-client.ts';
import { fakeLegacyHeaderSecrets } from './helpers.ts';

const placeholder = (name: string) => `\${${name}}`;
const typed = { Authorization: 'Bearer not-a-real-token', 'X-Team': 'a "quoted" team' };

describe('header values kept in the Keychain', () => {
  it('keeps a server’s values with no value on a command line, reads them back and lets them go', async () => {
    const { legacy, kept, commands } = fakeLegacyHeaderSecrets();
    expect(await legacy.save('notion', typed)).toBe(true);
    expect(commands[0]).toEqual(['-i']);
    expect(commands.flat().join(' ')).not.toContain('not-a-real-token');
    expect(JSON.parse(kept.get('notion') ?? '')).toEqual(typed);
    expect(await legacy.read('notion')).toEqual(typed);

    expect(await legacy.remove('notion')).toBe(true);
    expect(kept.has('notion')).toBe(false);
    expect(await legacy.read('notion')).toBeNull();
  });

  it('keeps nothing off macOS, for a bad name or values HTTP would not take, and reads nothing it cannot check', async () => {
    const off = new LegacyHeaderSecrets({ available: false, run: async () => 0, read: async () => '{}' });
    expect(await off.save('notion', typed)).toBe(false);
    expect(await off.read('notion')).toBeNull();

    const { legacy, kept } = fakeLegacyHeaderSecrets();
    expect(await legacy.save('bad name', typed)).toBe(false);
    expect(await legacy.save('notion', { Authorization: 'two\nlines' })).toBe(false);
    expect(await legacy.save('notion', { 'Bad Name': 'x' })).toBe(false);
    expect(kept.size).toBe(0);
    kept.set('notion', 'not json');
    expect(await legacy.read('notion')).toBeNull();
    kept.set('notion', JSON.stringify({ Authorization: 7 }));
    expect(await legacy.read('notion')).toBeNull();
  });

  it('says it did not keep them when the item is not there afterwards', async () => {
    const { legacy } = fakeLegacyHeaderSecrets({ failSave: true });
    expect(await legacy.save('notion', typed)).toBe(false);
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
      headers: { 'X-Workspace': placeholder('WORKSPACE') },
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
