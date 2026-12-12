import { describe, expect, it } from 'vitest';

import type { LiveEvent } from '../../wrapper/events.ts';
import { FrameBridge } from '../../wrapper/frames.ts';

function bridge(listening = 1, timeoutMs = 1_000) {
  const sent: LiveEvent[] = [];
  return {
    sent,
    frames: new FrameBridge((event) => {
      sent.push(event);
      return listening;
    }, timeoutMs),
  };
}

describe('the frame bridge', () => {
  it('asks the space for an answer and hands it back', async () => {
    const { sent, frames } = bridge();
    const answer = frames.call('weather', 'f-0000000a', 'snapshot', {});
    const call = sent[0];
    expect(call).toMatchObject({ type: 'frame-call', space: 'weather', frameId: 'f-0000000a', method: 'snapshot' });
    if (call?.type !== 'frame-call') throw new Error('no call');
    expect(frames.waiting('weather').map((it) => it.callId)).toEqual([call.callId]);
    expect(frames.waiting('other')).toEqual([]);
    expect(frames.answer(call.callId, { ok: true, result: { ok: 1 } })).toBe(true);
    expect(await answer).toEqual({ ok: true, result: { ok: 1 } });
    expect(frames.waiting('weather')).toEqual([]);
    expect(frames.answer(call.callId, { ok: true, result: null })).toBe(false);
  });

  it('says so when Jarvis is not open', async () => {
    const { frames } = bridge(0);
    expect(await frames.call('weather', 'f-0000000a', 'snapshot', {})).toEqual({
      ok: false,
      message: 'Jarvis is not open, so the frame cannot be reached.',
    });
  });

  it('gives up when the space does not answer', async () => {
    const { frames } = bridge(1, 10);
    const answer = await frames.call('weather', 'f-0000000a', 'snapshot', {});
    expect(answer.ok).toBe(false);
    expect(frames.waiting('weather')).toEqual([]);
  });

  it("keeps a drawing's errors until it is redrawn", () => {
    const { frames } = bridge();
    frames.failed('f-0000000a', ['render is not defined (line 12)']);
    frames.failed('f-0000000a', ['HTTP 403', 'render is not defined (line 12)']);
    expect(frames.errorsOf('f-0000000a')).toEqual(['render is not defined (line 12)', 'HTTP 403']);
    frames.forget('f-0000000a');
    expect(frames.errorsOf('f-0000000a')).toEqual([]);
  });
});
