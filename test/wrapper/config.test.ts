import { describe, expect, it } from 'vitest';
import { readConfig } from '../../wrapper/config.ts';

describe('the wrapper config', () => {
  it("works pages in a Chrome of Jarvis's own unless the owner's is chosen", () => {
    expect(readConfig({ JARVIS_DATA_DIR: '/tmp/jarvis-test' }).browser).toBe('separate');
    expect(readConfig({ JARVIS_DATA_DIR: '/tmp/jarvis-test', JARVIS_BROWSER: 'own' }).browser).toBe('own');
    expect(() => readConfig({ JARVIS_DATA_DIR: '/tmp/jarvis-test', JARVIS_BROWSER: 'chromium' })).toThrow(
      /JARVIS_BROWSER/,
    );
  });

  it('thinks with Claude Code unless Pi and its model are chosen', () => {
    const dir = { JARVIS_DATA_DIR: '/tmp/jarvis-test' };
    expect(readConfig(dir).harness).toBe('claude-code');
    expect(
      readConfig({ ...dir, JARVIS_HARNESS: 'pi', JARVIS_PI_MODEL: 'openrouter/anthropic/claude-sonnet-4.6' }),
    ).toMatchObject({
      harness: 'pi',
      piModel: { provider: 'openrouter', id: 'anthropic/claude-sonnet-4.6' },
    });
    expect(() => readConfig({ ...dir, JARVIS_HARNESS: 'pi' })).toThrow(/JARVIS_PI_MODEL/);
    expect(() => readConfig({ ...dir, JARVIS_HARNESS: 'pi', JARVIS_PI_MODEL: 'sonnet' })).toThrow(/provider\/model-id/);
    expect(() => readConfig({ ...dir, JARVIS_HARNESS: 'codex' })).toThrow(/JARVIS_HARNESS/);
    expect(() => readConfig({ ...dir, JARVIS_PI_THINKING: 'huge' })).toThrow(/JARVIS_PI_THINKING/);
  });

  it('runs Claude Code in Code Mode unless it is turned off', () => {
    const dir = { JARVIS_DATA_DIR: '/tmp/jarvis-test' };
    expect(readConfig(dir).claudeCodeMode).toBe(true);
    expect(readConfig({ ...dir, JARVIS_CLAUDE_CODE_MODE: '0' }).claudeCodeMode).toBe(false);
  });
});
