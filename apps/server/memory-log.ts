import { linksSpelledOut } from '@navie/shared/links.ts';
import { saidByUser } from '@navie/shared/turn-from.ts';

import type { NavieEvent } from './events.ts';

export interface MemoryLine {
  speaker: 'user' | 'assistant';
  text: string;
  conversation: string;
}

export interface MemoryLogOptions {
  write: (line: MemoryLine) => void;
  cleared?: (conversation: string) => void;
}

interface Reply {
  conversation: string;
  text: string;
  broken: boolean;
}

export class MemoryLog {
  readonly #write: MemoryLogOptions['write'];
  readonly #cleared: MemoryLogOptions['cleared'];
  readonly #replies = new Map<string, Reply>();

  constructor(options: MemoryLogOptions) {
    this.#write = options.write;
    this.#cleared = options.cleared;
  }

  observe(conversationId: string, event: NavieEvent): void {
    switch (event.type) {
      case 'turn-start':
        this.#replies.set(event.turnId, { conversation: conversationId, text: '', broken: false });
        if (saidByUser(event)) this.#add('user', event.text, conversationId);
        break;
      case 'turn-add': {
        const reply = this.#replies.get(event.turnId);
        if (reply) {
          this.#add('assistant', reply.text, reply.conversation);
          reply.text = '';
          reply.broken = false;
        }
        if (saidByUser(event)) this.#add('user', event.text, conversationId);
        break;
      }
      case 'action-closed':
        if (event.heard !== undefined && !(event.by === 'person' && event.choice === null)) {
          this.#add('user', event.heard, conversationId);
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
      case 'cleared':
        this.#keep(() => this.#cleared?.(conversationId));
        break;
      default:
        break;
    }
  }

  #keep(write: () => void): void {
    try {
      write();
    } catch (error) {
      console.error(`[navie] memory log: a line was not kept: ${(error as Error).message}`);
    }
  }

  #add(speaker: MemoryLine['speaker'], text: string, conversation: string): void {
    const words = (speaker === 'assistant' ? linksSpelledOut(text) : text).trim();
    if (words === '') return;
    this.#keep(() => this.#write({ speaker, text: words, conversation }));
  }
}
