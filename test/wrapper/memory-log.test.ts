import { describe, expect, it } from 'vitest';

import type { JarvisEvent } from '../../wrapper/events.ts';
import { type MemoryLine, MemoryLog } from '../../wrapper/memory-log.ts';

function kept() {
  const lines: MemoryLine[] = [];
  const log = new MemoryLog({ write: (line) => void lines.push(line) });
  const feed = (events: JarvisEvent[], conversation = 'c1') => {
    for (const event of events) log.observe(conversation, event);
  };
  return { log, lines, feed };
}

describe('what goes in the raw log', () => {
  it('keeps what the owner said and the whole reply, its parts around steps as paragraphs', () => {
    const { lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: '明日の天気は？' },
      { type: 'text-delta', turnId: 't1', text: '調べます。' },
      { type: 'text-end', turnId: 't1' },
      { type: 'tool', turnId: 't1', phase: 'start', toolUseId: 'u1', name: 'WebSearch', label: '検索' },
      { type: 'text-delta', turnId: 't1', text: '明日は晴れ' },
      { type: 'text-delta', turnId: 't1', text: 'です。' },
      { type: 'turn-end', turnId: 't1', reason: 'completed' },
    ] as JarvisEvent[]);
    expect(lines).toEqual([
      { speaker: 'user', text: '明日の天気は？', conversation: 'c1' },
      { speaker: 'assistant', text: '調べます。\n\n明日は晴れです。', conversation: 'c1' },
    ]);
  });

  it('keeps a link Jarvis gave as its words and its address, plain', () => {
    const { lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: 'ドキュメントどこ？' },
      { type: 'text-delta', turnId: 't1', text: '[ドキュメント](https://example.com/docs) にあります。' },
      { type: 'turn-end', turnId: 't1', reason: 'completed' },
    ] as JarvisEvent[]);
    expect(lines.at(-1)).toEqual({
      speaker: 'assistant',
      text: 'ドキュメント (https://example.com/docs) にあります。',
      conversation: 'c1',
    });
  });

  it('keeps words said to a question, and a reply the owner cut off', () => {
    const { lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: 'ファイルを消して' },
      { type: 'action-closed', actionId: 'a1', choice: 'allow', by: 'person', heard: 'いいよ' },
      { type: 'action-closed', actionId: 'a2', choice: null, by: 'words', heard: 'やっぱり別のにして' },
      { type: 'action-closed', actionId: 'a3', choice: 'allow', by: 'person' },
      { type: 'action-closed', actionId: 'a4', choice: null, by: 'person', heard: '今日の予定は' },
      { type: 'text-delta', turnId: 't1', text: '消しま' },
      { type: 'turn-end', turnId: 't1', reason: 'aborted' },
      { type: 'turn-start', turnId: 't2', text: '今日の予定は' },
      { type: 'turn-end', turnId: 't2', reason: 'failed' },
    ]);
    expect(lines.map((line) => [(line as { speaker: string }).speaker, (line as { text: string }).text])).toEqual([
      ['user', 'ファイルを消して'],
      ['user', 'いいよ'],
      ['user', 'やっぱり別のにして'],
      ['assistant', '消しま'],
      ['user', '今日の予定は'],
    ]);
  });

  it('keeps words said while Jarvis worked, in the order they came', () => {
    const { lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: 'ファイルを整理して' },
      { type: 'text-delta', turnId: 't1', text: '整理します。' },
      { type: 'turn-add', turnId: 't1', text: '画像は残して' },
      { type: 'text-delta', turnId: 't1', text: '画像は残しました。' },
      { type: 'turn-end', turnId: 't1', reason: 'completed' },
    ]);
    expect(lines.map((line) => [(line as { speaker: string }).speaker, (line as { text: string }).text])).toEqual([
      ['user', 'ファイルを整理して'],
      ['assistant', '整理します。'],
      ['user', '画像は残して'],
      ['assistant', '画像は残しました。'],
    ]);
  });

  it('goes on after a write that failed, saying so without the words', () => {
    const said: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void said.push(args.join(' '));
    try {
      let calls = 0;
      const written: string[] = [];
      const log = new MemoryLog({
        write: (line) => {
          calls += 1;
          if (calls === 1) throw new Error('exit 1');
          written.push(line.text);
        },
      });
      log.observe('c1', { type: 'turn-start', turnId: 't1', text: '秘密の話' });
      log.observe('c1', { type: 'turn-start', turnId: 't2', text: '次の話' });
      expect(written.join('')).toContain('次の話');
      expect(said.join('\n')).toContain('exit 1');
      expect(said.join('\n')).not.toContain('秘密の話');
    } finally {
      console.error = original;
    }
  });

  it('marks where a conversation was cleared', () => {
    const cleared: string[] = [];
    const log = new MemoryLog({ write: () => undefined, cleared: (conversation) => void cleared.push(conversation) });
    log.observe('main', { type: 'cleared' } as JarvisEvent);
    expect(cleared).toEqual(['main']);
  });
});
