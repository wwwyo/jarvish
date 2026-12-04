import { afterEach, describe, expect, it } from 'vitest';

import { languageInstruction } from '../../wrapper/instructions.ts';
import { VoiceCommands, type VoiceKeeper } from '../../wrapper/voice-commands.ts';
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

const phrases = (voice: VoiceCommands) => voice.commands().map((each) => each.phrase);

describe('the voice commands', () => {
  it('start as the clear phrases only, with the name and calling kept apart', () => {
    const voice = new VoiceCommands(keeper());
    expect(voice.assistant()).toEqual({ name: 'Jarvis', calling: 'ジャービス' });
    expect(voice.commands().every((each) => each.action === 'clear')).toBe(true);
    expect(phrases(voice)).toEqual(['会話をクリア', '新しい会話', 'clear the conversation', 'new conversation']);
    expect(voice.calls()).toEqual(['ジャービス', 'Jarvis', 'ジャーヴィス', 'じゃーびす']);
    expect(new VoiceCommands(keeper('en')).assistant()).toEqual({ name: 'Jarvis', calling: 'Jarvis' });
  });

  it('give a dictionary kept before the clear command its clear phrases once, and leave it to the owner after', () => {
    const keep = keeper();
    keep.setSetting('voice-commands', JSON.stringify([{ phrase: 'ストップ', action: 'stop' }]));
    const voice = new VoiceCommands(keep);
    expect(phrases(voice)).toEqual(['会話をクリア', '新しい会話', 'clear the conversation', 'new conversation']);
    // Once the owner takes them out, they stay out.
    voice.setCommands([]);
    expect(phrases(new VoiceCommands(keep))).toEqual([]);
  });

  it('drop the stop and call phrases of a dictionary kept when the voice had those commands, and keep it so', () => {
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
    expect(voice.commands()).toEqual([{ phrase: '会話をクリア', action: 'clear' }]);
    expect(JSON.parse(keep.kept.get('voice-commands') ?? '')).toEqual(voice.commands());
  });

  it('call the assistant by its new name and calling, keeping the owner’s own phrases', () => {
    const voice = new VoiceCommands(keeper());
    voice.setCommands([...voice.commands(), { phrase: 'やり直し', action: 'clear' }]);
    voice.rename({ name: 'Friday', calling: 'フライデー' });
    expect(voice.assistant()).toEqual({ name: 'Friday', calling: 'フライデー' });
    expect(voice.calls()).toEqual(['フライデー', 'Friday']);
    expect(phrases(voice)).toContain('やり直し');

    voice.rename({ calling: 'フライディ' });
    expect(voice.calls()).toEqual(['フライディ', 'Friday']);
    voice.rename({ name: 'Edith' });
    // The calling was set apart from the name, so it stays.
    expect(voice.assistant()).toEqual({ name: 'Edith', calling: 'フライディ' });
    expect(voice.calls()).toEqual(['フライディ', 'Edith']);
  });

  it('call a new name by the name itself when no calling was set apart, and take that phrase out of the clears', () => {
    const voice = new VoiceCommands(keeper('en'));
    voice.rename({ name: 'new conversation' });
    expect(voice.assistant()).toEqual({ name: 'new conversation', calling: 'new conversation' });
    expect(phrases(voice)).not.toContain('new conversation');
    expect(voice.calls()).toEqual(['new conversation']);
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
    expect(first).toMatchObject({ name: 'Jarvis', calling: 'ジャービス', actions: ['clear'] });

    const renamed = await call(current, 'PUT', { name: 'Friday', calling: 'フライデー' });
    expect(await renamed.json()).toMatchObject({ name: 'Friday', calling: 'フライデー' });

    const edited = await call(current, 'PUT', {
      commands: [
        { phrase: 'やり直し', action: 'clear' },
        { phrase: '最初から', action: 'clear' },
      ],
    });
    expect(((await edited.json()) as { commands: unknown[] }).commands).toHaveLength(2);

    expect((await call(current, 'PUT', {})).status).toBe(400);
    expect((await call(current, 'PUT', { name: '   ' })).status).toBe(400);
    const twice = [
      { phrase: 'クリア', action: 'clear' },
      { phrase: 'くりあ ', action: 'clear' },
      { phrase: 'ｸﾘｱ', action: 'clear' },
    ];
    expect((await call(current, 'PUT', { commands: twice })).status).toBe(400);
    expect((await call(current, 'PUT', { commands: [{ phrase: 'x', action: 'sing' }] })).status).toBe(400);
    expect((await call(current, 'PUT', { commands: [{ phrase: 'ストップ', action: 'stop' }] })).status).toBe(400);
    expect((await call(current, 'PUT', { commands: [{ phrase: 'フライデー', action: 'call' }] })).status).toBe(400);
    const full = Array.from({ length: 101 }, (_, i) => ({ phrase: `clear ${i}`, action: 'clear' }));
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
