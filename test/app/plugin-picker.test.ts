import { describe, expect, it } from 'vitest';

import { carrying, flatList, picksOf } from '../../app/PluginPicker.tsx';
import { folderName } from '../../app/SettingsConnectors.tsx';
import type { PluginsView } from '../../app/wrapper.ts';

const view: PluginsView = {
  harness: 'claude-code',
  chosen: false,
  offered: [
    {
      key: 'memory',
      plugin: 'memory',
      marketplace: 'wwwyo/memory',
      withoutAsking: true,
      on: true,
      byDefault: true,
      installed: false,
    },
  ],
  owned: [
    { id: 'formatter@tools', name: 'formatter', marketplace: 'tools', on: false },
    { id: 'notes@tools', name: 'notes', marketplace: 'tools', on: true },
  ],
};

describe('the plugin picks', () => {
  it('are what the view shows on: memory by default, carried ones only when ticked', () => {
    expect(picksOf(view)).toEqual({ offered: ['memory'], carried: ['notes@tools'] });
  });

  it('carry over what the owner turned on and keep the memory plugin as it is', () => {
    expect(carrying(view, ['formatter@tools', 'notes@tools'])).toEqual({
      offered: ['memory'],
      carried: ['formatter@tools', 'notes@tools'],
    });
    const off: PluginsView = { ...view, chosen: true, offered: [{ ...view.offered[0], on: false }] } as PluginsView;
    expect(carrying(off, [])).toEqual({ offered: [], carried: [] });
  });

  it('keep the ones checked by default until the owner has chosen', () => {
    const fresh: PluginsView = { ...view, offered: [{ ...view.offered[0], on: false }] } as PluginsView;
    expect(picksOf(fresh).offered).toEqual(['memory']);
  });
});

describe("the settings window's plugin list", () => {
  it('is every plugin in one list by name, wherever it came from', () => {
    const rows = flatList({
      ...view,
      owned: [...view.owned, { id: 'langfuse@obs', name: 'langfuse', marketplace: 'obs', on: false }],
    });
    expect(rows.map((row) => [row.kind, row.name])).toEqual([
      ['owned', 'formatter'],
      ['owned', 'langfuse'],
      ['offered', 'memory'],
      ['owned', 'notes'],
    ]);
  });

  it('names an added plugin folder by its last part', () => {
    expect(folderName('/Users/me/plugins/notes')).toBe('notes');
    expect(folderName('/Users/me/plugins/notes/')).toBe('notes');
  });
});
