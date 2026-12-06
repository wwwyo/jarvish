import { describe, expect, it } from 'vitest';

import { flatList, picksOf } from '../../app/PluginPicker.tsx';
import { folderName } from '../../app/SettingsConnectors.tsx';
import type { PluginsView } from '../../app/wrapper.ts';

const view: PluginsView = {
  harness: 'claude-code',
  chosen: false,
  owned: [
    { id: 'notes@tools', name: 'notes', marketplace: 'tools', on: true },
    { id: 'formatter@tools', name: 'formatter', marketplace: 'tools', on: false },
  ],
};

describe('the plugin picks', () => {
  it('are the carried plugins the view shows on', () => {
    expect(picksOf(view)).toEqual({ carried: ['notes@tools'] });
  });
});

describe("the settings window's plugin list", () => {
  it('is every plugin in one list by name', () => {
    const rows = flatList({
      ...view,
      owned: [...view.owned, { id: 'langfuse@obs', name: 'langfuse', marketplace: 'obs', on: false }],
    });
    expect(rows.map((row) => row.name)).toEqual(['formatter', 'langfuse', 'notes']);
  });

  it('names an added plugin folder by its last part', () => {
    expect(folderName('/Users/me/plugins/notes')).toBe('notes');
    expect(folderName('/Users/me/plugins/notes/')).toBe('notes');
  });
});
