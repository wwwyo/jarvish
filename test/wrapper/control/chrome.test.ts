import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { type BrowserRequest, CHROME_PROTOCOL } from '../../../src/chrome.ts';
import { isHostCall, relay } from '../../../wrapper/control/chrome-host.ts';
import { ChromeBridge } from '../../../wrapper/control/chrome.ts';
import { encodeMessage, MessageReader } from '../../../wrapper/control/native-messages.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function socketPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-chrome-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'chrome.sock');
}

async function bridge(timeoutMs = 2_000): Promise<{ bridge: ChromeBridge; path: string }> {
  const path = socketPath();
  const made = new ChromeBridge({ socketPath: path, timeoutMs, helloMs: 500 });
  await made.listen();
  cleanups.push(() => made.close());
  return { bridge: made, path };
}

type Answer = (request: BrowserRequest) => object | null;

function fakeHost(path: string, answer: Answer): Promise<Socket> {
  return new Promise((resolve) => {
    const socket = createConnection(path, () => resolve(socket));
    cleanups.push(() => socket.destroy());
    const reader = new MessageReader((message) => {
      const request = message as BrowserRequest;
      const reply = answer(request);
      if (reply) socket.write(encodeMessage({ id: request.id, ...reply }));
    });
    socket.on('data', (chunk: Buffer) => reader.push(chunk));
    socket.on('error', () => undefined);
  });
}

const extension: Answer = (request) =>
  request.command.kind === 'hello'
    ? { ok: true, data: { protocol: CHROME_PROTOCOL, version: '0.1.0' } }
    : { ok: true, data: { got: request.command } };

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((done) => setTimeout(done, 10));
  expect(check()).toBe(true);
}

describe("the line to Jarvis's Chrome extension", () => {
  it('answers that the extension is not connected until a host connects', async () => {
    const { bridge: line, path } = await bridge();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(line.status()).toBe('not-connected');
    expect(await line.send({ kind: 'close' })).toMatchObject({ ok: false, code: 'NOT_CONNECTED' });
  });

  it('greets the host, then sends each step and reads its answer', async () => {
    const { bridge: line, path } = await bridge();
    await fakeHost(path, extension);
    await until(() => line.status() === 'connected');
    expect(await line.send({ kind: 'open', url: 'https://example.com/' })).toEqual({
      ok: true,
      data: { got: { kind: 'open', url: 'https://example.com/' } },
    });
  });

  it('tells an extension of another version from a missing one', async () => {
    const { bridge: line, path } = await bridge();
    await fakeHost(path, (request) => ({ ok: true, data: { protocol: CHROME_PROTOCOL + 1, got: request.id } }));
    await until(() => line.status() === 'outdated');
    expect(await line.send({ kind: 'close' })).toMatchObject({ ok: false, code: 'OUTDATED' });
  });

  it('passes on what failed, keeping only the codes it knows', async () => {
    const { bridge: line, path } = await bridge();
    await fakeHost(path, (request) =>
      request.command.kind === 'hello'
        ? { ok: true, data: { protocol: CHROME_PROTOCOL } }
        : request.command.kind === 'act'
          ? { ok: false, code: 'STALE_REF', message: 'gone' }
          : { ok: false, code: 'SOMETHING_ELSE', message: 'odd' },
    );
    await until(() => line.status() === 'connected');
    expect(await line.send({ kind: 'act', action: 'click', ref: 'e1' })).toEqual({
      ok: false,
      code: 'STALE_REF',
      message: 'gone',
    });
    expect(await line.send({ kind: 'close' })).toEqual({ ok: false, code: 'FAILED', message: 'odd' });
  });

  it('gives up on a step Chrome does not answer, and on one cut off when the host goes', async () => {
    const { bridge: line, path } = await bridge(200);
    const host = await fakeHost(path, (request) => (request.command.kind === 'hello' ? extension(request) : null));
    await until(() => line.status() === 'connected');
    expect(await line.send({ kind: 'close' })).toMatchObject({ ok: false, code: 'TIMEOUT' });
    const cut = line.send({ kind: 'close' });
    host.destroy();
    expect(await cut).toMatchObject({ ok: false, code: 'NOT_CONNECTED' });
    await until(() => line.status() === 'not-connected');
  });
});

describe("the extension's native host", () => {
  it('is started by Chrome with the extension as its caller', () => {
    expect(isHostCall(['/x/jarvis-wrapper', 'chrome-extension://abc/'])).toBe(true);
    expect(isHostCall(['/x/jarvis-wrapper'])).toBe(false);
  });

  it("relays Chrome's messages to Jarvis and back, writing only messages to Chrome", async () => {
    const { bridge: line, path } = await bridge();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const running = relay({ input: stdin, output: stdout, socketPath: path, retryMs: 20 });
    const fromHost = new MessageReader((message) => {
      const request = message as BrowserRequest;
      stdin.write(encodeMessage({ id: request.id, ...extension(request) }));
    });
    stdout.on('data', (chunk: Buffer) => fromHost.push(chunk));
    await until(() => line.status() === 'connected');
    expect(await line.send({ kind: 'tools' })).toEqual({ ok: true, data: { got: { kind: 'tools' } } });
    stdin.end();
    await running;
    await until(() => line.status() === 'not-connected');
  });

  it('waits for Jarvis while it is down, and connects once it is up', async () => {
    const path = socketPath();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const written: Buffer[] = [];
    stdout.on('data', (chunk: Buffer) => written.push(chunk));
    const running = relay({ input: stdin, output: stdout, socketPath: path, retryMs: 20 });
    stdin.write(encodeMessage({ id: 1, ok: true, data: 'lost while Jarvis is down' }));
    const got: unknown[] = [];
    const server = createServer((socket) => {
      socket.write(encodeMessage({ id: 7, command: { kind: 'hello' } }));
      const reader = new MessageReader((message) => got.push(message));
      socket.on('data', (chunk: Buffer) => reader.push(chunk));
    });
    await new Promise<void>((done) => server.listen(path, done));
    cleanups.push(() => new Promise((done) => server.close(done)));
    await until(() => written.length > 0);
    const read: unknown[] = [];
    new MessageReader((message) => read.push(message)).push(Buffer.concat(written));
    expect(read).toEqual([{ id: 7, command: { kind: 'hello' } }]);
    stdin.write(encodeMessage({ id: 7, ok: true, data: { protocol: CHROME_PROTOCOL } }));
    await until(() => got.length > 0);
    expect(got).toEqual([{ id: 7, ok: true, data: { protocol: CHROME_PROTOCOL } }]);
    stdin.end();
    await running;
  });
});
