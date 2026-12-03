import { describe, expect, it } from 'vitest';

import { carrying, picksOf } from '../../app/PluginPicker.tsx';
import type { PluginsView } from '../../app/wrapper.ts';

const view: PluginsView = {
  harness: 'claude-code',
  chosen: false,
  offered: [
    {
      key: 'memory',
      plugin: 'seahorse',
      marketplace: 'wwwyo/seahorse',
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
    const off: PluginsView = { ...view, offered: [{ ...view.offered[0], on: false }] } as PluginsView;
    expect(carrying(off, [])).toEqual({ offered: [], carried: [] });
  });
});
