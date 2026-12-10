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
  it('mutes as soon as the turn that asked ends, once', () => {
    const { after, end, mutes } = muting();
    after.owe('t1');
    expect(mutes()).toBe(0);
    end('t2');
    expect(mutes()).toBe(0);
    end('t1');
    expect(mutes()).toBe(1);
    end('t1');
    expect(mutes()).toBe(1);
  });

  it('mutes at once when no turn runs', () => {
    const { after, mutes } = muting();
    after.owe(null);
    expect(mutes()).toBe(1);
  });

  it('drops the mute when the turn fails or is stopped', () => {
    for (const reason of ['failed', 'aborted']) {
      const stopped = muting();
      stopped.after.owe('t1');
      stopped.end('t1', reason);
      expect(stopped.mutes()).toBe(0);
    }
  });
});
