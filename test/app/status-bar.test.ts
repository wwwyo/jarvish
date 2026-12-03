import { describe, expect, it } from 'vitest';

import { pickPending } from '../../app/StatusBar.tsx';

describe('the model menu', () => {
  const answering = { id: 'faux-mini', name: 'Faux mini' };

  it('calls a pick pending until the model picked is the one answering', () => {
    // Nothing picked: nothing waits.
    expect(pickPending({ pending: false, selected: null }, answering)).toBe(false);
    // Picked and not answered yet: the wrapper says so, and the menu says 次の発言から.
    expect(pickPending({ pending: true, selected: null }, answering)).toBe(true);
    expect(pickPending({ pending: true, selected: 'claude-haiku-5-5' }, answering)).toBe(true);
    // Answered: the wrapper settled it, so the wait is over without a reload.
    expect(pickPending({ pending: false, selected: null }, answering)).toBe(false);
    expect(pickPending({ pending: false, selected: 'claude-haiku-5-5' }, answering)).toBe(false);
    // Picking the model that already answers changes nothing, however the wait is reported.
    expect(pickPending({ pending: true, selected: 'faux-mini' }, answering)).toBe(false);
    // Claude Code's own model carries a context suffix (`claude-opus-5-5[1m]`), which is still the pick.
    expect(pickPending({ pending: true, selected: 'opus-5-5' }, { id: 'opus-5-5[1m]', name: 'Opus 5.5' })).toBe(false);
    // Nothing answers yet, so no wait is claimed.
    expect(pickPending({ pending: true, selected: null }, null)).toBe(false);
  });
});
