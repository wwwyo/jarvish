import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('the windows that wait hidden for the wrapper', () => {
  it.each(['actions', 'spaces'])('keeps the %s window running while hidden, so it can show itself', (label) => {
    // oxlint-disable-next-line jarvish/no-comments
    // macOS 14+ suspends a hidden web view unless told not to; the actions and spaces pages wait hidden for the wrapper.
    const config = JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8')) as {
      app: { windows: { label: string; visible?: boolean; backgroundThrottling?: string }[] };
    };
    const window = config.app.windows.find((it) => it.label === label);
    expect(window?.visible).toBe(false);
    expect(window?.backgroundThrottling).toBe('disabled');
  });
});
