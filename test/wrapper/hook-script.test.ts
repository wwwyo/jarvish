// hook.mjs as Claude Code runs it: a separate process reading the hook's JSON on stdin.
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { HOOK_SCRIPT } from '../../wrapper/claude-code/harness.ts';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

function runHook(payload: unknown, env: Record<string, string>, args: string[] = []): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK_SCRIPT, ...args], { env: { PATH: process.env.PATH ?? '', ...env } });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
    child.stdin.end(JSON.stringify(payload));
  });
}

async function listen(handler: (body: string, auth: string | undefined) => string): Promise<string> {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(handler(body, req.headers.authorization));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks`;
}

describe('hook.mjs', () => {
  it('posts the hook with the session token and prints the answer', async () => {
    const seen: { body: string; auth: string | undefined }[] = [];
    const url = await listen((body, auth) => {
      seen.push({ body, auth });
      return JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      });
    });
    const payload = { hook_event_name: 'PermissionRequest', tool_name: 'Bash' };
    const out = await runHook(payload, { JARVIS_HOOK_URL: url, JARVIS_HOOK_TOKEN: 't0k' });
    expect(JSON.parse(out)).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'allow' } } });
    expect(seen).toEqual([{ body: JSON.stringify(payload), auth: 'Bearer t0k' }]);
  });

  it('prints nothing for an empty answer', async () => {
    const url = await listen(() => '{}');
    const out = await runHook({ hook_event_name: 'Stop' }, { JARVIS_HOOK_URL: url, JARVIS_HOOK_TOKEN: 't' });
    expect(out).toBe('');
  });

  it('answers a permission request with no when the wrapper is unreachable', async () => {
    const out = await runHook(
      { hook_event_name: 'PermissionRequest' },
      { JARVIS_HOOK_URL: 'http://127.0.0.1:9/hooks', JARVIS_HOOK_TOKEN: 't' },
    );
    expect(JSON.parse(out)).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } });
  });

  it('answers Claude Code’s own question with no when the wrapper is unreachable', async () => {
    const out = await runHook(
      { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' },
      { JARVIS_HOOK_URL: 'http://127.0.0.1:9/hooks', JARVIS_HOOK_TOKEN: 't' },
    );
    expect(JSON.parse(out)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });

  it('does nothing for other hooks when the wrapper is unreachable', async () => {
    const out = await runHook(
      { hook_event_name: 'PreToolUse', tool_name: 'Bash' },
      { JARVIS_HOOK_URL: 'http://127.0.0.1:9/hooks', JARVIS_HOOK_TOKEN: 't' },
    );
    expect(out).toBe('');
  });

  it('posts the status line as a StatusLine event and draws nothing', async () => {
    const seen: string[] = [];
    const url = await listen((body) => {
      seen.push(body);
      return '{}';
    });
    const status = { model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, context_window: {} };
    const out = await runHook(status, { JARVIS_HOOK_URL: url, JARVIS_HOOK_TOKEN: 't' }, ['status']);
    expect(out).toBe('');
    // The app's executable runs it as `hook status`.
    expect(await runHook(status, { JARVIS_HOOK_URL: url, JARVIS_HOOK_TOKEN: 't' }, ['hook', 'status'])).toBe('');
    expect(seen.map((body) => JSON.parse(body))).toEqual([
      { ...status, hook_event_name: 'StatusLine' },
      { ...status, hook_event_name: 'StatusLine' },
    ]);
  });
});
