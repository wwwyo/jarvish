import { describe, expect, it } from 'vitest';

import { BASE_INSTRUCTIONS } from '../../wrapper/instructions.ts';

describe("Jarvis's base instructions", () => {
  it('say the sentence about a window before the tool that shows it, so it is read while the window fills', () => {
    expect(BASE_INSTRUCTIONS).toContain('Speak first, then show.');
  });
});
