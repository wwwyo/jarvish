import { describe, expect, it } from 'vitest';

import { cardSecrets } from '../../app/ask-secrets.ts';

describe('values typed on the card', () => {
  const fields = [
    { name: 'Authorization', label: 'Authorization value', prefix: 'Bearer ' },
    { name: 'X-Key', label: 'X-Key value' },
  ];

  it('sends the filled fields, trimmed, by name, and leaves empty ones out', () => {
    expect(cardSecrets(fields, { Authorization: ' fake-1 ', 'X-Key': '' })).toEqual({
      values: { Authorization: 'fake-1' },
    });
    expect(cardSecrets(fields, {})).toEqual({ values: {} });
  });

  it('names the field whose value the Keychain cannot keep', () => {
    expect(cardSecrets(fields, { 'X-Key': 'two\nlines' })).toEqual({ bad: 'X-Key value' });
    expect(cardSecrets(fields, { Authorization: 'トークン' })).toEqual({ bad: 'Authorization value' });
  });
});
