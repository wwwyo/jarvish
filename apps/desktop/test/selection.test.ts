import { describe, expect, it } from 'vitest';

import { answerSelectionCall } from '../app/selection.ts';

const CALL = { pid: 4242, bounds: { x: 0, y: 25, width: 1280, height: 800 } };

describe('the selection the panel reads for screen_look', () => {
  it('answers with the text selected in the window it was asked about', async () => {
    const asked: unknown[] = [];
    const answer = await answerSelectionCall(CALL, async (call) => {
      asked.push(call);
      return 'Retries are idempotent.';
    });
    expect(asked).toEqual([CALL]);
    expect(answer).toEqual({ selected: 'Retries are idempotent.' });
  });

  it('answers no selection, or why it could not read one', async () => {
    expect(await answerSelectionCall(CALL, async () => null)).toEqual({ selected: null });
    expect(
      await answerSelectionCall(CALL, async () => {
        throw new Error('only the panel reads the selection');
      }),
    ).toEqual({ error: 'only the panel reads the selection' });
  });
});
