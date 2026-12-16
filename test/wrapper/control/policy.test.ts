import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readPolicy } from '../../../wrapper/control/policy.ts';

describe('the policy for the Mac', () => {
  it('reads the policy file on top of the defaults and refuses a broken one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-policy-'));
    const path = join(dir, 'control-policy.json');
    expect(readPolicy(path).operate).toBe('ask');
    writeFileSync(path, '{"operate":"allow","quit":"deny"}');
    expect(readPolicy(path)).toMatchObject({ look: 'allow', operate: 'allow', quit: 'deny' });
    writeFileSync(path, '{"operate":"sometimes"}');
    expect(() => readPolicy(path)).toThrow();
    writeFileSync(path, '{"everything":"allow"}');
    expect(() => readPolicy(path)).toThrow();
  });
});
