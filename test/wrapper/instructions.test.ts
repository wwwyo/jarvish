import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BASE_INSTRUCTIONS } from '../../wrapper/instructions.ts';

describe('the built-in instructions', () => {
  it('keep replies the length of a spoken conversation, which SOUL.md cannot change', () => {
    expect(BASE_INSTRUCTIONS).toContain('This is a conversation, mostly');
    expect(BASE_INSTRUCTIONS).toContain('Give the long version');
    const soul = readFileSync(join(import.meta.dirname, '..', '..', 'wrapper', 'SOUL.md'), 'utf8');
    expect(soul).not.toContain('This is a conversation');
  });

  it('say the sentence about a window before the tool that shows it, so it is read while the window fills', () => {
    expect(BASE_INSTRUCTIONS).toContain('Speak first, then show.');
  });
});
