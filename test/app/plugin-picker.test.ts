import { describe, expect, it } from 'vitest';

import { picksOf, toggled, withDefaults } from '../../app/PluginPicker.tsx';
import type { PluginsView } from '../../app/wrapper.ts';

const view: PluginsView = {
  harness: 'claude-code',
  chosen: false,
  offered: [{ key: 'memory', plugin: 'seahorse', on: true, byDefault: true, installed: false }],
  owned: [
    { id: 'formatter@tools', name: 'formatter', marketplace: 'tools', on: false },
    { id: 'notes@tools', name: 'notes', marketplace: 'tools', on: true },
  ],
};

describe('the plugin picks', () => {
  it('are what the view shows on: memory by default, carried ones only when ticked', () => {
    expect(picksOf(view)).toEqual({ offered: ['memory'], carried: ['notes@tools'] });
  });

  it('turn one plugin on or off and leave the rest', () => {
    const picks = picksOf(view);
    expect(toggled(picks, 'offered', 'memory', false)).toEqual({ offered: [], carried: ['notes@tools'] });
    expect(toggled(picks, 'carried', 'formatter@tools', true)).toEqual({
      offered: ['memory'],
      carried: ['notes@tools', 'formatter@tools'],
    });
    expect(toggled(picks, 'carried', 'notes@tools', true).carried).toEqual(['notes@tools']);
  });

  it('start the first-run steps with what is checked by default, and nothing carried over added', () => {
    const fresh: PluginsView = { ...view, offered: [{ ...view.offered[0], on: false }] } as PluginsView;
    expect(picksOf(withDefaults(fresh))).toEqual({ offered: ['memory'], carried: ['notes@tools'] });
  });
});
