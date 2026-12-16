import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { CuaDriver } from '../../../wrapper/control/cua.ts';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('Cua Driver', () => {
  it('stops the driver it started when the driver cannot list its tools', async () => {
    const pidFile = join(mkdtempSync(join(tmpdir(), 'cua-')), 'pid');
    const fixture = join(import.meta.dirname, 'fixtures', 'no-tools-driver.mjs');
    const driver = new CuaDriver({ command: process.execPath, args: [fixture, pidFile] }, {});
    const tools = await driver.tools();
    expect(tools).toMatchObject({ ok: false, message: expect.stringContaining('tools are not ready') });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    for (let tries = 0; tries < 50 && alive(pid); tries++) await sleep(20);
    expect(alive(pid)).toBe(false);
    await driver.close();
  });
});
