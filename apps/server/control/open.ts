import { execFile } from 'node:child_process';

export type CliResult = { ok: true; data: unknown } | { ok: false; code: string; message: string };

function open(args: string[], opened: Record<string, string>): Promise<CliResult> {
  if (process.platform !== 'darwin') {
    return Promise.resolve({
      ok: false,
      code: 'PLATFORM_NOT_SUPPORTED',
      message: 'Pages and apps can only be opened on macOS.',
    });
  }
  return new Promise((resolve) => {
    execFile('/usr/bin/open', args, { timeout: 30_000 }, (error, _out, stderr) =>
      resolve(
        error
          ? { ok: false, code: 'OPEN_FAILED', message: String(stderr).trim().slice(0, 500) || error.message }
          : { ok: true, data: opened },
      ),
    );
  });
}

export function macOpen(url: string, app?: string): Promise<CliResult> {
  return open(app ? ['-a', app, '--', url] : ['--', url], { opened: url, ...(app ? { app } : {}) });
}
