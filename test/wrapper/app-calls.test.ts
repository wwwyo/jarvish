import { describe, expect, it } from 'vitest';

import type { AppSettingsNow } from '../../src/app-settings.ts';
import { AppBridge, NO_SCREEN, PANEL_SILENT } from '../../wrapper/app-calls.ts';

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

  it("passes on the panel's error", async () => {
    const seen = screens(1);
    const bridge = new AppBridge(seen);
    const settings = bridge.call('c1', { method: 'read' });
    bridge.answer('c1', seen.sent[0]?.callId ?? '', { error: 'The model is not installed.' });
    expect(await settings).toEqual({ ok: false, message: 'The model is not installed.' });
  });
});
