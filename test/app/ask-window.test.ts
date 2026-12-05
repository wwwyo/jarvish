import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('the window for what Jarvis asks', () => {
  it('keeps running while hidden, so a question can bring its card up', () => {
    // oxlint-disable-next-line jarvish/no-comments
    // macOS 14+ suspends a hidden web view unless told not to; the ask page waits hidden for the next question.
    const config = JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8')) as {
      app: { windows: { label: string; visible?: boolean; backgroundThrottling?: string }[] };
    };
    const ask = config.app.windows.find((window) => window.label === 'ask');
    expect(ask?.visible).toBe(false);
    expect(ask?.backgroundThrottling).toBe('disabled');
  });
});
