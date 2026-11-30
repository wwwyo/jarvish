import * as v from 'valibot';
import { describe, expect, test } from 'vitest';
import { showUiInputSchema } from '../src/ui/blocks.ts';

describe('show_ui blocks', () => {
  test('accepts choices, a meter and a list, filling the meter range defaults', () => {
    const result = v.parse(showUiInputSchema, {
      blocks: [
        { type: 'choices', options: ['Yes', 'No'] },
        { type: 'meter', label: 'Battery', value: 42 },
        { type: 'list', items: ['milk', 'eggs'] },
      ],
    });
    expect(result.blocks[1]).toEqual({ type: 'meter', label: 'Battery', value: 42, min: 0, max: 100 });
  });

  test('refuses an unknown block type, empty choices and too many blocks', () => {
    expect(v.safeParse(showUiInputSchema, { blocks: [{ type: 'chart' }] }).success).toBe(false);
    expect(v.safeParse(showUiInputSchema, { blocks: [{ type: 'choices', options: [] }] }).success).toBe(false);
    const nine = Array.from({ length: 9 }, () => ({ type: 'list', items: ['x'] }));
    expect(v.safeParse(showUiInputSchema, { blocks: nine }).success).toBe(false);
  });
});
