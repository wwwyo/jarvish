import { describe, expect, test } from 'vitest';
import { DEFAULT_MODEL, isKnownModel, listModels, PROVIDERS } from '../src/settings/models.ts';

describe('models', () => {
  test('the default model is in the catalog', () => {
    expect(isKnownModel(DEFAULT_MODEL)).toBe(true);
  });

  test('rejects specifiers without a provider, with an unknown provider, or with an unknown model', () => {
    expect(isKnownModel('claude-opus-5-5')).toBe(false);
    expect(isKnownModel('/claude-opus-5-5')).toBe(false);
    expect(isKnownModel('mistral/large')).toBe(false);
    expect(isKnownModel('anthropic/not-a-model')).toBe(false);
  });

  test('lists only models of configured providers, each one accepted by isKnownModel', () => {
    const models = listModels();
    expect(models).toContain(DEFAULT_MODEL);
    for (const model of models) {
      expect(PROVIDERS).toContain(model.split('/')[0]);
      expect(isKnownModel(model)).toBe(true);
    }
  });
});
