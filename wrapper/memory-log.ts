import { linksSpelledOut } from '../src/links.ts';
import { type JarvisEvent, saidByUser } from './events.ts';

export interface MemoryLine {
  speaker: 'user' | 'assistant';
  text: string;
  conversation: string;
}

export interface MemoryLogOptions {
  write: (line: MemoryLine) => void;
}

interface Reply {
  conversation: string;
  text: string;
  broken: boolean;
}

export class MemoryLog {
  readonly #write: MemoryLogOptions['write'];
  readonly #replies = new Map<string, Reply>();

  constructor(options: MemoryLogOptions) {
    this.#write = options.write;
  }

  observe(conversationId: string, event: JarvisEvent): void {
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
      default:
        break;
    }
  }

  #add(speaker: MemoryLine['speaker'], text: string, conversation: string): void {
    const words = (speaker === 'assistant' ? linksSpelledOut(text) : text).trim();
    if (words === '') return;
    try {
      this.#write({ speaker, text: words, conversation });
    } catch (error) {
      console.error(`[jarvis] memory log: a line was not kept: ${(error as Error).message}`);
    }
  }
}
