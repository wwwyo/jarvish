import { spawn } from 'node:child_process';

import { linksSpelledOut } from '../src/links.ts';
import type { JarvisEvent } from './events.ts';

export interface MemoryLogProgram {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface MemoryLine {
  speaker: 'owner' | 'assistant';
  text: string;
  client: 'jarvis';
  conversation: string;
}

export type WriteLines = (program: MemoryLogProgram, input: string) => Promise<void>;

export interface MemoryLogOptions {
  program: () => MemoryLogProgram | null;
  write?: WriteLines;
}

interface Reply {
  conversation: string;
  text: string;
  broken: boolean;
}

const CLIENT = 'jarvis';
const WRITE_TIMEOUT_MS = 30_000;

export class MemoryLog {
  readonly #program: () => MemoryLogProgram | null;
  readonly #write: WriteLines;
  readonly #replies = new Map<string, Reply>();
  #waiting: { program: MemoryLogProgram; line: string }[] = [];
  #writing: Promise<void> = Promise.resolve();

  constructor(options: MemoryLogOptions) {
    this.#program = options.program;
    this.#write = options.write ?? writeWithProgram;
  }

  observe(conversationId: string, event: JarvisEvent): void {
    switch (event.type) {
      case 'turn-start':
        this.#replies.set(event.turnId, { conversation: conversationId, text: '', broken: false });
        if (event.work === undefined) this.#add('owner', event.text, conversationId);
        break;
      case 'turn-add': {
        const reply = this.#replies.get(event.turnId);
        if (reply) {
          this.#add('assistant', reply.text, reply.conversation);
          reply.text = '';
          reply.broken = false;
        }
        if (event.work === undefined) this.#add('owner', event.text, conversationId);
        break;
      }
      case 'ask-closed':
        if (event.heard !== undefined && !(event.by === 'person' && event.choice === null)) {
          this.#add('owner', event.heard, conversationId);
        }
        break;
      case 'text-delta': {
        const reply = this.#replies.get(event.turnId);
        if (!reply) break;
        if (reply.broken && reply.text.trim() !== '') reply.text += '\n\n';
        reply.broken = false;
        reply.text += event.text;
        break;
      }
      case 'text-end': {
        const reply = this.#replies.get(event.turnId);
        if (reply) reply.broken = true;
        break;
      }
      case 'turn-end': {
        const reply = this.#replies.get(event.turnId);
        this.#replies.delete(event.turnId);
        if (reply) this.#add('assistant', reply.text, reply.conversation);
        break;
      }
      default:
        break;
    }
  }

  async flushed(): Promise<void> {
    while (true) {
      const writing = this.#writing;
      await writing;
      if (writing === this.#writing && this.#waiting.length === 0) return;
    }
  }

  #add(speaker: MemoryLine['speaker'], text: string, conversation: string): void {
    const words = (speaker === 'assistant' ? linksSpelledOut(text) : text).trim();
    if (words === '') return;
    const program = this.#program();
    if (!program) return;
    const line: MemoryLine = { speaker, text: words, client: CLIENT, conversation };
    this.#waiting.push({ program, line: JSON.stringify(line) });
    this.#writing = this.#writing.then(() => this.#writeWaiting());
  }

  async #writeWaiting(): Promise<void> {
    while (this.#waiting.length > 0) {
      const program = (this.#waiting[0] as { program: MemoryLogProgram }).program;
      const same = sameProgram(program);
      const batch: string[] = [];
      while (this.#waiting.length > 0 && same((this.#waiting[0] as { program: MemoryLogProgram }).program)) {
        batch.push((this.#waiting.shift() as { line: string }).line);
      }
      try {
        await this.#write(program, `${batch.join('\n')}\n`);
      } catch (error) {
        console.error(`[jarvis] memory log: ${batch.length} line(s) not kept: ${(error as Error).message}`);
      }
    }
  }
}

function sameProgram(a: MemoryLogProgram): (b: MemoryLogProgram) => boolean {
  const key = JSON.stringify(a);
  return (b) => JSON.stringify(b) === key;
}

function writeWithProgram(program: MemoryLogProgram, input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program.command, program.args, {
      env: { ...process.env, ...program.env },
      stdio: ['pipe', 'ignore', 'pipe'],
      timeout: WRITE_TIMEOUT_MS,
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data: string) => {
      if (stderr.length < 500) stderr += data;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`exit ${code ?? signal}${stderr.trim() ? `: ${stderr.trim().slice(0, 200)}` : ''}`));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}
