import { afterEach, describe, expect, it } from 'vitest';

import { NO_SELECTION_SCREEN, selectionAnswerBody, Selections } from '../selection.ts';
import { clientHeaders, FakeHarness, type Setup, setup } from './helpers.ts';

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

const BOUNDS = { x: 0, y: 25, width: 1280, height: 800 };

describe('the text selected in the window the user pointed at', () => {
  it('asks the panel for the selection in that window and takes its answer', async () => {
    const asked: { callId: string; pid: number }[] = [];
    const selections = new Selections({
      broadcast: (_id, event) => {
        asked.push({ callId: event.callId, pid: event.call.pid });
        return 1;
      },
    });
    const read = selections.selection('c1')(4242, BOUNDS);
    const [call] = asked;
    if (!call) throw new Error('no call');
    expect(call.pid).toBe(4242);
    expect(selections.answer('c2', call.callId, { selected: 'not this one' })).toBe(false);
    expect(selections.answer('c1', call.callId, { selected: 'Retries are idempotent.' })).toBe(true);
    expect(await read).toBe('Retries are idempotent.');
  });

  it('reads no selection when no panel is connected or the panel refuses', async () => {
    const none = new Selections({ broadcast: () => 0 });
    expect(await none.selection('c1')(1, BOUNDS)).toBeNull();
    let callId = '';
    const refusing = new Selections({
      broadcast: (_id, event) => {
        callId = event.callId;
        return 1;
      },
    });
    const read = refusing.selection('c1')(1, BOUNDS);
    refusing.answer('c1', callId, { error: 'Accessibility is off.' });
    expect(await read).toBeNull();
    expect(NO_SELECTION_SCREEN).toContain('No screen');
  });

  it("takes only the panel's answers of the right shape", async () => {
    expect(selectionAnswerBody.safeParse({ selected: null }).success).toBe(true);
    expect(selectionAnswerBody.safeParse({ selected: 'x'.repeat(12_001) }).success).toBe(false);
    expect(selectionAnswerBody.safeParse({ replaced: 'replaced' }).success).toBe(false);
    current = setup(new FakeHarness());
    const response = await current.app.request('/conversations/c1/selection-calls/nope', {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ selected: 'x' }),
    });
    expect(response.status).toBe(404);
  });
});
