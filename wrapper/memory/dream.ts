import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type ImportSource, type SourceDocument, sourceDocuments } from './documents.ts';
import { type Memory, MemoryError } from './memory.ts';
import { applyNight, type NightPlan, type NightResult } from './night.ts';
import { checkImportPlan, checkSources, IMPORT_INSTRUCTIONS, importMaterial, INSTRUCTIONS, material } from './plan.ts';

export const STATE_FILE = 'night.json';
export const LOCK_FILE = '.night';
const LOCK_STALE_MS = 60 * 60 * 1000;

export interface DreamStatus {
  last_dream: string | null;
  days_waiting: string[];
  documents_waiting: string[];
  running: boolean;
}

type Dreamed = { day: string; import?: undefined } | { day?: undefined; import: string };

export type DreamStart = Dreamed & {
  token: string;
  instructions: string;
  material: string;
};

export type DayDone = Dreamed &
  NightResult & {
    days_waiting: string[];
  };

interface State {
  through?: string;
  at?: string;
  imported?: Record<string, string>;
}

type Lock = Dreamed & { token: string; hash?: string };

export function dreamStatus(memory: Memory, sources: ImportSource[] = []): DreamStatus {
  return {
    last_dream: readState(memory).at ?? null,
    days_waiting: daysToDream(memory),
    documents_waiting: documentsToDream(memory, sources).map((doc) => doc.name),
    running: heldLock(memory) !== undefined,
  };
}

export function beginDream(memory: Memory, sources: ImportSource[] = []): DreamStart {
  return begin(memory, daysToDream(memory).length > 0 ? undefined : documentsToDream(memory, sources)[0]);
}

export function beginImport(memory: Memory, document: SourceDocument): DreamStart {
  return begin(memory, document);
}

function begin(memory: Memory, document: SourceDocument | undefined): DreamStart {
  const lock: Lock =
    document === undefined ? dayLock(memory) : { token: randomUUID(), import: document.name, hash: document.hash };
  takeLock(memory, lock);
  try {
    return lock.day !== undefined
      ? { token: lock.token, day: lock.day, instructions: INSTRUCTIONS, material: material(memory, lock.day) }
      : {
          token: lock.token,
          import: lock.import,
          instructions: IMPORT_INSTRUCTIONS,
          material: importMaterial(memory, lock.import, document?.text ?? ''),
        };
  } catch (error) {
    releaseLock(memory, lock.token);
    throw error;
  }
}

function dayLock(memory: Memory): Lock {
  const day = daysToDream(memory)[0];
  if (day === undefined) throw new MemoryError('nothing to dream');
  return { token: randomUUID(), day };
}

export function documentsToDream(memory: Memory, sources: ImportSource[]): SourceDocument[] {
  const { imported } = readState(memory);
  return sources.flatMap((source) => sourceDocuments(source)).filter((doc) => imported?.[doc.name] !== doc.hash);
}

export function applyDream(memory: Memory, token: string, plan: NightPlan): DayDone {
  const lock = ownLock(memory, token);
  if (lock.import !== undefined) return applyImport(memory, lock, plan);
  if (!daysToDream(memory).includes(lock.day)) {
    releaseLock(memory, token);
    throw new MemoryError(`${lock.day} is already dreamed`);
  }
  checkSources(memory, lock.day, plan);
  const state: State = { ...readState(memory), through: lock.day, at: memory.now().toISOString() };
  const result = applyNight(memory, plan, {
    day: lock.day,
    read: () => factsRead(memory, lock.day),
    files: { [STATE_FILE]: `${JSON.stringify(state, null, 2)}\n` },
  });
  releaseLock(memory, token);
  return { day: lock.day, ...result, days_waiting: daysToDream(memory) };
}

function applyImport(memory: Memory, lock: Lock & { import: string }, plan: NightPlan): DayDone {
  const before = readState(memory);
  if (before.imported?.[lock.import] === lock.hash) {
    releaseLock(memory, lock.token);
    throw new MemoryError(`${lock.import} is already dreamed`);
  }
  checkImportPlan(memory, lock.import, plan);
  const state: State = {
    ...before,
    at: memory.now().toISOString(),
    imported: { ...before.imported, [lock.import]: lock.hash ?? '' },
  };
  const result = applyNight(memory, plan, {
    imported: lock.import,
    files: { [STATE_FILE]: `${JSON.stringify(state, null, 2)}\n` },
  });
  releaseLock(memory, lock.token);
  return { import: lock.import, ...result, days_waiting: daysToDream(memory) };
}

export function abortDream(memory: Memory, token: string): void {
  ownLock(memory, token);
  releaseLock(memory, token);
}

export function daysToDream(memory: Memory): string[] {
  const { through } = readState(memory);
  const today = memory.today();
  return logDays(memory).filter((day) => day < today && (through === undefined || day > through));
}

function takeLock(memory: Memory, lock: Lock): void {
  const path = join(memory.dir, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, `${JSON.stringify(lock)}\n`, { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (heldLock(memory) !== undefined) break;
      try {
        renameSync(path, `${path}.${randomUUID()}`);
      } catch {}
      for (const name of readdirSync(memory.dir)) {
        if (name.startsWith(`${LOCK_FILE}.`)) rmSync(join(memory.dir, name), { force: true });
      }
    }
  }
  throw new MemoryError('another dream is running; try again later');
}

function heldLock(memory: Memory): Lock | undefined {
  const path = join(memory.dir, LOCK_FILE);
  try {
    if (Date.now() - statSync(path).mtimeMs >= LOCK_STALE_MS) return undefined;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Record<keyof Lock, unknown>>;
    if (typeof raw.token !== 'string') return undefined;
    if (typeof raw.day === 'string') return { token: raw.token, day: raw.day };
    if (typeof raw.import === 'string' && typeof raw.hash === 'string') {
      return { token: raw.token, import: raw.import, hash: raw.hash };
    }
  } catch {}
  return undefined;
}

function ownLock(memory: Memory, token: string): Lock {
  const lock = heldLock(memory);
  if (lock === undefined || lock.token !== token) {
    throw new MemoryError('this dream is not running (it ended or was given up)');
  }
  return lock;
}

function releaseLock(memory: Memory, token: string): void {
  const path = join(memory.dir, LOCK_FILE);
  const aside = join(memory.dir, `${LOCK_FILE}-release.${randomUUID()}`);
  try {
    renameSync(path, aside);
  } catch {
    return;
  }
  try {
    if ((JSON.parse(readFileSync(aside, 'utf8')) as { token?: unknown }).token !== token) linkSync(aside, path);
  } catch {
  } finally {
    rmSync(aside, { force: true });
  }
}

function readState(memory: Memory): State {
  const path = join(memory.dir, STATE_FILE);
  if (!existsSync(path)) return {};
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const imported =
    typeof raw.imported === 'object' && raw.imported !== null
      ? Object.fromEntries(
          Object.entries(raw.imported).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
        )
      : undefined;
  return {
    through: typeof raw.through === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.through) ? raw.through : undefined,
    at: typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : undefined,
    imported,
  };
}

function logDays(memory: Memory): string[] {
  return readdirSync(join(memory.dir, 'log'))
    .map((name) => /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1])
    .filter((day): day is string => day !== undefined)
    .sort();
}

function events(memory: Memory, day: string): { at?: unknown; kind?: unknown }[] {
  return readFileSync(join(memory.dir, 'log', `${day}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as { at?: unknown; kind?: unknown }];
      } catch {
        return [];
      }
    });
}

export function factsRead(memory: Memory, day: string): string[] {
  const names = events(memory, day).flatMap((event) => {
    const e = event as { kind?: unknown; tool?: unknown; files?: unknown };
    if (e.kind !== 'tool' || e.tool !== 'read' || !Array.isArray(e.files)) return [];
    return e.files.flatMap((file) => {
      const path = typeof file === 'string' ? file.replace(/^\.\//, '') : '';
      return path.startsWith('facts/') ? [path.slice('facts/'.length)] : [];
    });
  });
  return [...new Set(names)];
}
