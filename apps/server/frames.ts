import { randomBytes } from 'node:crypto';

import { HOST } from '@meow/shared/ui/frame.ts';
import { z } from 'zod';

import type { FrameRow } from './store.ts';

export interface FramesStore {
  frameRow(conversationId: string, id: string): FrameRow | null;
  keepFrame(conversationId: string, id: string, data: unknown): void;
}

export interface Frame {
  id: string;
  title: string;
  html: string;
  hosts: string[];
}

const FRAME_DATA = z.object({
  title: z.string().min(1),
  html: z.string(),
  hosts: z.array(z.string().regex(HOST)).default([]),
});

export class Frames {
  readonly #store: FramesStore;

  constructor(store: FramesStore) {
    this.#store = store;
  }

  add(conversationId: string, frame: { title: string; html: string; hosts?: readonly string[] | undefined }): Frame {
    const kept = { title: frame.title, html: frame.html, hosts: [...(frame.hosts ?? [])] };
    const id = `f-${randomBytes(4).toString('hex')}`;
    this.#store.keepFrame(conversationId, id, kept);
    return { id, ...kept };
  }

  get(conversationId: string, id: string): Frame | null {
    const row = this.#store.frameRow(conversationId, id);
    if (row === null) return null;
    const parsed = FRAME_DATA.safeParse(safeJson(row.data));
    return parsed.success ? { id, ...parsed.data } : null;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
