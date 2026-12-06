import { describe, expect, it } from 'vitest';

import type { HarnessEvent } from '../../wrapper/harness.ts';
import { type PlainPiece, PlainReplies, PlainStream, plainText } from '../../wrapper/plain-text.ts';

function streamed(text: string, size: number): string {
  const stream = new PlainStream();
  let out = '';
  for (let at = 0; at < text.length; at += size) out += stream.push(text.slice(at, at + size));
  return out + stream.end();
}

const CASES: [string, string][] = [
  [
    'SOUL.mdのことですね。はい、編集できます。Jarvisのフォルダにある `SOUL.md` を書き換えれば、次の会話から反映されます。',
    'SOUL.mdのことですね。はい、編集できます。Jarvisのフォルダにある SOUL.md を書き換えれば、次の会話から反映されます。',
  ],
  ['これは**大事**です。', 'これは大事です。'],
  ['It is *really* __fine__ and ~~gone~~.', 'It is really fine and gone.'],
  ['# 見出し\n本文です。', '見出し\n本文です。'],
  ['- りんご\n- みかん\n* ぶどう\n+ もも', 'りんご\nみかん\nぶどう\nもも'],
  ['1. 開く\n2) 書く\n10. 閉じる', '開く\n書く\n閉じる'],
  ['> 引用です\n> - 中の項目', '引用です\n中の項目'],
  ['- [ ] まだ\n- [x] 済み', 'まだ\n済み'],
  ['手順です。\n\n```bash\nbun run test\n```\n\n以上です。', '手順です。\n\n以上です。'],
  [
    '詳しくは[ドキュメント](https://example.com/docs "Docs")を見てください。',
    '詳しくは[ドキュメント](https://example.com/docs)を見てください。',
  ],
  ['[**太字の**言葉](https://example.com/a) です', '[太字の言葉](https://example.com/a) です'],
  ['[docs/a.md](docs/a.md) を直します', 'docs/a.md を直します'],
  ['[押す](javascript:alert(1)) です', '押す です'],
  ['[](https://example.com/) です', 'https://example.com/ です'],
  ['<https://example.com/a> を開く', 'https://example.com/a を開く'],
  ['a < b と <c>', 'a < b と <c>'],
  ['見て https://example.com/snake_case_*x*/ です', '見て https://example.com/snake_case_*x*/ です'],
  ['**https://example.com/x** です', 'https://example.com/x です'],
  ['hello http and https のこと', 'hello http and https のこと'],
  ['![ロゴ](logo.svg) です', 'ロゴ です'],
  ['上\n\n---\n\n下', '上\n\n\n下'],
  ['| 名前 | 値 |\n| --- | :-: |\n| a | 1 |', '名前 値\na 1'],
  ['3 * 4 は 12 です。', '3 * 4 は 12 です。'],
  ['voice_talk の snake_case はそのまま。', 'voice_talk の snake_case はそのまま。'],
  ['`**not bold**` stays', '**not bold** stays'],
  ['\\*literal\\* star', '*literal* star'],
  ['10~20 個', '10~20 個'],
  ['Great! Done.', 'Great! Done.'],
  ['[not a link] here', '[not a link] here'],
  ['-5 度です', '-5 度です'],
  ['2026 年です', '2026 年です'],
  ['すごい！', 'すごい！'],
  ['2*3=6 です', '2*3=6 です'],
  ['*.ts を探します', '*.ts を探します'],
  ['末尾の foo*', '末尾の foo*'],
  ['***とても*** 大事', 'とても 大事'],
  ['*一つ* と **二つ**', '一つ と 二つ'],
  ['[説明](https://example.com/a_(b)) です', '[説明](https://example.com/a_(b)) です'],
  ['``a`b`` です', 'a`b です'],
];

describe('plainText', () => {
  it.each(CASES)('makes %j plain', (markdown, plain) => {
    expect(plainText(markdown)).toBe(plain);
  });

  it('gives the same text however the reply is cut into pieces', () => {
    for (const [markdown, plain] of CASES) {
      for (const size of [1, 2, 3, 5, 8]) expect(streamed(markdown, size), `${markdown} by ${size}`).toBe(plain);
    }
  });

  it('lets the words of a line go out before the line ends', () => {
    const stream = new PlainStream();
    expect(stream.push('- はい、')).toBe('はい、');
    expect(stream.push('**できます**')).toBe('できます');
    expect(stream.push('。')).toBe('。');
  });

  it('stays quick on a link that never closes', () => {
    const text = `[](((${'!('.repeat(5000)}`;
    const started = performance.now();
    expect(plainText(text)).toBe(text);
    expect(streamed(text.slice(0, 399), 7)).toBe(text.slice(0, 399));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('holds only what is still in doubt', () => {
    const stream = new PlainStream();
    expect(stream.push('これは')).toBe('これは');
    expect(stream.push('*')).toBe('');
    expect(stream.push('*大事')).toBe('');
    expect(stream.push('**')).toBe('大事');
    expect(stream.end()).toBe('');
  });
});

function piecesOf(text: string, size: number): PlainPiece[] {
  const stream = new PlainStream();
  const out: PlainPiece[] = [];
  for (let at = 0; at < text.length; at += size) out.push(...stream.pieces(text.slice(at, at + size)));
  out.push(...stream.close());
  const joined: PlainPiece[] = [];
  for (const piece of out) {
    const last = joined.at(-1);
    if (piece.type === 'text' && last?.type === 'text')
      joined[joined.length - 1] = { type: 'text', text: last.text + piece.text };
    else joined.push(piece);
  }
  return joined;
}

describe('code blocks', () => {
  const reply =
    'これで token をコピーできます。\n\n```sh\ncd ~/src/github.com/wwwyo/apps && mise exec -- sh -c \'printf %s "$TOKEN"\' | pbcopy\n```\n\n貼り付けてください。';

  it('takes each block out of the words, in its place, whole', () => {
    for (const size of [1, 2, 3, 7, 1000]) {
      expect(piecesOf(reply, size), `by ${size}`).toEqual([
        { type: 'text', text: 'これで token をコピーできます。\n\n' },
        { type: 'code', text: 'cd ~/src/github.com/wwwyo/apps && mise exec -- sh -c \'printf %s "$TOKEN"\' | pbcopy' },
        { type: 'text', text: '貼り付けてください。' },
      ]);
    }
  });

  it('keeps the lines and indents of a block as written', () => {
    expect(piecesOf('```ts\nif (a) {\n  **b**\n}\n```', 3)).toEqual([{ type: 'code', text: 'if (a) {\n  **b**\n}' }]);
  });

  it('gives a block the reply ends inside', () => {
    expect(piecesOf('どうぞ\n```\nls -la\n', 4)).toEqual([
      { type: 'text', text: 'どうぞ\n' },
      { type: 'code', text: 'ls -la' },
    ]);
  });

  it('drops an empty block', () => {
    expect(piecesOf('```\n\n```\nはい', 2)).toEqual([{ type: 'text', text: 'はい' }]);
  });
});

describe('PlainReplies', () => {
  const delta = (text: string, turnId = 't1'): HarnessEvent => ({ type: 'text-delta', turnId, text });

  it('passes plain text and lets what it held out before the step', () => {
    const replies = new PlainReplies();
    expect(replies.pass(delta('`SOUL'))).toEqual([delta('SOUL')]);
    expect(replies.pass(delta('.md` は[ここ'))).toEqual([delta('.md は')]);
    const step: HarnessEvent = { type: 'text-end', turnId: 't1' };
    expect(replies.pass(step)).toEqual([delta('[ここ'), step]);
  });

  it('sends a code block as a snippet between the words around it', () => {
    const replies = new PlainReplies();
    expect(replies.pass(delta('実行して:\n```sh\nbun run'))).toEqual([delta('実行して:\n')]);
    expect(replies.pass(delta(' test\n```\n終わり'))).toEqual([
      { type: 'snippet', turnId: 't1', text: 'bun run test' },
      delta('終わり'),
    ]);
  });

  it('starts the text after a step on a line of its own', () => {
    const replies = new PlainReplies();
    replies.pass(delta('調べます'));
    replies.pass({ type: 'text-end', turnId: 't1' });
    expect(replies.pass(delta('- 一つ目'))).toEqual([delta('一つ目')]);
  });

  it('leaves events of other turns and without a turn as they are', () => {
    const replies = new PlainReplies();
    replies.pass(delta('はい'));
    const status: HarnessEvent = { type: 'status', model: null, context: null };
    expect(replies.pass(status)).toEqual([status]);
    const end: HarnessEvent = { type: 'turn-end', turnId: 't1', reason: 'completed' };
    expect(replies.pass(end)).toEqual([end]);
    expect(replies.pass(delta('**次**', 't2'))).toEqual([delta('次', 't2')]);
  });

  it('starts each turn fresh, even after one cut inside a code span', () => {
    const replies = new PlainReplies();
    replies.pass(delta('`開いたまま'));
    replies.pass({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    expect(replies.pass(delta('**次**', 't2'))).toEqual([delta('次', 't2')]);
  });
});
