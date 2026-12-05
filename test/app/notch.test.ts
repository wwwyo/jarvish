import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { glassPane, NOTCH_CONTROLS, opensOnClick, retryDelay, signalOf } from '../../app/notch.ts';

describe('the notch', () => {
  it('tries the voice again, less often the longer it stays away', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map(retryDelay)).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(retryDelay(-1)).toBe(2_000);
  });
});

describe('the glass under the card', () => {
  const card = { x: 10, y: 0, width: 400, height: 260 };

  it('starts a corner above the bottom of the black top row and ends at the card', () => {
    expect(glassPane(card, 37, 24)).toEqual({ x: 10, y: 13, width: 400, height: 247, radius: 24 });
  });

  it('never starts above the card', () => {
    expect(glassPane(card, 10, 24)).toEqual({ x: 10, y: 0, width: 400, height: 260, radius: 24 });
  });

  it('draws none without a card under the row, or from broken sizes', () => {
    expect(glassPane({ ...card, height: 37 }, 37, 24)).toBeNull();
    expect(glassPane({ ...card, width: 0 }, 37, 24)).toBeNull();
    expect(glassPane(card, 37, Number.NaN)).toBeNull();
  });
});

describe('the signal, which says every state by its motion alone', () => {
  const base = { connected: true, orb: 'idle', voice: 'on', muted: false, hearing: false } as const;

  it('puts what Jarvis is doing before what the voice is doing', () => {
    expect(signalOf({ ...base, connected: false })).toBe('offline');
    expect(signalOf({ ...base, orb: 'waiting', hearing: true })).toBe('waiting');
    expect(signalOf({ ...base, orb: 'thinking', voice: 'away' })).toBe('thinking');
    expect(signalOf({ ...base, orb: 'working' })).toBe('working');
    expect(signalOf({ ...base, orb: 'answering', muted: true })).toBe('answering');
  });

  it('shows the voice while Jarvis does nothing', () => {
    expect(signalOf(base)).toBe('listening');
    expect(signalOf({ ...base, hearing: true })).toBe('hearing');
    expect(signalOf({ ...base, muted: true })).toBe('muted');
    expect(signalOf({ ...base, voice: 'muted' })).toBe('muted');
    expect(signalOf({ ...base, voice: 'joining' })).toBe('starting');
    expect(signalOf({ ...base, voice: 'preparing' })).toBe('starting');
    for (const voice of ['away', 'denied', 'unsupported'] as const) expect(signalOf({ ...base, voice })).toBe('deaf');
  });

  it('stands still for a moment once the owner has finished, before Jarvis thinks', () => {
    expect(signalOf({ ...base, heard: true })).toBe('heard');
    expect(signalOf({ ...base, heard: true, orb: 'thinking' })).toBe('heard');
    expect(signalOf({ ...base, heard: true, orb: 'working' })).toBe('heard');
    // Jarvis already speaking, or waiting on the owner, shows at once.
    expect(signalOf({ ...base, heard: true, orb: 'answering' })).toBe('answering');
    expect(signalOf({ ...base, heard: true, orb: 'waiting' })).toBe('waiting');
    expect(signalOf({ ...base, heard: true, connected: false })).toBe('offline');
  });

  it('nods once when Jarvis answers with a reaction instead of words', () => {
    expect(signalOf({ ...base, reacted: true })).toBe('reacted');
    expect(signalOf({ ...base, reacted: true, orb: 'thinking', heard: true })).toBe('reacted');
    // The owner talking again, Jarvis reading aloud or waiting on them comes first.
    expect(signalOf({ ...base, reacted: true, hearing: true })).toBe('hearing');
    expect(signalOf({ ...base, reacted: true, speaking: true })).toBe('answering');
    expect(signalOf({ ...base, reacted: true, orb: 'waiting' })).toBe('waiting');
    expect(signalOf({ ...base, reacted: true, connected: false })).toBe('offline');
  });

  it("follows Jarvis's voice whenever it reads aloud, past its turn and while it works a step", () => {
    expect(signalOf({ ...base, speaking: true })).toBe('answering');
    expect(signalOf({ ...base, orb: 'working', speaking: true })).toBe('answering');
    expect(signalOf({ ...base, orb: 'thinking', speaking: true })).toBe('answering');
    // Waiting on the owner, or not connected, still shows as such.
    expect(signalOf({ ...base, orb: 'waiting', speaking: true })).toBe('waiting');
    expect(signalOf({ ...base, connected: false, speaking: true })).toBe('offline');
  });
});

describe('a click on the closed notch', () => {
  // A stand-in for the clicked element: inside the controls or not.
  const at = (inControls: boolean) => ({
    closest: (selector: string) => (inControls && selector === NOTCH_CONTROLS ? {} : null),
  });

  it('opens the card from anywhere but the controls', () => {
    expect(opensOnClick(false, at(false))).toBe(true);
    expect(opensOnClick(false, null)).toBe(true);
  });

  it('leaves the notch closed for a click on the microphone, which only mutes', () => {
    expect(opensOnClick(false, at(true))).toBe(false);
  });

  it('does nothing once the card is open', () => {
    expect(opensOnClick(true, at(false))).toBe(false);
  });

  it('keeps the controls clickable while closed, so the click reaches the microphone and not the notch', () => {
    // pointer-events: none on the closed notch's controls sent a click on the microphone through to the notch,
    // which opened it, and the microphone never heard it.
    const css = readFileSync(new URL('../../app/styles.css', import.meta.url), 'utf8');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const blocking = rules.filter(
      ([, selector, body]) => /notch-control/.test(selector ?? '') && /pointer-events:\s*none/.test(body ?? ''),
    );
    expect(blocking.map(([, selector]) => selector?.trim())).toEqual([]);
  });
});
