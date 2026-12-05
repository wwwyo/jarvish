import { execFile } from 'node:child_process';

import type { CliResult } from './cli.ts';

export function macOpen(url: string, app?: string): Promise<CliResult> {
  if (process.platform !== 'darwin') {
    return Promise.resolve({ ok: false, code: 'PLATFORM_NOT_SUPPORTED', message: 'URLs can only be opened on macOS.' });
  }
  return new Promise((resolve) => {
    execFile('/usr/bin/open', app ? ['-a', app, '--', url] : ['--', url], { timeout: 30_000 }, (error, _out, stderr) =>
      resolve(
        error
          ? { ok: false, code: 'OPEN_FAILED', message: String(stderr).trim().slice(0, 500) || error.message }
          : { ok: true, data: { opened: url, ...(app ? { app } : {}) } },
      ),
    );
  });
}
