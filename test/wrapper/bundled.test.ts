// The wrapper as the one executable the app ships: where it finds Claude Code and the control CLIs, and its terminal.
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BUNDLED, ROOT } from '../../wrapper/bundled.ts';
import { claudeProgram } from '../../wrapper/claude-code/program.ts';
import { bunPty } from '../../wrapper/claude-code/pty.ts';
import { browserProgram, desktopProgram } from '../../wrapper/control/cli.ts';

describe('the wrapper in the repository', () => {
  it('is not the executable, and reads its files from the repository', () => {
    expect(BUNDLED).toBe(false);
    expect(join(ROOT, 'wrapper', 'SOUL.md')).toBe(join(import.meta.dirname, '..', '..', 'wrapper', 'SOUL.md'));
  });

  it('runs the Claude Code the Agent SDK ships, and the control CLIs with Node', () => {
    expect(claudeProgram(false)).toMatch(/@anthropic-ai[\\/]claude-agent-sdk-[a-z0-9-]+[\\/]claude$/);
    expect(desktopProgram(false).command).toEqual([process.execPath, expect.stringMatching(/agent-desktop$/)]);
    expect(browserProgram(false).command).toEqual([process.execPath, expect.stringMatching(/agent-browser\.js$/)]);
  });
});

describe('the wrapper as the executable', () => {
  const dir = dirname(process.execPath);

  it('runs the Claude Code shipped beside it', () => {
    expect(claudeProgram(true)).toBe(join(dir, 'claude'));
  });

  it('runs the native control CLIs beside it, with the macOS helper', () => {
    expect(desktopProgram(true)).toEqual({
      command: [join(dir, 'agent-desktop')],
      env: { AGENT_DESKTOP_MACOS_HELPER_PATH: join(dir, 'agent-desktop-macos-helper') },
    });
    expect(browserProgram(true)).toEqual({ command: [join(dir, 'agent-browser')], env: {} });
  });

  it("runs Claude Code in Bun's terminal, passing text, exits and hang-ups", async () => {
    const child = { feed: (_data: Uint8Array): void => {}, exit: (_code: number): void => {} };
    const written: string[] = [];
    const signals: (string | undefined)[] = [];
    let closed = false;
    let spawned: { command: string[]; options: Record<string, unknown> } | null = null;
    const spawn = bunPty({
      spawn: (command, options) => {
        spawned = { command, options: { cwd: options.cwd, env: options.env } };
        child.feed = (data) => options.terminal.data(null, data);
        return {
          exited: new Promise<number>((resolve) => {
            child.exit = resolve;
          }),
          terminal: {
            write: (data) => written.push(data),
            close: () => {
              closed = true;
            },
          },
          kill: (signal) => signals.push(signal),
        };
      },
    });
    const pty = spawn('claude', ['--x'], { cwd: '/work', env: { A: '1' }, cols: 80, rows: 24 });
    expect(spawned).toEqual({
      command: ['claude', '--x'],
      options: { cwd: '/work', env: { A: '1', TERM: 'xterm-256color' } },
    });
    const seen: string[] = [];
    pty.onData((text) => seen.push(text));
    // A character split across two reads comes out whole.
    const bytes = new TextEncoder().encode('é日');
    child.feed(bytes.slice(0, 1));
    child.feed(bytes.slice(1));
    expect(seen.join('')).toBe('é日');
    pty.write('hello\r');
    expect(written).toEqual(['hello\r']);
    pty.kill();
    expect(signals).toEqual(['SIGHUP']);
    const exited = new Promise<number>((resolve) => pty.onExit(({ exitCode }) => resolve(exitCode)));
    child.exit(129);
    expect(await exited).toBe(129);
    expect(closed).toBe(true);
  });
});
