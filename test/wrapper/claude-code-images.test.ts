import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { imagesFolder, removeImages, saveImages, withImagePaths } from '../../wrapper/claude-code/images.ts';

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

describe('saved images', () => {
  it('removes the files of words that were not taken', async () => {
    const folder = imagesFolder(mkdtempSync(join(tmpdir(), 'jarvis-images-')), 'c1');
    const paths = await saveImages(folder, [
      { type: 'image/png', data: 'iVBORw0KGgo=' },
      { type: 'image/jpeg', data: '/9j/4AAQ' },
    ]);
    expect(paths.every((path) => existsSync(path))).toBe(true);
    await removeImages(paths);
    expect(paths.some((path) => existsSync(path))).toBe(false);
  });
});
