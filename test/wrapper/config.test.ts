import { describe, expect, it } from 'vitest';
import { readConfig } from '../../wrapper/config.ts';

describe('the wrapper config', () => {
  it("works pages in the owner's Chrome unless a separate one is chosen", () => {
    expect(readConfig({ JARVIS_DATA_DIR: '/tmp/jarvis-test' }).browser).toBe('own');
    expect(readConfig({ JARVIS_DATA_DIR: '/tmp/jarvis-test', JARVIS_BROWSER: 'separate' }).browser).toBe('separate');
    expect(() => readConfig({ JARVIS_DATA_DIR: '/tmp/jarvis-test', JARVIS_BROWSER: 'chromium' })).toThrow(
      /JARVIS_BROWSER/,
    );
  });
});
