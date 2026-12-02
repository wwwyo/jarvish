import { describe, expect, it } from 'vitest';
import { pickPending } from '../../app/StatusBar.tsx';

describe('the model menu', () => {
  const answering = { id: 'faux-mini', name: 'Faux mini' };

  it('calls a pick pending until the model picked is the one answering', () => {
    // Nothing picked: nothing waits.
    expect(pickPending({ switching: false, pending: false, selected: null }, answering)).toBe(false);
    // Picked in this page, before the next message.
    expect(pickPending({ switching: true, pending: false, selected: 'claude-haiku-5-5' }, answering)).toBe(true);
    // The same pick, after the page forgot it: the wrapper remembers, so the menu still says 次の発言から.
    expect(pickPending({ switching: false, pending: true, selected: null }, answering)).toBe(true);
    expect(pickPending({ switching: false, pending: true, selected: 'claude-haiku-5-5' }, answering)).toBe(true);
    // Answered: the model picked is the one answering, so the wait is over without a reload.
    expect(pickPending({ switching: false, pending: false, selected: 'faux-mini' }, answering)).toBe(false);
    // Picking the model that already answers changes nothing, however the wait is reported.
    expect(pickPending({ switching: true, pending: true, selected: 'faux-mini' }, answering)).toBe(false);
    // Claude Code's own model carries a context suffix (`claude-opus-5-5[1m]`), which is still the pick.
    expect(
      pickPending({ switching: true, pending: false, selected: 'opus-5-5' }, { id: 'opus-5-5[1m]', name: 'Opus 5.5' }),
    ).toBe(false);
    // Nothing answers yet, so no wait is claimed.
    expect(pickPending({ switching: true, pending: true, selected: null }, null)).toBe(false);
    // The default that happens to be the model that already answers: the answer's model does not change, so
    // only the wrapper can say the pick has answered, and the menu follows it rather than the model name.
    expect(pickPending({ switching: false, pending: true, selected: null }, answering)).toBe(true);
    expect(pickPending({ switching: false, pending: false, selected: null }, answering)).toBe(false);
  });
});
