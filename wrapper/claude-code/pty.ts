// The hidden terminal Claude Code runs in. Behind an interface so tests can stand in for the real one.
import { spawn } from '@lydell/node-pty';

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

export const spawnPty: SpawnPty = (file, args, options) => {
  const pty = spawn(file, args, { name: 'xterm-256color', ...options });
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
