import { createConnection, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { DATA_DIR } from '../../src/desktop.ts';
import { encodeMessage, MAX_TO_CHROME, MessageReader } from './native-messages.ts';

export const CHROME_SOCKET_ENV = 'JARVIS_CHROME_SOCKET';

export function chromeSocketPath(dataDir: string): string {
  return join(dataDir, 'control', 'chrome.sock');
}

export function isHostCall(argv: readonly string[]): boolean {
  return argv.some((arg) => arg.startsWith('chrome-extension://'));
}

export interface RelayOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  socketPath: string;
  retryMs?: number;
}

export function relay(options: RelayOptions): Promise<void> {
  const { input, output, socketPath } = options;
  const retryMs = options.retryMs ?? 1_000;
  return new Promise((resolve) => {
    let socket: Socket | null = null;
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      socket?.destroy();
      resolve();
    };

    const fromChrome = new MessageReader((message) => {
      if (socket && !socket.destroyed) socket.write(encodeMessage(message));
    });

    const dial = () => {
      if (ended) return;
      const next = createConnection(socketPath);
      const fromWrapper = new MessageReader((message) => {
        const frame = encodeMessage(message);
        if (frame.length - 4 <= MAX_TO_CHROME) output.write(frame);
      });
      next.on('connect', () => {
        if (ended) return next.destroy();
        socket = next;
      });
      next.on('data', (chunk: Buffer) => {
        fromWrapper.push(chunk);
        if (fromWrapper.broken) next.destroy();
      });
      next.on('error', () => undefined);
      next.on('close', () => {
        if (socket === next) socket = null;
        if (!ended) timer = setTimeout(dial, retryMs);
      });
    };

    input.on('data', (chunk: Buffer) => {
      fromChrome.push(chunk);
      if (fromChrome.broken) finish();
    });
    input.on('end', finish);
    input.on('close', finish);
    input.on('error', finish);
    dial();
  });
}

export async function hostMain(env: NodeJS.ProcessEnv = process.env): Promise<never> {
  const dataDir =
    env[DATA_DIR.env] ?? join(homedir(), ...(process.platform === 'darwin' ? DATA_DIR.macos : DATA_DIR.other));
  await relay({
    input: process.stdin,
    output: process.stdout,
    socketPath: env[CHROME_SOCKET_ENV] || chromeSocketPath(dataDir),
  });
  process.exit(0);
}
