import { describe, expect, it } from 'vitest';

import {
  type Attached,
  carriesFiles,
  encodedType,
  fitWithin,
  imageFiles,
  roomFor,
  withAttached,
  withoutSent,
} from '../../app/images.ts';
import { MAX_IMAGES } from '../../src/images.ts';

function attached(key: string): Attached {
  return { key, type: 'image/png', data: 'AA==', thumb: 'AA==', preview: 'data:image/png;base64,AA==' };
}

describe('images the owner pastes or drops', () => {
  it('takes only images, and only a drag that carries files', () => {
    const files = [
      { type: 'image/png' },
      { type: 'text/plain' },
      { type: 'image/heic' },
      { type: 'image/tiff' },
    ] as File[];
    expect(imageFiles(files).map((file) => file.type)).toEqual(['image/png', 'image/heic']);
    expect(carriesFiles({ types: ['Files'] })).toBe(true);
    expect(carriesFiles({ types: ['text/plain'] })).toBe(false);
    expect(carriesFiles(null)).toBe(false);
  });

  it('shrinks a large image to the long edge and leaves a small one as it is', () => {
    expect(fitWithin({ width: 4000, height: 2000 }, 1568)).toEqual({ width: 1568, height: 784 });
    expect(fitWithin({ width: 800, height: 600 }, 1568)).toEqual({ width: 800, height: 600 });
  });

  it('keeps JPEG as JPEG and turns every other kind into PNG', () => {
    expect(encodedType('image/jpeg')).toBe('image/jpeg');
    expect(encodedType('image/webp')).toBe('image/png');
    expect(encodedType('image/heic')).toBe('image/png');
  });

  it('holds at most a few images and drops those already sent', () => {
    const many = Array.from({ length: MAX_IMAGES + 2 }, (_, index) => attached(`k${index}`));
    const held = withAttached([], many);
    expect(held).toHaveLength(MAX_IMAGES);
    expect(roomFor(held)).toBe(0);
    expect(withoutSent(held, held.slice(0, 2)).map((image) => image.key)).toEqual(held.slice(2).map((i) => i.key));
  });
});
