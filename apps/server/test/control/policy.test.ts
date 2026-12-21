import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readPolicy } from '../../control/policy.ts';

describe('the policy for the Mac', () => {
  it('reads the policy file on top of the defaults and refuses a broken one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'navie-policy-'));
    const path = join(dir, 'control-policy.json');
    expect(readPolicy(path).look).toBe('allow');
    writeFileSync(path, '{"look":"ask","visit":"deny","panel":"deny"}');
    expect(readPolicy(path)).toEqual({ look: 'ask', open: 'allow', visit: 'deny', panel: 'deny' });
    writeFileSync(path, '{"look":"sometimes"}');
    expect(() => readPolicy(path)).toThrow();
    writeFileSync(path, '{"everything":"allow"}');
    expect(() => readPolicy(path)).toThrow();
  });

  it('passes over the kinds of step Navie no longer takes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'navie-policy-'));
    const path = join(dir, 'control-policy.json');
    writeFileSync(path, '{"look":"ask","operate":"allow","quit":"deny","rewrite":"ask"}');
    expect(readPolicy(path)).toEqual({ look: 'ask', open: 'allow', visit: 'ask', panel: 'allow' });
  });
});
