import { afterEach, describe, expect, it, vi } from 'vitest';

import { FrameBridge } from '../../app/frame-bridge.ts';
import type { WrapperClient } from '../../app/wrapper.ts';

function fakeClient() {
  const answers: { callId: string; answer: unknown }[] = [];
  const client = {
    answerFrameCall: async (callId: string, answer: unknown) => {
      answers.push({ callId, answer });
      return true;
    },
  } as unknown as WrapperClient;
  return { client, answers };
}

const call = (callId: string, frameId: string, space = 'weather') =>
  ({ type: 'frame-call', callId, space, frameId, method: 'snapshot', input: {} }) as const;

afterEach(() => {
  vi.useRealTimers();
});

describe("a space window's line to its frames", () => {
  it('answers for its own space once, and leaves the other spaces to their windows', async () => {
    const { client, answers } = fakeClient();
    const bridge = new FrameBridge(client, 'weather');
    bridge.register('f-0000000a', async () => ({ result: { components: [] } }));
    await bridge.handle(call('c1', 'f-0000000a'));
    await bridge.handle(call('c1', 'f-0000000a'));
    await bridge.handle(call('c2', 'f-0000000a', 'budget'));
    expect(answers).toEqual([{ callId: 'c1', answer: { result: { components: [] } } }]);
  });

  it('waits for a frame of its space that is still being drawn, and gives up after a while', async () => {
    vi.useFakeTimers();
    const { client, answers } = fakeClient();
    const bridge = new FrameBridge(client, 'weather');
    const drawn = bridge.handle(call('c1', 'f-0000000a'));
    const never = bridge.handle(call('c2', 'f-0000000b'));
    bridge.register('f-0000000a', async () => ({ result: 1 }));
    await drawn;
    expect(answers).toEqual([{ callId: 'c1', answer: { result: 1 } }]);
    await vi.advanceTimersByTimeAsync(10_000);
    await never;
    expect(answers.at(-1)).toEqual({ callId: 'c2', answer: { error: 'This frame is not drawn in its space.' } });
  });

  it('refuses an answer too large to pass on', async () => {
    const { client, answers } = fakeClient();
    const bridge = new FrameBridge(client, 'weather');
    bridge.register('f-0000000a', async () => ({ result: 'x'.repeat(200_001) }));
    await bridge.handle(call('c1', 'f-0000000a'));
    expect(answers[0]?.answer).toEqual({ error: "The frame's answer is too large. Narrow it with frame_query." });
  });
});
