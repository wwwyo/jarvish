import { describe, expect, it } from 'vitest';

import { encodeMessage, MessageReader } from '../../../wrapper/control/native-messages.ts';

describe("Chrome's native messages", () => {
  it('puts a 32-bit length in native (little-endian) order before the JSON', () => {
    const frame = encodeMessage({ a: 'é' });
    expect(frame.readUInt32LE(0)).toBe(Buffer.byteLength('{"a":"é"}'));
    expect(frame.subarray(4).toString('utf8')).toBe('{"a":"é"}');
  });

  it('reads messages split and joined anywhere, and skips one that is not JSON', () => {
    const read: unknown[] = [];
    const reader = new MessageReader((message) => read.push(message));
    const bytes = Buffer.concat([
      encodeMessage({ id: 1 }),
      Buffer.from([3, 0, 0, 0]),
      Buffer.from('nop'),
      encodeMessage({ id: 2, text: '日本' }),
    ]);
    for (const byte of bytes) reader.push(Buffer.from([byte]));
    expect(read).toEqual([{ id: 1 }, { id: 2, text: '日本' }]);
    reader.push(Buffer.concat([encodeMessage([3]), encodeMessage(null)]));
    expect(read.slice(2)).toEqual([[3], null]);
  });

  it('stops at a message longer than allowed', () => {
    const read: unknown[] = [];
    const reader = new MessageReader((message) => read.push(message), 8);
    reader.push(encodeMessage({ long: 'x'.repeat(20) }));
    expect(reader.broken).toBe(true);
    reader.push(encodeMessage({}));
    expect(read).toEqual([]);
  });
});
