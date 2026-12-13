import { describe, expect, it } from 'vitest';

import type { AppSettingsNow } from '../../src/app-settings.ts';
import type { Seen, SeenRead } from '../../src/seen.ts';
import { AppBridge, NO_SCREEN, PANEL_ODD, PANEL_SILENT } from '../../wrapper/app-calls.ts';

const SEEN: Seen = { pid: 42, app: 'Safari', window: 'Docs', pointer: { x: 10, y: 20 } };
const READ: SeenRead = { selection: 'hello', under: null, window: 'Docs' };

const NOW: AppSettingsNow = {
  values: { transcription_model: 'parakeet', start_at_login: false },
  models: [{ id: 'parakeet', name: 'Parakeet', installed: true }],
};

function screens(listening: number) {
  const sent: { conversationId: string; callId: string }[] = [];
  return {
    sent,
    broadcast(conversationId: string, event: { callId: string }) {
      sent.push({ conversationId, callId: event.callId });
      return listening;
    },
  };
}

describe('calls from Jarvis to the panel for the settings kept in the app', () => {
  it('fails at once when no screen is connected', async () => {
    expect(await new AppBridge(screens(0)).call('c1', { method: 'read' })).toEqual({ ok: false, message: NO_SCREEN });
  });

  it('gives up when the panel does not answer in time', async () => {
    expect(await new AppBridge(screens(1), 10).call('c1', { method: 'read' })).toEqual({
      ok: false,
      message: PANEL_SILENT,
    });
  });

  it("takes the panel's answer only for its own conversation's call, once", async () => {
    const seen = screens(1);
    const bridge = new AppBridge(seen);
    const reply = bridge.call('c1', { method: 'read' });
    const callId = seen.sent[0]?.callId ?? '';
    expect(bridge.answer('c2', callId, { now: NOW })).toBe(false);
    expect(bridge.answer('c1', callId, { now: NOW })).toBe(true);
    expect(bridge.answer('c1', callId, { now: NOW })).toBe(false);
    expect(await reply).toEqual({ ok: true, now: NOW });
  });

  it("passes on the panel's error, and refuses an answer to another kind of call", async () => {
    const seen = screens(1);
    const bridge = new AppBridge(seen);
    const settings = bridge.call('c1', { method: 'read' });
    const look = bridge.call('c1', { method: 'look', seen: SEEN, image: false });
    const [readId, lookId] = seen.sent.map((sent) => sent.callId);
    bridge.answer('c1', readId ?? '', { look: { read: READ } });
    bridge.answer('c1', lookId ?? '', { error: 'Screen Recording is not allowed.' });
    expect(await settings).toEqual({ ok: false, message: PANEL_ODD });
    expect(await look).toEqual({ ok: false, message: 'Screen Recording is not allowed.' });
  });

  it('gives a look call what the panel read', async () => {
    const seen = screens(1);
    const bridge = new AppBridge(seen);
    const look = bridge.call('c1', { method: 'look', seen: SEEN, image: false });
    bridge.answer('c1', seen.sent[0]?.callId ?? '', { look: { read: READ } });
    expect(await look).toEqual({ ok: true, look: { read: READ } });
  });
});
