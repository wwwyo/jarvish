import { describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, settingsPatchSchema, settingsSchema } from '../src/settings/schema.ts';

describe('settings', () => {
  test('the defaults are valid settings', () => {
    expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  test('a patch may change one field alone', () => {
    expect(settingsPatchSchema.parse({ thinkingLevel: 'high' })).toEqual({ thinkingLevel: 'high' });
  });

  test('a patch with a model outside the catalog is refused with a hint to list_models', () => {
    const result = settingsPatchSchema.safeParse({ model: 'anthropic/not-a-model' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('list_models');
  });

  test('extra instructions are capped at 4000 characters', () => {
    expect(settingsPatchSchema.safeParse({ instructions: 'a'.repeat(4000) }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ instructions: 'a'.repeat(4001) }).success).toBe(false);
  });
});
