import { afterEach, describe, expect, it } from 'vitest';

import { languageInstruction } from '../../wrapper/instructions.ts';
import { defaultCommands, VoiceCommands, type VoiceKeeper } from '../../wrapper/voice-commands.ts';
import { clientHeaders, eventsOf, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

function keeper(language: 'ja' | 'en' = 'ja'): VoiceKeeper & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  return {
    kept,
    language: () => language,
    setting: (key) => kept.get(key) ?? null,
    setSetting: (key, value) => void kept.set(key, value),
  };
}

const phrases = (voice: VoiceCommands, action: 'clear' | 'call') =>
  voice
    .commands()
    .filter((each) => each.action === action)
    .map((each) => each.phrase);

describe('the voice commands', () => {
  it('start as the clear phrases and the ways Jarvis is called, with no stop phrase', () => {
    const voice = new VoiceCommands(keeper());
    expect(voice.assistant()).toEqual({ name: 'Jarvis', calling: 'ジャービス' });
    expect(voice.commands().map((each) => each.action)).not.toContain('stop');
    expect(phrases(voice, 'clear')).toEqual([
      '会話をクリア',
      '新しい会話',
      'clear the conversation',
      'new conversation',
    ]);
    expect(phrases(voice, 'call')).toEqual(['ジャービス', 'ジャーヴィス', 'じゃーびす', 'Jarvis']);
    expect(new VoiceCommands(keeper('en')).assistant()).toEqual({ name: 'Jarvis', calling: 'Jarvis' });
  });

  it('give a dictionary kept before the clear command its clear phrases once, and leave it to the owner after', () => {
    const keep = keeper();
    keep.setSetting(
      'voice-commands',
      JSON.stringify([
        { phrase: '新しい会話', action: 'call' },
        { phrase: 'ジャービス', action: 'call' },
      ]),
    );
    const voice = new VoiceCommands(keep);
    // A phrase the owner already uses for something else stays as it is.
    expect(phrases(voice, 'clear')).toEqual(['会話をクリア', 'clear the conversation', 'new conversation']);
    expect(phrases(voice, 'call')).toEqual(['新しい会話', 'ジャービス']);
    // Once the owner takes them out, they stay out.
    voice.setCommands(voice.commands().filter((each) => each.action !== 'clear'));
    expect(phrases(new VoiceCommands(keep), 'clear')).toEqual([]);
  });

  it('drop the stop phrases of a dictionary kept when the voice had a stop command, and keep it without them', () => {
    const keep = keeper();
    keep.setSetting(
      'voice-commands',
      JSON.stringify([
        { phrase: 'ストップ', action: 'stop' },
        { phrase: '会話をクリア', action: 'clear' },
        { phrase: 'ジャービス', action: 'call' },
      ]),
    );
    keep.setSetting('voice-commands-clear', '1');
    const voice = new VoiceCommands(keep);
    expect(voice.commands()).toEqual([
      { phrase: '会話をクリア', action: 'clear' },
      { phrase: 'ジャービス', action: 'call' },
    ]);
    expect(JSON.parse(keep.kept.get('voice-commands') ?? '')).toEqual(voice.commands());
  });

  it('move the name and the calling when the assistant is renamed, keeping the owner’s own entries', () => {
    const voice = new VoiceCommands(keeper());
    voice.setCommands([...voice.commands(), { phrase: 'やり直し', action: 'clear' }]);
    voice.rename({ name: 'Friday', calling: 'フライデー' });
    expect(voice.assistant()).toEqual({ name: 'Friday', calling: 'フライデー' });
    expect(phrases(voice, 'call')).toEqual(['フライデー', 'Friday']);
    expect(phrases(voice, 'clear')).toContain('やり直し');

    voice.rename({ calling: 'フライディ' });
    expect(phrases(voice, 'call')).toEqual(['フライディ', 'Friday']);
    voice.rename({ name: 'Edith' });
    // The calling was set apart from the name, so it stays.
    expect(voice.assistant()).toEqual({ name: 'Edith', calling: 'フライディ' });
    expect(phrases(voice, 'call')).toEqual(['フライディ', 'Edith']);
  });

  it('call a new name by the name itself when no calling was set apart, and take a phrase off its old command', () => {
    const voice = new VoiceCommands(keeper('en'));
    voice.setCommands([...voice.commands(), { phrase: 'Max', action: 'clear' }]);
    voice.rename({ name: 'Max' });
    expect(voice.assistant()).toEqual({ name: 'Max', calling: 'Max' });
    expect(voice.commands().filter((each) => each.phrase === 'Max')).toEqual([{ phrase: 'Max', action: 'call' }]);
    expect(defaultCommands(voice.assistant()).filter((each) => each.action === 'call')).toEqual([
      { phrase: 'Max', action: 'call' },
    ]);
  });

  it('call the assistant by a name that was a clear phrase, in the defaults too', () => {
    const voice = new VoiceCommands(keeper('en'));
    voice.rename({ name: 'new conversation' });
    const defaults = defaultCommands(voice.assistant());
    expect(defaults.filter((each) => each.phrase === 'new conversation')).toEqual([
      { phrase: 'new conversation', action: 'call' },
    ]);
    expect(defaults.filter((each) => each.action === 'clear').map((each) => each.phrase)).toContain('会話をクリア');
    voice.setCommands(defaults);
    expect(voice.calls()).toContain('new conversation');
  });

  it('keep nothing of a rename the dictionary has no room for', () => {
    const k = keeper();
    const voice = new VoiceCommands(k);
    const full = Array.from({ length: 100 }, (_, i) => ({ phrase: `clear ${i}`, action: 'clear' as const }));
    voice.setCommands(full);
    expect(voice.rename({ name: 'Friday', calling: 'フライデー' })).toBe(false);
    expect(voice.assistant()).toEqual({ name: 'Jarvis', calling: 'ジャービス' });
    expect(voice.commands()).toEqual(full);
    voice.setCommands(full.slice(0, 98));
    expect(voice.rename({ name: 'Friday', calling: 'フライデー' })).toBe(true);
    expect(voice.calls()).toEqual(['フライデー', 'Friday']);
  });

  it('tell the model the name only when the owner gave one', () => {
    expect(languageInstruction('ja', { name: 'Jarvis', calling: 'ジャービス' })).not.toContain('named you');
    expect(languageInstruction('ja', { name: 'Friday', calling: 'フライデー' })).toContain(
      'The user named you "Friday" and calls you "フライデー"',
    );
  });
});

describe('the assistant route', () => {
  let current: Setup | null = null;
  afterEach(async () => {
    await current?.cleanup();
    current = null;
  });

  const call = (s: Setup, method: string, body?: unknown, headers = clientHeaders()) =>
    s.app.request('/assistant', { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

  it('needs the install token', async () => {
    current = setup(new FakeHarness());
    expect((await call(current, 'GET', undefined, { host: HOST })).status).toBe(401);
    expect((await call(current, 'GET', undefined, clientHeaders({ host: 'evil.example' }))).status).toBe(403);
  });

  it('answers and changes the name, the calling and the dictionary, and refuses what is not one', async () => {
    current = setup(new FakeHarness());
    const first = (await (await call(current, 'GET')).json()) as { name: string; commands: unknown[] };
    expect(first).toMatchObject({ name: 'Jarvis', calling: 'ジャービス', actions: ['clear', 'call'] });

    const renamed = await call(current, 'PUT', { name: 'Friday', calling: 'フライデー' });
    expect(await renamed.json()).toMatchObject({ name: 'Friday', calling: 'フライデー' });

    const edited = await call(current, 'PUT', {
      commands: [
        { phrase: 'やり直し', action: 'clear' },
        { phrase: 'フライデー', action: 'call' },
      ],
    });
    expect(((await edited.json()) as { commands: unknown[] }).commands).toHaveLength(2);

    expect((await call(current, 'PUT', {})).status).toBe(400);
    expect((await call(current, 'PUT', { name: '   ' })).status).toBe(400);
    const twice = [
      { phrase: 'クリア', action: 'clear' },
      { phrase: 'くりあ ', action: 'call' },
      { phrase: 'ｸﾘｱ', action: 'clear' },
    ];
    expect((await call(current, 'PUT', { commands: twice })).status).toBe(400);
    expect((await call(current, 'PUT', { commands: [{ phrase: 'x', action: 'sing' }] })).status).toBe(400);
    expect((await call(current, 'PUT', { commands: [{ phrase: 'ストップ', action: 'stop' }] })).status).toBe(400);
    const full = Array.from({ length: 100 }, (_, i) => ({ phrase: `clear ${i}`, action: 'clear' }));
    expect((await call(current, 'PUT', { name: 'Edith', commands: full })).status).toBe(400);
    expect(await (await call(current, 'GET')).json()).toMatchObject({ name: 'Friday' });
  });

  it('gives the harness the new name and answers a question called by it', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    await call(current, 'PUT', { name: 'Friday', calling: 'フライデー' });
    const answers: (string | null)[] = [];
    let askedYet = false;
    harness.onSend = (context) => {
      askedYet = true;
      void context
        .ask({
          kind: 'permission',
          question: 'いいですか？',
          options: [
            { id: 'allow', label: '許可' },
            { id: 'deny', label: '許可しない' },
          ],
        })
        .then((choice) => answers.push(choice));
    };
    await current.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'やって', key: 'k1' }),
    });
    await waitFor(() => askedYet && eventsOf(current?.store as Setup['store'], 'c1').some((e) => e.type === 'ask'));
    expect(harness.contexts[0]?.assistant?.()).toEqual({ name: 'Friday', calling: 'フライデー' });
    const answer = await current.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'フライデー、許可', key: 'k2' }),
    });
    expect(await answer.json()).toMatchObject({ choice: 'allow' });
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual(['allow']);
  });
});
