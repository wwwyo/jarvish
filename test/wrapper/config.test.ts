import { describe, expect, it } from 'vitest';

import { claudeModelLabel, DEFAULT_CLAUDE_MODEL, DEFAULT_CLAUDE_MODELS, readConfig } from '../../wrapper/config.ts';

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

  it('talks with Sonnet unless another model is named', () => {
    const dir = { JARVIS_DATA_DIR: '/tmp/jarvis-test' };
    expect(DEFAULT_CLAUDE_MODEL).toBe('claude-sonnet-5-5');
    expect(readConfig(dir).claudeModel).toBe('claude-sonnet-5-5');
    expect(readConfig({ ...dir, JARVIS_CLAUDE_MODEL: '' }).claudeModel).toBe('claude-sonnet-5-5');
    expect(readConfig({ ...dir, JARVIS_CLAUDE_MODEL: 'claude-opus-5-5' }).claudeModel).toBe('claude-opus-5-5');
    expect(readConfig(dir).claudeModels).toContain('claude-opus-5-5');
  });

  it('offers the latest Claude models on the panel unless others are named', () => {
    const dir = { JARVIS_DATA_DIR: '/tmp/jarvis-test' };
    expect(readConfig(dir).claudeModels).toEqual(DEFAULT_CLAUDE_MODELS);
    expect(readConfig({ ...dir, JARVIS_CLAUDE_MODELS: ' claude-opus-5-5, ,claude-opus-5-5' }).claudeModels).toEqual([
      'claude-opus-5-5',
    ]);
    expect(readConfig({ ...dir, JARVIS_CLAUDE_MODELS: '' }).claudeModels).toEqual([]);
    expect(readConfig({ ...dir, JARVIS_PI_MODELS: 'openai/gpt-5,anthropic/claude-haiku-5-5' }).piModels).toEqual([
      { provider: 'openai', id: 'gpt-5' },
      { provider: 'anthropic', id: 'claude-haiku-5-5' },
    ]);
    expect(() => readConfig({ ...dir, JARVIS_PI_MODELS: 'gpt-5' })).toThrow(/provider\/model-id/);
    expect(claudeModelLabel('claude-opus-5-5')).toBe('Opus 5.5');
    expect(claudeModelLabel('claude-fable-5-2')).toBe('Fable 5.2');
    expect(claudeModelLabel('opus')).toBe('opus');
  });
});
