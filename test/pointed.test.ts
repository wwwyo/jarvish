import { describe, expect, it } from 'vitest';

import { MAX_PART_TEXT, MAX_POINTED_PARTS, pointedParts } from '../src/pointed.ts';

describe('pointedParts', () => {
  it('keeps what a frame found under the pointer, cut to size, and nothing else', () => {
    expect(
      pointedParts([
        { ref: 'e1', component: 'Button', text: '  更新\n する ', extra: 'x' },
        { ref: '', component: '', text: '' },
        { text: 'a'.repeat(MAX_PART_TEXT + 10) },
        { ref: 7, text: 'number ref' },
        'not a part',
      ]),
    ).toEqual([
      { ref: 'e1', component: 'Button', text: '更新 する' },
      { text: 'a'.repeat(MAX_PART_TEXT) },
      { text: 'number ref' },
    ]);
    expect(pointedParts(Array.from({ length: 9 }, (_, index) => ({ text: `${index}` })))).toHaveLength(
      MAX_POINTED_PARTS,
    );
    expect(pointedParts(null)).toEqual([]);
  });
});
