import { randomBytes } from 'node:crypto';

import { z } from 'zod';

import { besideBox, type FrameBox, frameBoxSchema, HOST } from '../src/ui/frame.ts';
import { bodyOf, type Mark, type MarkBody, markBodySchema, MAX_MARKS, sameMark } from '../src/ui/mark.ts';
import type { FrameRow, MarkRow, SpaceRow } from './store.ts';

export interface SpacesStore {
  spaceRows(): SpaceRow[];
  keepSpace(name: string, updatedAt: string): void;
  removeSpace(name: string): boolean;
  frameRows(space: string): FrameRow[];
  frameRow(id: string): FrameRow | null;
  keepFrame(id: string, space: string, data: unknown, updatedAt: string): void;
  removeFrame(id: string): boolean;
  markRows(space: string): MarkRow[];
  markRow(id: string): MarkRow | null;
  keepMark(id: string, space: string, data: unknown): void;
  removeMark(id: string): boolean;
  unreadMarkCount(space: string): number;
  readMarks(space: string, ids: readonly string[]): void;
}

export interface Frame {
  id: string;
  space: string;
  title: string;
  html: string;
  hosts: string[];
  box: FrameBox;
}

export interface SpaceSummary {
  name: string;
  title: string | null;
  updatedAt: string;
}

export interface SpaceContents extends SpaceSummary {
  frames: Frame[];
}

export type KeptMark = Mark & { unread: boolean };

export type MarkKept = 'kept' | 'unchanged' | 'full' | 'elsewhere' | 'no-space';

export type SpaceChange = { space: string; frame?: string };

const FRAME_DATA = z.object({
  title: z.string().min(1),
  html: z.string(),
  hosts: z.array(z.string().regex(HOST)).default([]),
  box: frameBoxSchema.optional(),
});

type Kept = { frame: Frame; updatedAt: string; derived: boolean };

export class Spaces {
  readonly #store: SpacesStore;
  readonly #changed: (change: SpaceChange) => void;
  readonly #now: () => Date;

  constructor(store: SpacesStore, changed: (change: SpaceChange) => void = () => undefined, now = () => new Date()) {
    this.#store = store;
    this.#changed = changed;
    this.#now = now;
  }

  list(limit = Number.POSITIVE_INFINITY): SpaceSummary[] {
    return this.#store
      .spaceRows()
      .slice(0, limit)
      .map((row) => ({ name: row.name, title: titleOf(this.#frames(row.name)), updatedAt: row.updatedAt }));
  }

  get(name: string): SpaceContents | null {
    const row = this.#store.spaceRows().find((it) => it.name === name);
    if (!row) return null;
    const frames = this.#frames(name);
    return {
      name,
      title: titleOf(frames),
      updatedAt: row.updatedAt,
      frames: frames.map(({ frame }) => frame),
    };
  }

  has(name: string): boolean {
    return this.#store.spaceRows().some((it) => it.name === name);
  }

  frame(id: string): Frame | null {
    const row = this.#store.frameRow(id);
    return row ? (this.#frames(row.space).find((kept) => kept.frame.id === id)?.frame ?? null) : null;
  }

  add(space: string, drawn: { title: string; html: string; hosts?: string[] }): Frame {
    const frame: Frame = {
      id: `f-${randomBytes(4).toString('hex')}`,
      space,
      title: drawn.title,
      html: drawn.html,
      hosts: drawn.hosts ?? [],
      box: besideBox(latestOf(this.#frames(space))?.frame.box ?? null),
    };
    this.#keep(frame);
    this.#changed({ space, frame: frame.id });
    return frame;
  }

  change(id: string, drawn: { html: string; title?: string; hosts?: string[] }): Frame | null {
    const kept = this.frame(id);
    if (!kept) return null;
    const frame: Frame = {
      ...kept,
      html: drawn.html,
      title: drawn.title ?? kept.title,
      hosts: drawn.hosts ?? kept.hosts,
    };
    this.#keep(frame);
    this.#changed({ space: frame.space, frame: id });
    return frame;
  }

  place(id: string, box: FrameBox): Frame | null {
    const row = this.#store.frameRow(id);
    const kept = this.frame(id);
    if (!row || !kept) return null;
    this.#settle(row.space);
    const { title, html, hosts, space } = kept;
    this.#store.keepFrame(id, space, { title, html, hosts, box }, row.updatedAt);
    return { ...kept, box };
  }

  remove(id: string): Frame | null {
    const kept = this.frame(id);
    if (!kept) return null;
    this.#settle(kept.space);
    if (!this.#store.removeFrame(id)) return null;
    this.#store.keepSpace(kept.space, this.#now().toISOString());
    this.#changed({ space: kept.space });
    return kept;
  }

  delete(name: string): Frame[] | null {
    const frames = this.#frames(name).map(({ frame }) => frame);
    if (!this.#store.removeSpace(name)) return null;
    this.#changed({ space: name });
    return frames;
  }

  keepMark(space: string, id: string, body: MarkBody): MarkKept {
    if (!this.has(space)) return 'no-space';
    const row = this.#store.markRow(id);
    if (row && row.space !== space) return 'elsewhere';
    const before = row ? markOf(row) : null;
    if (before && sameMark(before, body)) return 'unchanged';
    if (!row && this.#store.markRows(space).length >= MAX_MARKS) return 'full';
    this.#store.keepMark(id, space, bodyOf(body));
    return 'kept';
  }

  removeMark(space: string, id: string): boolean {
    const row = this.#store.markRow(id);
    if (!row) return this.has(space);
    if (row.space !== space) return false;
    this.#store.removeMark(id);
    return true;
  }

  readMarks(space: string, ids: readonly string[]): void {
    this.#store.readMarks(space, ids);
  }

  unreadMarks(space: string): number {
    return this.#store.unreadMarkCount(space);
  }

  marks(space: string): KeptMark[] {
    return this.#store.markRows(space).flatMap((row) => {
      const mark = markOf(row);
      return mark ? [{ ...mark, unread: row.unread }] : [];
    });
  }

  #keep(frame: Frame): void {
    const at = this.#now().toISOString();
    const { id, space, ...data } = frame;
    this.#store.keepFrame(id, space, data, at);
    this.#store.keepSpace(space, at);
  }

  #settle(space: string): void {
    for (const { frame, updatedAt, derived } of this.#frames(space)) {
      if (!derived) continue;
      const { id, title, html, hosts, box } = frame;
      this.#store.keepFrame(id, space, { title, html, hosts, box }, updatedAt);
    }
  }

  #frames(space: string): Kept[] {
    const kept: Kept[] = [];
    for (const row of this.#store.frameRows(space)) {
      const read = frameOf(row, kept.at(-1)?.frame.box ?? null);
      if (read) kept.push(read);
    }
    return kept;
  }
}

function frameOf(row: FrameRow, before: FrameBox | null): Kept | null {
  let data: unknown;
  try {
    data = JSON.parse(row.data);
  } catch {
    return null;
  }
  const parsed = FRAME_DATA.safeParse(data);
  if (!parsed.success) return null;
  const { box, ...rest } = parsed.data;
  return {
    frame: { id: row.id, space: row.space, ...rest, box: box ?? besideBox(before) },
    updatedAt: row.updatedAt,
    derived: box === undefined,
  };
}

function markOf(row: MarkRow): Mark | null {
  let data: unknown;
  try {
    data = JSON.parse(row.data);
  } catch {
    return null;
  }
  const parsed = markBodySchema.safeParse(data);
  return parsed.success ? { id: row.id, ...parsed.data } : null;
}

function latestOf(frames: readonly Kept[]): Kept | null {
  let latest: Kept | null = null;
  for (const it of frames) if (latest === null || it.updatedAt >= latest.updatedAt) latest = it;
  return latest;
}

function titleOf(frames: readonly Kept[]): string | null {
  return latestOf(frames)?.frame.title ?? null;
}
