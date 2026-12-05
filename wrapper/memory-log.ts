// What the owner says and what Jarvis answers, appended to the memory's raw log while the memory plugin is on
// (plugins.ts), with the memory's own `memory log`: one JSON line each, {"speaker", "text", "client": "jarvis",
// "conversation"}. The wrapper writes it, not the plugin's hooks (they are told not to, MEMORY_LOG=off), because only
// the wrapper hears all of it: the words that answer a question or talk past it, a reply the owner cut off, every part
// of a reply that steps came between, and the talk with Pi, which has no hooks. Nothing is kept while the plugin is
// off. Writing never holds up the talk, and a failure goes to the log without the words. A link Jarvis gave goes in
// as its words and its address, `words (https://…)`: the log stays plain words and still holds where it pointed.
import { spawn } from 'node:child_process';

import { linksSpelledOut } from '../src/links.ts';
import type { JarvisEvent } from './events.ts';

/** `memory log`, as plugins.ts finds it. */
export interface MemoryLogProgram {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** One line of the raw log, as `memory log` takes it. */
export interface MemoryLine {
  speaker: 'owner' | 'assistant';
  text: string;
  client: 'jarvis';
  conversation: string;
}

/** Writes lines (JSON, one a line) to `memory log`; resolves when it is done, rejects when it failed. */
export type WriteLines = (program: MemoryLogProgram, input: string) => Promise<void>;

export interface MemoryLogOptions {
  /** `memory log` while the memory plugin is on and fetched, else null; read for each line. */
  program: () => MemoryLogProgram | null;
  write?: WriteLines;
}

/** The reply of a turn so far. */
interface Reply {
  conversation: string;
  text: string;
  /** The text stopped for a step or a drawing: the next part starts a paragraph of its own. */
  broken: boolean;
}

const CLIENT = 'jarvis';
/** A `memory log` that has not finished by then is stopped, so one stuck write never holds up the rest. */
const WRITE_TIMEOUT_MS = 30_000;

export class MemoryLog {
  readonly #program: () => MemoryLogProgram | null;
  readonly #write: WriteLines;
  readonly #replies = new Map<string, Reply>();
  /** Lines waiting for the write in progress to finish, then written together. */
  #waiting: { program: MemoryLogProgram; line: string }[] = [];
  #writing: Promise<void> = Promise.resolve();

  constructor(options: MemoryLogOptions) {
    this.#program = options.program;
    this.#write = options.write ?? writeWithProgram;
  }

  /** Every event a conversation stores goes through here (conversations.ts). */
  observe(conversationId: string, event: JarvisEvent): void {
    switch (event.type) {
      case 'turn-start':
        this.#replies.set(event.turnId, { conversation: conversationId, text: '', broken: false });
        this.#add('owner', event.text, conversationId);
        break;
      case 'turn-add': {
        // Said while Jarvis worked, and answered in the same turn: the reply so far is kept first, so the log keeps
        // the order things were said in.
        const reply = this.#replies.get(event.turnId);
        if (reply) {
          this.#add('assistant', reply.text, reply.conversation);
          reply.text = '';
          reply.broken = false;
        }
        this.#add('owner', event.text, conversationId);
        break;
      }
      case 'ask-closed':
        // Words that answered the question, or that Jarvis goes on with in the turn that asked. Words that picked
        // nothing and start a turn of their own come again with that turn, so they are kept there.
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
        // A reply cut off midway is kept too: it is what the owner heard and saw.
        if (reply) this.#add('assistant', reply.text, reply.conversation);
        break;
      }
      default:
        break;
    }
  }

  /** Resolves once every line given so far is written or has failed. */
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
    // In order, one `memory log` at a time; what came in meanwhile goes in the next one together.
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
        // Never the words: only that it failed and why.
        console.error(`[jarvis] memory log: ${batch.length} line(s) not kept: ${(error as Error).message}`);
      }
    }
  }
}

function sameProgram(a: MemoryLogProgram): (b: MemoryLogProgram) => boolean {
  const key = JSON.stringify(a);
  return (b) => JSON.stringify(b) === key;
}

/** Runs `memory log` with the lines on its stdin. */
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
