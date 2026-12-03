// The hidden terminal Claude Code runs in. Behind an interface so tests can stand in for the real one. On Node
// (the wrapper run from the repository) it is node-pty; in the app's executable, built with Bun, it is Bun's own
// terminal, since a native Node add-on cannot be built into the executable.
import { createRequire } from 'node:module';

export interface Pty {
  write(data: string): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (exit: { exitCode: number }) => void): void;
  kill(): void;
}

export interface PtyOptions {
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export type SpawnPty = (file: string, args: string[], options: PtyOptions) => Pty;

const TERM = 'xterm-256color';

/** The parts of Bun's `spawn` with a terminal that the wrapper uses. */
interface BunRuntime {
  spawn(
    command: string[],
    options: {
      cwd: string;
      env: Record<string, string>;
      terminal: { cols: number; rows: number; data(terminal: unknown, data: Uint8Array): void };
    },
  ): {
    readonly exited: Promise<number>;
    readonly terminal: { write(data: string): void; close(): void };
    kill(signal?: string): void;
  };
}

const bun = (globalThis as { Bun?: BunRuntime }).Bun;

const nodePty: SpawnPty = (file, args, options) => {
  // Loaded only on Node, so the executable built with Bun never reaches the native add-on.
  const { spawn } = createRequire(import.meta.url)('@lydell/node-pty') as typeof import('@lydell/node-pty');
  const pty = spawn(file, args, { name: TERM, ...options });
  return {
    write: (data) => pty.write(data),
    onData: (listener) => {
      pty.onData(listener);
    },
    onExit: (listener) => {
      pty.onExit(({ exitCode }) => listener({ exitCode }));
    },
    kill: () => pty.kill(),
  };
};

export function bunPty(runtime: BunRuntime): SpawnPty {
  return (file, args, options) => {
    const decoder = new TextDecoder();
    const dataListeners: ((data: string) => void)[] = [];
    const exitListeners: ((exit: { exitCode: number }) => void)[] = [];
    const child = runtime.spawn([file, ...args], {
      cwd: options.cwd,
      env: { ...options.env, TERM },
      terminal: {
        cols: options.cols,
        rows: options.rows,
        data: (_terminal, data) => {
          const text = decoder.decode(data, { stream: true });
          if (text) for (const listener of dataListeners) listener(text);
        },
      },
    });
    void child.exited.then((exitCode) => {
      child.terminal.close();
      for (const listener of exitListeners) listener({ exitCode });
    });
    return {
      write: (data) => child.terminal.write(data),
      onData: (listener) => {
        dataListeners.push(listener);
      },
      onExit: (listener) => {
        exitListeners.push(listener);
      },
      // As node-pty does: the terminal hangs up.
      kill: () => child.kill('SIGHUP'),
    };
  };
}

export const spawnPty: SpawnPty = bun ? bunPty(bun) : nodePty;
