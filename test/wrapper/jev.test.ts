import { describe, expect, it } from 'vitest';

import { ALLOW, permissionOptions } from '../../wrapper/answers.ts';
import type { ActionRequest } from '../../wrapper/events.ts';
import { jevReader } from '../../wrapper/jev.ts';
import { ja } from '../../wrapper/words/index.ts';

const PERMISSION: ActionRequest = {
  kind: 'permission',
  question: 'rm -rf build を実行します。いいですか？',
  options: permissionOptions(ja),
};
const CITIES: ActionRequest = {
  kind: 'question',
  question: 'どこに泊まりますか？',
  options: [
    { id: 'tokyo', label: '東京' },
    { id: 'osaka', label: '大阪' },
  ],
};

function jevAnswering(choice: string, confidence: number, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ answers: { answer: { type: 'choice', choice, confidence } } }), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, read: jevReader({ readKey: async () => 'test-key', fetch }) };
}

describe('Jev', () => {
  it('asks with the options and the words, not the permission question itself', async () => {
    const { calls, read } = jevAnswering('osaka', 0.95);
    expect(await read(CITIES, '関西の方で')).toBe('osaka');
    const permission = jevAnswering('deny', 0.95);
    await permission.read(PERMISSION, 'それはやめとこう');
    const body = JSON.parse(String(permission.calls[0]?.init.body));
    expect(JSON.stringify(body)).not.toContain('rm -rf');
    expect(body.questions.answer.criteria).toMatchObject({ allow: '許可', deny: '許可しない' });
    expect(body.questions.answer.criteria.unclear).toBeTypeOf('string');
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer test-key');
  });

  it('allows only with high confidence', async () => {
    expect(await jevAnswering(ALLOW, 0.85).read(PERMISSION, 'まあいけるんじゃない')).toBeNull();
    expect(await jevAnswering(ALLOW, 0.95).read(PERMISSION, 'うん、やっちゃって')).toBe(ALLOW);
    expect(await jevAnswering('tokyo', 0.75).read(CITIES, 'こっちの都会')).toBe('tokyo');
  });

  it('gives no answer when unclear, unknown or unreachable', async () => {
    expect(await jevAnswering('unclear', 0.99).read(CITIES, 'うーん')).toBeNull();
    expect(await jevAnswering('nagoya', 0.99).read(CITIES, '名古屋')).toBeNull();
    expect(await jevAnswering('tokyo', 0.99, 500).read(CITIES, '東京')).toBeNull();
    const failing = jevReader({
      readKey: async () => 'k',
      fetch: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    expect(await failing(CITIES, '東京')).toBeNull();
  });

  it('asks nothing without a key in the keychain', async () => {
    let asked = false;
    const keyless = jevReader({
      readKey: async () => null,
      fetch: (async () => {
        asked = true;
        return new Response('{}');
      }) as unknown as typeof fetch,
    });
    expect(await keyless(CITIES, '東京')).toBeNull();
    expect(asked).toBe(false);
  });
});
