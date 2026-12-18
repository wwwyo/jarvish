import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readPolicy } from '../../control/policy.ts';

describe('the policy for the Mac', () => {
  it('reads the policy file on top of the defaults and refuses a broken one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'meow-policy-'));
    const path = join(dir, 'control-policy.json');
    expect(readPolicy(path).look).toBe('allow');
    writeFileSync(path, '{"look":"ask","rewrite":"deny"}');
    expect(readPolicy(path)).toMatchObject({ look: 'ask', rewrite: 'deny' });
    writeFileSync(path, '{"look":"sometimes"}');
    expect(() => readPolicy(path)).toThrow();
    writeFileSync(path, '{"everything":"allow"}');
    expect(() => readPolicy(path)).toThrow();
  });

  it('passes over the kinds of step Meow no longer takes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'meow-policy-'));
    const path = join(dir, 'control-policy.json');
    writeFileSync(path, '{"look":"ask","operate":"allow","quit":"deny"}');
    expect(readPolicy(path)).toEqual({ look: 'ask', panel: 'allow', rewrite: 'allow' });
  });
});
