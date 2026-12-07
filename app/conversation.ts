import { foldWork, isWorkEvent, type Work } from '../src/work.ts';
import { type ActionRequest, type ContextUse, type ModelInfo, type NoticeKind, saidByUser } from '../wrapper/events.ts';
import type { StoredEvent } from './wrapper.ts';

export type Part =
  | { type: 'text'; text: string }
  | { type: 'snippet'; text: string }
  | { type: 'visual'; visualId: string; title: string; html: string; space: string };

export type Item =
  | { kind: 'user'; id: string; text: string; reaction?: string }
  | { kind: 'assistant'; id: string; turnId: string | null; parts: Part[]; failed: boolean }
  | { kind: 'notice'; id: string; notice: NoticeKind; message: string; url?: string };

export interface OpenAction extends ActionRequest {
  actionId: string;
  workId?: string;
  stays?: true;
  retry?: { heard: string; message: string };
}

export interface Step {
  name: string;
  label: string;
}

export interface ConversationState {
  items: Item[];
  actions: OpenAction[];
  turnId: string | null;
  turnStartedAt: number | null;
  tools: Step[];
  lastStep: string | null;
  steps: number;
  lastActivity: 'step' | 'text' | null;
  model: ModelInfo | null;
  context: ContextUse | null;
  start: number;
  lastSeq: number;
  works: ReadonlyMap<string, Work>;
  reports: ReadonlySet<string>;
}

export const EMPTY: ConversationState = {
  items: [],
  actions: [],
  turnId: null,
  turnStartedAt: null,
  tools: [],
  lastStep: null,
  steps: 0,
  lastActivity: null,
  model: null,
  context: null,
  start: 0,
  lastSeq: 0,
  works: new Map(),
  reports: new Set(),
};

const IDLE: Pick<ConversationState, 'turnId' | 'turnStartedAt' | 'tools' | 'lastStep' | 'steps' | 'lastActivity'> = {
  turnId: null,
  turnStartedAt: null,
  tools: [],
  lastStep: null,
  steps: 0,
  lastActivity: null,
};

export function fold(state: ConversationState, event: StoredEvent): ConversationState {
  if (event.seq <= state.lastSeq) return state;
  const next = { ...state, lastSeq: event.seq, works: withWork(state.works, event) };
  switch (event.type) {
    case 'turn-start':
      return {
        ...next,
        items: !saidByUser(event)
          ? state.items
          : [...state.items, { kind: 'user', id: `u-${event.turnId}`, text: event.text }],
        reports: !saidByUser(event) ? new Set(state.reports).add(event.turnId) : state.reports,
        ...IDLE,
        turnId: event.turnId,
        turnStartedAt: startedAt(event.at),
      };
    case 'turn-add':
      if (!saidByUser(event)) return next;
      return {
        ...next,
        items: [...state.items, { kind: 'user', id: `u-add-${event.seq}`, text: event.text }],
      };
    case 'text-delta':
      return {
        ...next,
        items: addPart(state.items, event.turnId, { type: 'text', text: event.text }),
        lastActivity: event.turnId !== null && event.turnId === state.turnId ? 'text' : state.lastActivity,
      };
    case 'snippet':
      return { ...next, items: addPart(state.items, event.turnId, { type: 'snippet', text: event.text }) };
    case 'visual': {
      const space = spaceOf(event);
      const part: Part = { type: 'visual', visualId: event.visualId, title: event.title, html: event.html, space };
      const redrawn = event.visualId
        ? mapVisual(state.items, event.visualId, (old) => ({ ...part, space: old.space }))
        : null;
      return { ...next, items: redrawn ?? addPart(state.items, event.turnId, part, event.seq) };
    }
    case 'visual-closed':
      return { ...next, items: mapVisual(state.items, event.visualId, () => null) ?? state.items };
    case 'space-closed':
      return { ...next, items: withoutSpace(state.items, event.space) };
    case 'moved':
      return { ...next, items: moveParts(state.items, event.from, event.to, event.piece) };
    case 'tool': {
      if (event.turnId !== state.turnId) return next;
      if (event.phase === 'start') {
        const step = { name: event.name, label: event.label || event.name };
        return { ...next, tools: [...state.tools, step], steps: state.steps + 1, lastActivity: 'step' };
      }
      const index = state.tools.findLastIndex((step) => step.name === event.name);
      if (index === -1) return next;
      const ended = state.tools[index] as Step;
      return {
        ...next,
        tools: state.tools.filter((_, i) => i !== index),
        lastStep: ended.label,
        lastActivity: 'step',
      };
    }
    case 'status':
      return {
        ...next,
        model: event.model ?? state.model,
        context: event.context ?? state.context,
      };
    case 'action':
      return {
        ...next,
        actions: [
          ...state.actions,
          {
            actionId: event.actionId,
            kind: event.kind,
            question: event.question,
            options: event.options,
            ...(event.detail ? { detail: event.detail } : {}),
            ...(event.fields?.length ? { fields: event.fields } : {}),
            ...(event.workId ? { workId: event.workId } : {}),
            ...(event.stays ? { stays: true } : {}),
          },
        ],
      };
    case 'action-retry':
      return {
        ...next,
        actions: state.actions.map((action) =>
          action.actionId === event.actionId
            ? { ...action, retry: { heard: event.heard, message: event.message } }
            : action,
        ),
      };
    case 'action-closed': {
      const actions = state.actions.filter((action) => action.actionId !== event.actionId);
      if (event.by !== 'words' || !event.heard) return { ...next, actions };
      return {
        ...next,
        actions,
        items: [...state.items, { kind: 'user', id: `u-action-${event.actionId}`, text: event.heard }],
      };
    }
    case 'notice':
      if (repeatedNotice(state.items, state.start, event)) return next;
      return {
        ...next,
        items: [
          ...state.items,
          {
            kind: 'notice',
            id: `n-${event.seq}`,
            notice: event.kind,
            message: event.message,
            ...(event.url ? { url: event.url } : {}),
          },
        ],
      };
    case 'reaction': {
      const start = state.items.findIndex((item) => item.kind === 'user' && item.id === `u-${event.turnId}`);
      if (start < 0) return next;
      let at = start;
      for (let index = state.items.length - 1; index > start; index--) {
        if (state.items[index]?.kind === 'user') {
          at = index;
          break;
        }
      }
      return {
        ...next,
        items: state.items.map((item, index) =>
          index === at && item.kind === 'user' ? { ...item, reaction: event.emoji } : item,
        ),
      };
    }
    case 'cleared':
      return {
        ...next,
        ...IDLE,
        actions: state.actions.filter((action) => action.stays),
        context: null,
        start: state.items.length,
      };
    case 'turn-end': {
      const items =
        event.reason === 'failed'
          ? state.items.map((item) =>
              item.kind === 'assistant' && item.turnId === event.turnId ? { ...item, failed: true } : item,
            )
          : state.items;
      if (event.turnId !== state.turnId) return { ...next, items };
      return { ...next, items, ...IDLE };
    }
    default:
      return next;
  }
}

function withWork(works: ReadonlyMap<string, Work>, event: StoredEvent): ReadonlyMap<string, Work> {
  if (!isWorkEvent(event)) return works;
  const next = new Map(works);
  foldWork(next, event);
  return next;
}

function repeatedNotice(items: Item[], from: number, event: Extract<StoredEvent, { type: 'notice' }>): boolean {
  const start = Math.max(from, items.findLastIndex((item) => item.kind === 'user') + 1);
  return items
    .slice(start)
    .some(
      (item) =>
        item.kind === 'notice' &&
        item.notice === event.kind &&
        item.message === event.message &&
        item.url === event.url,
    );
}

export function spaceOf(event: Extract<StoredEvent, { type: 'visual' }>): string {
  return event.space || event.visualId || `p-${event.seq}`;
}

export type OrbState = 'offline' | 'idle' | 'thinking' | 'working' | 'answering' | 'waiting';

export function orbState(state: ConversationState, connected: boolean): OrbState {
  if (!connected) return 'offline';
  if (state.actions.length > 0) return 'waiting';
  if (state.turnId === null) return 'idle';
  if (state.tools.length > 0) return 'working';
  return state.lastActivity === 'text' ? 'answering' : 'thinking';
}

function opensExchange(state: ConversationState, item: Item): boolean {
  return item.kind === 'user' || (item.kind === 'assistant' && item.turnId !== null && state.reports.has(item.turnId));
}

export function lastExchange(state: ConversationState): Item[] {
  const items = state.items.slice(state.start);
  const start = items.findLastIndex((item) => opensExchange(state, item));
  if (start !== -1) return items.slice(start);
  return items.filter((item) => item.kind === 'notice');
}

export const EARLIER_EXCHANGES = 50;

export function recentExchanges(
  state: ConversationState,
  earlier: number = EARLIER_EXCHANGES,
): { items: Item[]; from: number } {
  const items = state.items.slice(state.start);
  const owners = items.flatMap((item, index) => (opensExchange(state, item) ? [index] : []));
  const last = owners.at(-1);
  if (last === undefined) return { items: lastExchange(state), from: 0 };
  const first = owners[Math.max(0, owners.length - 1 - Math.max(0, earlier))] ?? last;
  return { items: items.slice(first), from: last - first };
}

export interface Shown {
  key: string;
  part: VisualPart;
}

export function spaceParts(state: ConversationState, space: string): Shown[] {
  return shownParts(state).filter(({ part }) => part.space === space);
}

export function spaceTitle(shown: Shown[]): string | null {
  return shown.at(-1)?.part.title ?? null;
}

export function shownParts(state: ConversationState): Shown[] {
  return state.items.flatMap((item) =>
    item.kind === 'assistant'
      ? item.parts.flatMap((part, index): Shown[] =>
          part.type !== 'visual' ? [] : [{ key: part.visualId ? `v-${part.visualId}` : `${item.id}-${index}`, part }],
        )
      : [],
  );
}

export interface Snippet {
  key: string;
  text: string;
}

export function snippetsOf(item: Item): Snippet[] {
  if (item.kind !== 'assistant') return [];
  return item.parts.flatMap((part, index) =>
    part.type === 'snippet' ? [{ key: `${item.id}-${index}`, text: part.text }] : [],
  );
}

export type NoticeItem = Extract<Item, { kind: 'notice' }>;

const SAYS_WHY_IT_FAILED: ReadonlySet<NoticeKind> = new Set([
  'failed',
  'blocked',
  'limit',
  'stopped',
  'permission',
  'sign-in',
  'not-installed',
]);

export function outsideNotices(state: ConversationState): NoticeItem[] {
  const items = state.items.slice(state.start);
  const since = items.slice(items.findLastIndex((item) => item.kind === 'user') + 1);
  const notices = since.filter((item): item is NoticeItem => item.kind === 'notice');
  const failed = since.findLast((item) => item.kind === 'assistant' && item.failed);
  if (!failed || notices.some((notice) => SAYS_WHY_IT_FAILED.has(notice.notice))) return notices;
  return [...notices, { kind: 'notice', id: `failed-${failed.id}`, notice: 'failed', message: '' }];
}

export function latestSnippets(state: ConversationState): Snippet[] {
  const items = state.items.slice(state.start);
  const since = items.findLastIndex((item) => item.kind === 'user');
  return items.slice(since + 1).flatMap(snippetsOf);
}

function startedAt(at: string | undefined): number {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(time) ? time : Date.now();
}

function addPart(items: Item[], turnId: string | null, part: Part, seq?: number): Item[] {
  const last = items.at(-1);
  if (turnId !== null && last?.kind === 'assistant' && last.turnId === turnId) {
    return [...items.slice(0, -1), { ...last, parts: withPart(last.parts, part) }];
  }
  if (turnId !== null) {
    const index = items.findLastIndex((item) => item.kind === 'assistant' && item.turnId === turnId);
    const found = items[index];
    const spokeSince = items.slice(index + 1).some((item) => item.kind === 'user');
    if (found?.kind === 'assistant' && !spokeSince) {
      return items.map((item, i) => (i === index ? { ...found, parts: withPart(found.parts, part) } : item));
    }
    if (found)
      return [...items, { kind: 'assistant', id: `a-${turnId}-${items.length}`, turnId, parts: [part], failed: false }];
  }
  const id = turnId === null ? `a-free-${seq ?? items.length}` : `a-${turnId}`;
  return [...items, { kind: 'assistant', id, turnId, parts: [part], failed: false }];
}

function withoutSpace(items: Item[], space: string): Item[] {
  return items.map((item) =>
    item.kind === 'assistant' && item.parts.some((part) => part.type === 'visual' && part.space === space)
      ? { ...item, parts: item.parts.filter((part) => part.type !== 'visual' || part.space !== space) }
      : item,
  );
}

function moveParts(items: Item[], from: string, to: string, piece?: number): Item[] {
  let at = -1;
  return items.map((item) => {
    if (item.kind !== 'assistant') return item;
    let changed = false;
    const parts = item.parts.map((part) => {
      if (part.type !== 'visual' || part.space !== from) return part;
      at += 1;
      if (piece !== undefined && at !== piece) return part;
      changed = true;
      return { ...part, space: to };
    });
    return changed ? { ...item, parts } : item;
  });
}

export type VisualPart = Extract<Part, { type: 'visual' }>;

function mapVisual(items: Item[], visualId: string, change: (part: VisualPart) => Part | null): Item[] | null {
  let found = false;
  const next = items.map((item) => {
    if (item.kind !== 'assistant' || !item.parts.some((p) => p.type === 'visual' && p.visualId === visualId)) {
      return item;
    }
    found = true;
    const parts = item.parts.flatMap((p) => {
      if (p.type !== 'visual' || p.visualId !== visualId) return [p];
      const changed = change(p);
      return changed ? [changed] : [];
    });
    return { ...item, parts };
  });
  return found ? next : null;
}

function withPart(parts: Part[], part: Part): Part[] {
  const last = parts.at(-1);
  if (part.type === 'text' && last?.type === 'text')
    return [...parts.slice(0, -1), { type: 'text', text: last.text + part.text }];
  return [...parts, part];
}
