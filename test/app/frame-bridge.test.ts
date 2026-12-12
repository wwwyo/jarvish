import { describe, expect, it } from 'vitest';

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

const call = (callId: string, frameId: string) =>
  ({ type: 'frame-call', callId, frameId, method: 'snapshot', input: {} }) as const;

describe("a window's line to its frames", () => {
  it('answers for its own frames and leaves the other windows to answer for theirs', async () => {
    const { client, answers } = fakeClient();
    const bridge = new FrameBridge(client, (frameId) => frameId === 'v-0000000a' || frameId === 'v-0000000b');
    bridge.register('v-0000000a', async () => ({ result: { components: [] } }));
    await bridge.handle(call('c1', 'v-0000000a'));
    await bridge.handle(call('c2', 'v-0000000b'));
    await bridge.handle(call('c3', 'v-0000000c'));
    expect(answers.map(({ callId }) => callId)).toEqual(['c1', 'c2']);
    expect(answers[0]?.answer).toEqual({ result: { components: [] } });
    expect(answers[1]?.answer).toHaveProperty('error');
  });
});
