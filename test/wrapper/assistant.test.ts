import { afterEach, describe, expect, it } from 'vitest';

import { type AssistantKeeper, AssistantNames } from '../../wrapper/assistant.ts';
import { languageInstruction } from '../../wrapper/instructions.ts';
import { clientHeaders, eventsOf, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

function keeper(language: 'ja' | 'en' = 'ja'): AssistantKeeper & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  return {
    kept,
    language: () => language,
    setting: (key) => kept.get(key) ?? null,
    setSetting: (key, value) => void kept.set(key, value),
    removeSetting: (key) => void kept.delete(key),
  };
}

describe('the assistant', () => {
  it('is Jarvis until renamed, called the way the language says it', () => {
    const names = new AssistantNames(keeper());
    expect(names.assistant()).toEqual({ name: 'Jarvis', calling: 'ジャービス' });
    expect(names.calls()).toEqual(['ジャービス', 'Jarvis', 'ジャーヴィス', 'じゃーびす']);
    expect(new AssistantNames(keeper('en')).assistant()).toEqual({ name: 'Jarvis', calling: 'Jarvis' });
  });

  it('lets go of the voice command dictionary kept when the voice had commands', () => {
    const keep = keeper();
    keep.setSetting('voice-commands', JSON.stringify([{ phrase: '会話をクリア', action: 'clear' }]));
    keep.setSetting('voice-commands-clear', '1');
    keep.setSetting('assistant-name', 'Friday');
    const names = new AssistantNames(keep);
    expect([...keep.kept.keys()]).toEqual(['assistant-name']);
    expect(names.assistant()).toEqual({ name: 'Friday', calling: 'Friday' });
  });

  it('is called by its new name and calling', () => {
    const names = new AssistantNames(keeper());
    names.rename({ name: 'Friday', calling: 'フライデー' });
    expect(names.assistant()).toEqual({ name: 'Friday', calling: 'フライデー' });
    expect(names.calls()).toEqual(['フライデー', 'Friday']);

    names.rename({ calling: 'フライディ' });
    expect(names.calls()).toEqual(['フライディ', 'Friday']);
    names.rename({ name: 'Edith' });
    expect(names.assistant()).toEqual({ name: 'Edith', calling: 'フライディ' });
    expect(names.calls()).toEqual(['フライディ', 'Edith']);
  });

  it('is called by a new name itself when no calling was set apart', () => {
    const names = new AssistantNames(keeper('en'));
    names.rename({ name: 'Friday' });
    expect(names.assistant()).toEqual({ name: 'Friday', calling: 'Friday' });
    expect(names.calls()).toEqual(['Friday']);
  });

  it('tells the model the name only when the owner gave one', () => {
    expect(languageInstruction('ja', { name: 'Jarvis', calling: 'ジャービス' })).not.toContain('named you');
    expect(languageInstruction('ja', { name: 'Friday', calling: 'フライデー' })).toContain(
      'The user named you "Friday" and calls you "フライデー"',
    );
  });

  it('has Jarvis call itself 私 in Japanese', () => {
    expect(languageInstruction('ja')).toContain('Call yourself 私');
    expect(languageInstruction('en')).not.toContain('Call yourself');
  });
});

describe('the assistant setting', () => {
  let current: Setup | null = null;
  afterEach(async () => {
    await current?.cleanup();
    current = null;
  });

  const read = async (s: Setup, headers = clientHeaders()) => s.app.request('/settings', { headers });
  const put = (s: Setup, value: unknown, headers = clientHeaders()) =>
    s.app.request('/settings/assistant', {
      method: 'PUT',
      headers,
      body: JSON.stringify(value === undefined ? {} : { value }),
    });
  const shown = async (s: Setup) => ((await (await read(s)).json()) as { assistant: unknown }).assistant;

  it('needs the install token', async () => {
    current = setup(new FakeHarness());
    expect((await read(current, { host: HOST })).status).toBe(401);
    expect((await read(current, clientHeaders({ host: 'evil.example' }))).status).toBe(403);
    expect((await put(current, { name: 'Friday' }, { host: HOST })).status).toBe(401);
  });

  it('answers and changes the name and the calling, and refuses what is not one', async () => {
    current = setup(new FakeHarness());
    expect(await shown(current)).toEqual({ name: 'Jarvis', calling: 'ジャービス' });
    const renamed = await put(current, { name: 'Friday', calling: 'フライデー' });
    expect(await renamed.json()).toEqual({ value: { name: 'Friday', calling: 'フライデー' } });
    expect((await put(current, undefined)).status).toBe(400);
    expect((await put(current, { name: '   ' })).status).toBe(400);
    expect((await put(current, { name: '、、' })).status).toBe(400);
    expect((await put(current, { calling: 'x'.repeat(31) })).status).toBe(400);
    expect(await shown(current)).toEqual({ name: 'Friday', calling: 'フライデー' });
  });

  it('gives the harness the new name and answers a question called by it', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    await put(current, { name: 'Friday', calling: 'フライデー' });
    const answers: (string | null)[] = [];
    let askedYet = false;
    harness.onSend = (context) => {
      askedYet = true;
      void context
        .action({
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
    await waitFor(() => askedYet && eventsOf(current?.store as Setup['store'], 'c1').some((e) => e.type === 'action'));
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
