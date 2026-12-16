import { describe, expect, it } from 'vitest';

import { frameFetcher } from '../../app/frame-bridge.ts';

const asked = { id: '7', url: 'https://api.example.com/x', method: 'GET', headers: {} } as const;

describe("a frame's fetch through the wrapper", () => {
  it('asks the wrapper for the frame and answers the iframe with the same id', async () => {
    const seen: unknown[] = [];
    const fetcher = frameFetcher({
      frameFetch: async (frameId, request) => {
        seen.push({ frameId, request });
        return { ok: true, status: 200, statusText: 'OK', headers: { a: 'b' }, body: '{}' };
      },
    });
    expect(await fetcher('f-0000000a', asked)).toEqual({
      id: '7',
      status: 200,
      statusText: 'OK',
      headers: { a: 'b' },
      body: '{}',
    });
    expect(seen).toEqual([{ frameId: 'f-0000000a', request: { url: asked.url, method: 'GET', headers: {} } }]);
  });

  it('answers with an error when the wrapper refuses or does not answer', async () => {
    const refused = frameFetcher({ frameFetch: async () => ({ ok: false, message: 'Not allowed.' }) });
    expect(await refused('f-0000000a', asked)).toEqual({ id: '7', error: 'Not allowed.' });
    const silent = frameFetcher({ frameFetch: async () => Promise.reject(new Error('down')) });
    expect(await silent('f-0000000a', asked)).toEqual({ id: '7', error: 'Jarvis did not answer the request.' });
  });
});
