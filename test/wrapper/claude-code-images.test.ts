import { describe, expect, it } from 'vitest';

import { withImagePaths } from '../../wrapper/claude-code/images.ts';

describe('the words that carry image paths', () => {
  it('lists the paths after the words, and stands alone without words', () => {
    expect(withImagePaths('これ何？', ['/w/images/c1/a.png'])).toBe(
      'これ何？\n\nImages attached (open with Read):\n- /w/images/c1/a.png',
    );
    expect(withImagePaths('', ['/w/a.png', '/w/b.jpg'])).toBe(
      'Images attached (open with Read):\n- /w/a.png\n- /w/b.jpg',
    );
    expect(withImagePaths('hi', [])).toBe('hi');
  });
});
