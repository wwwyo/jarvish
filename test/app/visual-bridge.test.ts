import { describe, expect, it } from 'vitest';

import { VisualBridge } from '../../app/visual-bridge.ts';
import type { WrapperClient } from '../../app/wrapper.ts';

function fakeClient() {
  const answers: { callId: string; answer: unknown }[] = [];
  const client = {
    answerVisualCall: async (callId: string, answer: unknown) => {
      answers.push({ callId, answer });
      return true;
    },
  } as unknown as WrapperClient;
  return { client, answers };
}

const call = (callId: string, visualId: string) =>
  ({ type: 'visual-call', callId, visualId, method: 'snapshot', input: {} }) as const;

describe("a window's line to its visuals", () => {
  it('answers for its own visuals and leaves the other windows to answer for theirs', async () => {
    const { client, answers } = fakeClient();
    const bridge = new VisualBridge(client, (visualId) => visualId === 'v-0000000a' || visualId === 'v-0000000b');
    bridge.register('v-0000000a', async () => ({ result: { components: [] } }));
    await bridge.handle(call('c1', 'v-0000000a'));
    // Its own, but not drawn yet: said so at once.
    await bridge.handle(call('c2', 'v-0000000b'));
    // Another window's: not answered here.
    await bridge.handle(call('c3', 'v-0000000c'));
    expect(answers.map(({ callId }) => callId)).toEqual(['c1', 'c2']);
    expect(answers[0]?.answer).toEqual({ result: { components: [] } });
    expect(answers[1]?.answer).toHaveProperty('error');
  });
});
