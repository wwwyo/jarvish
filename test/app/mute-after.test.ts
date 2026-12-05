import { describe, expect, it } from 'vitest';

import { MuteAfterReply } from '../../app/mute-after.ts';
import type { StoredEvent } from '../../app/wrapper.ts';

function muting() {
  let mutes = 0;
  const after = new MuteAfterReply({
    mute: () => {
      mutes += 1;
    },
  });
  let seq = 0;
  const end = (turnId: string, reason = 'completed') => {
    seq += 1;
    after.event({ type: 'turn-end', turnId, reason, seq, at: '' } as StoredEvent);
  };
  return { after, end, mutes: () => mutes };
}

describe('muting because Jarvis was asked to', () => {
  it('waits for the turn to end and its reply to be read aloud', () => {
    const { after, end, mutes } = muting();
    after.speaking(true);
    after.owe('t1');
    end('t1');
    expect(mutes()).toBe(0);
    after.speaking(false);
    expect(mutes()).toBe(1);
    // Once only.
    after.speaking(true);
    after.speaking(false);
    expect(mutes()).toBe(1);
  });

  it('mutes when the turn ends with nothing left to read, as for typed words', () => {
    const { after, end, mutes } = muting();
    after.owe('t1');
    // A pause between sentences is not the end.
    after.speaking(false);
    expect(mutes()).toBe(0);
    end('t2');
    expect(mutes()).toBe(0);
    end('t1');
    expect(mutes()).toBe(1);
  });

  it('mutes at once when no turn runs and nothing is read', () => {
    const { after, mutes } = muting();
    after.owe(null);
    expect(mutes()).toBe(1);
  });

  it('drops the mute when the owner cuts in, or the turn fails or is stopped', () => {
    const cut = muting();
    cut.after.speaking(true);
    cut.after.owe('t1');
    cut.end('t1');
    cut.after.cutIn();
    cut.after.speaking(false);
    expect(cut.mutes()).toBe(0);

    for (const reason of ['failed', 'aborted']) {
      const stopped = muting();
      stopped.after.owe('t1');
      stopped.end('t1', reason);
      stopped.after.speaking(false);
      expect(stopped.mutes()).toBe(0);
    }
  });
});
