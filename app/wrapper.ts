import { invoke } from '@tauri-apps/api/core';

import { type EdgeCard, type Looking, LOOKING_AT_NOTHING } from '../src/edge-card.ts';
import type { Effort } from '../src/effort.ts';
import type { IdleMinutes } from '../src/idle.ts';
import type { InboxItem } from '../src/inbox.ts';
import { isLanguage, type Language } from '../src/language.ts';
import type { PermissionMode } from '../src/permission-mode.ts';
import type { ScheduleView, ScheduleWhen } from '../src/schedule.ts';
import type { AlwaysItem } from '../wrapper/always.ts';
import type { BoardStatus } from '../wrapper/board.ts';
import type { DebugWork } from '../wrapper/debug-works.ts';
import type { DictationRequest, Tidied } from '../wrapper/dictation.ts';
import type {
  ContextDetail,
  JarvisEvent,
  LiveEvent,
  ModelChoice,
  PastAction,
  SettingsView,
  SignInState,
} from '../wrapper/events.ts';
import type { Skill } from '../wrapper/extensions.ts';
import type { ServerInside } from '../wrapper/mcp-inspect.ts';
import type { PanelTiming } from '../wrapper/timings.ts';
import type { SetSummary, SetView } from '../wrapper/transcription-eval.ts';
import type { VisualFetched, VisualFetchRequest } from '../wrapper/visual-fetch.ts';
import type { VoiceNow } from '../wrapper/voice-calls.ts';
import { followWrapper, wrapperFetch } from './wrapper-link.ts';

export type { ServerInside, SignInState };

export interface Connection {
  baseUrl: string;
  token: string;
}

export type StoredEvent = JarvisEvent & { seq: number; at?: string };

export interface Models {
  choices: ModelChoice[];
  defaultLabel: string;
  selected: string | null;
  efforts: Effort[];
  effort: Effort | null;
  pending: boolean;
}

export async function connect(): Promise<Connection | null> {
  try {
    return await invoke<Connection>('connection');
  } catch {
    return null;
  }
}

export function openLink(url: string): Promise<void> {
  return invoke('open_link', { url });
}

export function openSpace(space: string, title: string | null = null, width: number | null = null): Promise<void> {
  return invoke('open_space', { space, title, width });
}

export function fitBeside(width: number, height: number): Promise<void> {
  return invoke('fit_beside', { width, height });
}

export function openContext(title: string): Promise<void> {
  return invoke('open_context', { title });
}

export function closeSpace(space: string): Promise<void> {
  return invoke('close_space', { space });
}

export function spaceOpen(space: string): Promise<boolean> {
  return invoke<boolean>('space_open', { space });
}

export function looking(): Promise<Looking> {
  return invoke<Looking>('looking').catch(() => LOOKING_AT_NOTHING);
}

export function showCard(card: EdgeCard | null): Promise<void> {
  return invoke('show_card', { card });
}

export interface ScreenTop {
  bar: number;
  notch: number;
  glass?: boolean;
}

export interface GlassPane {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

export function placePanel(
  placement: 'notch' | 'screen',
  width: number,
  height: number,
  glass: GlassPane | null = null,
): Promise<ScreenTop> {
  return invoke<ScreenTop>('place_panel', { placement, width, height, glass });
}

export function lowerPanel(): Promise<void> {
  return invoke<void>('lower_panel');
}

export function focusPanel(): Promise<void> {
  return invoke<void>('focus_panel');
}

export function releasePanel(): Promise<void> {
  return invoke<void>('release_panel');
}

export function startAtLogin(): Promise<boolean> {
  return invoke<boolean>('start_at_login');
}

export function setStartAtLogin(on: boolean): Promise<boolean> {
  return invoke<boolean>('set_start_at_login', { on });
}

export function placeEdge(width: number, height: number): Promise<void> {
  return invoke('place_edge', { width, height });
}

export function hideEdge(): Promise<void> {
  return invoke('hide_edge');
}

export function focusEdge(): Promise<void> {
  return invoke('focus_edge');
}

export function releaseEdge(): Promise<void> {
  return invoke('release_edge');
}

export function showSettings(): Promise<void> {
  return invoke('show_settings');
}

export function openEval(title: string): Promise<void> {
  return invoke('open_eval', { title });
}

export type SettingsChange = { message: string } | { error: string } | { status: number };

export async function readLanguage(connection: Connection): Promise<Language | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/language`, { headers: clientHeaders(connection) });
    const body = (await response.json()) as { language?: unknown };
    return response.ok && isLanguage(body.language) ? body.language : null;
  } catch {
    return null;
  }
}

export async function saveLanguage(connection: Connection, language: Language): Promise<boolean> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/language`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify({ language }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export type BoardView = BoardStatus;

export type BoardChange = { on: boolean } | { team: string | null } | { name: string | null };

export async function readBoard(connection: Connection): Promise<BoardView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/board`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as BoardView) : null;
  } catch {
    return null;
  }
}

export async function saveBoard(connection: Connection, change: BoardChange): Promise<BoardView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/board`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify(change),
    });
    return response.ok ? ((await response.json()) as BoardView) : null;
  } catch {
    return null;
  }
}

export interface ScheduleDraft {
  name: string;
  when: ScheduleWhen;
  prompt: string;
  on?: boolean;
}

export type ScheduleSaved = { ok: true } | { ok: false; reason: string | null };

export async function readSchedules(connection: Connection): Promise<ScheduleView[] | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/schedules`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as { schedules: ScheduleView[] }).schedules : null;
  } catch {
    return null;
  }
}

export async function saveSchedule(
  connection: Connection,
  id: string | null,
  change: Partial<ScheduleDraft>,
): Promise<ScheduleSaved> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/schedules${id ? `/${encodeURIComponent(id)}` : ''}`, {
      method: id ? 'PUT' : 'POST',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify(change),
    });
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    return { ok: false, reason: response.status === 422 && typeof body?.error === 'string' ? body.error : null };
  } catch {
    return { ok: false, reason: null };
  }
}

export async function removeSchedule(connection: Connection, id: string): Promise<boolean> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/schedules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: clientHeaders(connection),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function openBoardPage(connection: Connection, title: string): Promise<boolean> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/board/page`, {
      method: 'POST',
      headers: clientHeaders(connection),
    });
    if (!response.ok) return false;
    const { ticket } = (await response.json()) as { ticket?: unknown };
    if (typeof ticket !== 'string') return false;
    await invoke('open_board', { ticket, title });
    return true;
  } catch {
    return false;
  }
}

export interface DebugView {
  on: boolean;
  repo: string | null;
  repoProblem: 'none' | 'not-absolute' | 'not-jarvish' | null;
  build?: string | null;
}

export async function readDebug(connection: Connection): Promise<DebugView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as DebugView) : null;
  } catch {
    return null;
  }
}

export async function saveDebug(
  connection: Connection,
  change: { on: boolean } | { repo: string },
): Promise<DebugView | { error: string } | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify(change),
    });
    const body = (await response.json()) as DebugView | { error: string };
    return response.ok || 'error' in body ? body : null;
  } catch {
    return null;
  }
}

export type { DebugWork };

export async function readWorks(connection: Connection): Promise<DebugWork[] | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug/works`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as { works: DebugWork[] }).works : null;
  } catch {
    return null;
  }
}

export interface RestartEnd {
  status: string;
  at: string;
}

export async function readRestart(
  connection: Connection,
): Promise<{ running: boolean; last: RestartEnd | null } | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug/restart`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as { running: boolean; last: RestartEnd | null }) : null;
  } catch {
    return null;
  }
}

export async function startRestart(connection: Connection): Promise<{ at: string } | { error: string } | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug/restart`, {
      method: 'POST',
      headers: clientHeaders(connection),
    });
    const body = (await response.json()) as { at: string } | { error: string };
    return response.ok || 'error' in body ? body : null;
  } catch {
    return null;
  }
}

export async function readEvalSets(connection: Connection): Promise<SetSummary[] | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug/eval/sets`, {
      headers: clientHeaders(connection),
    });
    return response.ok ? ((await response.json()) as { sets: SetSummary[] }).sets : null;
  } catch {
    return null;
  }
}

export async function readEvalSet(connection: Connection, id: string): Promise<SetView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug/eval/sets/${encodeURIComponent(id)}`, {
      headers: clientHeaders(connection),
    });
    return response.ok ? ((await response.json()) as SetView) : null;
  } catch {
    return null;
  }
}

export async function makeEvalSet(
  connection: Connection,
  source: SetSummary['source'],
): Promise<SetView | 'none' | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/debug/eval/sets`, {
      method: 'POST',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify({ source }),
    });
    if (response.status === 404) return 'none';
    return response.ok ? ((await response.json()) as SetView) : null;
  } catch {
    return null;
  }
}

export interface AssistantView {
  name: string;
  calling: string;
}

export async function readAssistant(connection: Connection): Promise<AssistantView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/assistant`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as AssistantView) : null;
  } catch {
    return null;
  }
}

export async function saveAssistant(
  connection: Connection,
  change: Partial<AssistantView>,
): Promise<AssistantView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/assistant`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify(change),
    });
    return response.ok ? ((await response.json()) as AssistantView) : null;
  } catch {
    return null;
  }
}

export interface VocabularyWord {
  word: string;
  readings: string[];
  mistakes: string[];
}

export async function readVocabulary(connection: Connection): Promise<VocabularyWord[] | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/vocabulary`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as { words: VocabularyWord[] }).words : null;
  } catch {
    return null;
  }
}

export async function changeVocabulary(
  connection: Connection,
  change: { put: VocabularyWord; was?: string } | { remove: string },
): Promise<VocabularyWord[] | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/vocabulary`, {
      method: 'put' in change ? 'PUT' : 'DELETE',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify(
        'put' in change
          ? change.was === undefined
            ? change.put
            : { ...change.put, was: change.was }
          : { word: change.remove },
      ),
    });
    return response.ok ? ((await response.json()) as { words: VocabularyWord[] }).words : null;
  } catch {
    return null;
  }
}

export interface MemoryView {
  dir: string;
  judges: boolean;
  hour: number | null;
  lastDream: string | null;
  importing: number;
  running: boolean;
}

export async function readMemory(connection: Connection): Promise<MemoryView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/memory`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as MemoryView) : null;
  } catch {
    return null;
  }
}

export async function setDreamHour(connection: Connection, hour: number | null): Promise<MemoryView | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/memory/schedule`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify({ hour }),
    });
    return response.ok ? ((await response.json()) as MemoryView) : null;
  } catch {
    return null;
  }
}

export type MemoryRefused = 'not-absolute' | 'dreaming' | 'unusable';
export type MemoryChange = MemoryView | { error: MemoryRefused } | null;

async function changeMemory(
  connection: Connection,
  method: string,
  path: string,
  body: unknown,
): Promise<MemoryChange> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/memory/${path}`, {
      method,
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status === 409) return (await response.json()) as { error: MemoryRefused };
    return response.ok ? ((await response.json()) as MemoryView) : null;
  } catch {
    return null;
  }
}

export function setMemoryDir(connection: Connection, dir: string): Promise<MemoryChange> {
  return changeMemory(connection, 'PUT', 'dir', { dir });
}

export interface MemoryNote {
  text: string;
  length: number;
  max: number;
}

export type FactKind = 'semantic' | 'episodic' | 'procedural';

export interface SessionLine {
  at: string;
  speaker: 'user' | 'assistant';
  text: string;
}

export interface MemoryFact {
  name: string;
  kind: FactKind;
  text: string;
  strength: number;
  lastUsed: string;
  said: (SessionLine | { document: string })[];
}

async function readMemoryPart<T>(connection: Connection, path: string): Promise<T | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/memory/${path}`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

export function readMemoryNote(connection: Connection): Promise<MemoryNote | null> {
  return readMemoryPart<MemoryNote>(connection, 'note');
}

export async function readMemoryFacts(connection: Connection): Promise<MemoryFact[] | null> {
  return (await readMemoryPart<{ facts: MemoryFact[] }>(connection, 'facts'))?.facts ?? null;
}

export async function readSessionDays(connection: Connection): Promise<string[] | null> {
  return (await readMemoryPart<{ days: string[] }>(connection, 'sessions'))?.days ?? null;
}

export async function readSession(connection: Connection, day: string): Promise<SessionLine[] | null> {
  return (
    (await readMemoryPart<{ lines: SessionLine[] }>(connection, `sessions/${encodeURIComponent(day)}`))?.lines ?? null
  );
}

export interface AlwaysView {
  items: AlwaysItem[];
  broken?: string;
  soul: string;
  soulText: string | null;
  servers: string[];
}

export async function readAlways(connection: Connection): Promise<AlwaysView> {
  const response = await wrapperFetch(`${connection.baseUrl}/always`, { headers: clientHeaders(connection) });
  if (!response.ok) throw new Error(`always: HTTP ${response.status}`);
  return (await response.json()) as AlwaysView;
}

export async function saveAlways(
  connection: Connection,
  items: AlwaysItem[],
): Promise<{ items: AlwaysItem[] } | { error: string } | { status: number }> {
  const response = await wrapperFetch(`${connection.baseUrl}/always`, {
    method: 'PUT',
    headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  const answer = (await response.json().catch(() => null)) as { items: AlwaysItem[] } | { error: string } | null;
  return answer ?? { status: response.status };
}

export async function saveSoul(
  connection: Connection,
  text: string,
): Promise<{ soulText: string | null } | { error: string } | { status: number }> {
  const response = await wrapperFetch(`${connection.baseUrl}/always/soul`, {
    method: 'PUT',
    headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const answer = (await response.json().catch(() => null)) as { soulText: string | null } | { error: string } | null;
  return answer ?? { status: response.status };
}

function clientHeaders(connection: Connection): Record<string, string> {
  return { authorization: `Bearer ${connection.token}` };
}

export async function warmDictation(connection: Connection): Promise<void> {
  await wrapperFetch(`${connection.baseUrl}/dictation/warm`, { method: 'POST', headers: clientHeaders(connection) });
}

export async function tidyDictation(connection: Connection, request: DictationRequest): Promise<string> {
  const response = await wrapperFetch(`${connection.baseUrl}/dictation`, {
    method: 'POST',
    headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error(`the wrapper answered ${response.status}`);
  const tidied = (await response.json()) as Tidied;
  return tidied.text;
}

export type ServerSource = 'added' | 'plugin';

function serversPath(source: ServerSource): string {
  return source === 'plugin' ? 'plugin-servers' : 'mcp-servers';
}

export class SettingsClient {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  async read(): Promise<SettingsView> {
    const response = await wrapperFetch(this.#url(''), { headers: this.#headers() });
    if (!response.ok) throw new Error(`extensions: HTTP ${response.status}`);
    return (await response.json()) as SettingsView;
  }

  addServer(server: unknown): Promise<SettingsChange> {
    return this.#change('POST', 'mcp-servers', server);
  }

  async inside(
    name: string,
    source: ServerSource = 'added',
  ): Promise<ServerInside | { unreachable: string } | { error: string } | { status: number }> {
    const response = await wrapperFetch(this.#url(`${serversPath(source)}/${encodeURIComponent(name)}/inside`), {
      headers: this.#headers(),
    });
    const answer = (await response.json().catch(() => null)) as ServerInside | { unreachable: string } | null;
    return answer ?? { status: response.status };
  }

  editServer(name: string, server: unknown): Promise<SettingsChange> {
    return this.#change('PUT', `mcp-servers/${encodeURIComponent(name)}`, server);
  }

  removeServer(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `mcp-servers/${encodeURIComponent(name)}`);
  }

  setVariable(name: string, value: string): Promise<SettingsChange> {
    return this.#change('PUT', `variables/${encodeURIComponent(name)}`, { value });
  }

  removeVariable(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `variables/${encodeURIComponent(name)}`);
  }

  allowTool(server: string, tool: string, source: ServerSource = 'added'): Promise<SettingsChange> {
    return this.#change('POST', `${serversPath(source)}/${encodeURIComponent(server)}/allowed`, { tool });
  }

  askAgain(server: string, tool: string, source: ServerSource = 'added'): Promise<SettingsChange> {
    return this.#change(
      'DELETE',
      `${serversPath(source)}/${encodeURIComponent(server)}/allowed/${encodeURIComponent(tool)}`,
    );
  }

  addPlugin(path: string): Promise<SettingsChange> {
    return this.#change('POST', 'plugins', { path });
  }

  removePlugin(path: string): Promise<SettingsChange> {
    return this.#change('DELETE', `plugins?path=${encodeURIComponent(path)}`);
  }

  movePlugin(from: string, path: string): Promise<SettingsChange> {
    return this.#change('PUT', 'plugins', { from, path });
  }

  async skill(name: string): Promise<Skill | null> {
    const response = await wrapperFetch(this.#url(`skills/${encodeURIComponent(name)}`), { headers: this.#headers() });
    return response.ok ? ((await response.json()) as Skill) : null;
  }

  addSkill(skill: Skill): Promise<SettingsChange> {
    return this.#change('POST', 'skills', skill);
  }

  editSkill(skill: Skill): Promise<SettingsChange> {
    return this.#change('PUT', `skills/${encodeURIComponent(skill.name)}`, skill);
  }

  removeSkill(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `skills/${encodeURIComponent(name)}`);
  }

  async #change(method: string, path: string, body?: unknown): Promise<SettingsChange> {
    const response = await wrapperFetch(this.#url(path), {
      method,
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const answer = (await response.json().catch(() => null)) as SettingsChange | null;
    return answer ?? { status: response.status };
  }

  #url(path: string): string {
    return `${this.#connection.baseUrl}/extensions${path ? `/${path}` : ''}`;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#connection.token}` };
  }
}

export type SendResult =
  | { turnId: string; seq: number; added?: true }
  | { answered: string; choice: string }
  | { closed: string }
  | { duplicate: true }
  | { ignored: true };

export class InboxClient {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  async items(): Promise<InboxItem[]> {
    const response = await wrapperFetch(this.#url(''), { headers: this.#headers() });
    if (!response.ok) throw new Error(`inbox: HTTP ${response.status}`);
    return ((await response.json()) as { items: InboxItem[] }).items;
  }

  async done(id: string): Promise<boolean> {
    return (await this.#post(`${encodeURIComponent(id)}/done`, {})).ok;
  }

  async later(id: string): Promise<boolean> {
    return (await this.#post(`${encodeURIComponent(id)}/later`, {})).ok;
  }

  #post(path: string, body: unknown): Promise<Response> {
    return wrapperFetch(this.#url(path), {
      method: 'POST',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  #url(path: string): string {
    return `${this.#connection.baseUrl}/inbox${path ? `/${path}` : ''}`;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#connection.token}` };
  }
}

export class SignInClient {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  async status(): Promise<SignInState | null> {
    const response = await wrapperFetch(this.#url('sign-in'), { headers: this.#headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`sign-in: HTTP ${response.status}`);
    return (await response.json()) as SignInState;
  }

  async start(): Promise<SignInState> {
    const response = await wrapperFetch(this.#url('sign-in'), { method: 'POST', headers: this.#headers() });
    if (!response.ok) throw new Error(`sign-in: HTTP ${response.status}`);
    return (await response.json()) as SignInState;
  }

  async code(code: string): Promise<boolean> {
    const response = await wrapperFetch(this.#url('sign-in/code'), {
      method: 'POST',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    return response.status === 204;
  }

  #url(path: string): string {
    return `${this.#connection.baseUrl}/claude/${path}`;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#connection.token}` };
  }
}

const ANSWER_TIMEOUT_MS = 10_000;

export class WrapperClient {
  readonly #connection: Connection;
  readonly #conversation: string;

  constructor(connection: Connection, conversation: string) {
    this.#connection = connection;
    this.#conversation = conversation;
  }

  send(text: string, key: string, from: { voice?: boolean; looking?: Looking } = {}): Promise<SendResult> {
    const { voice, looking } = from;
    const body = { text, key, voice, looking: looking?.space, card: looking?.card };
    return this.#post('messages', body).then((response) => response.json() as Promise<SendResult>);
  }

  async seen(inboxId: string): Promise<boolean> {
    const response = await this.#post('seen', { inbox: inboxId }, [404]);
    return response.status === 204;
  }

  async answer(actionId: string, choice: string, values?: Record<string, string>): Promise<boolean> {
    const body = values ? { choice, values } : { choice };
    const response = await this.#post(`answers/${encodeURIComponent(actionId)}`, body, [404], ANSWER_TIMEOUT_MS);
    return response.status === 204;
  }

  async models(): Promise<Models> {
    const response = await wrapperFetch(this.#url('models'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`models: HTTP ${response.status}`);
    return (await response.json()) as Models;
  }

  async setModel(model: string | null): Promise<boolean> {
    const response = await this.#post('model', { model }, [404]);
    return response.status === 204;
  }

  async setEffort(effort: Effort | null): Promise<boolean> {
    const response = await this.#post('effort', { effort }, [404]);
    return response.status === 204;
  }

  async abort(): Promise<void> {
    await this.#post('abort', {});
  }

  async warm(): Promise<void> {
    await this.#post('warm', {});
  }

  async timing(timing: PanelTiming): Promise<void> {
    await this.#post('timings', timing);
  }

  async answerVisualCall(callId: string, answer: { result: unknown } | { error: string }): Promise<boolean> {
    const response = await this.#post(`visual-calls/${encodeURIComponent(callId)}`, answer, [404]);
    return response.status === 204;
  }

  async answerVoiceCall(callId: string, answer: { result: VoiceNow } | { error: string }): Promise<boolean> {
    const response = await this.#post(`voice-calls/${encodeURIComponent(callId)}`, answer, [404]);
    return response.status === 204;
  }

  async visualFetch(visualId: string, request: VisualFetchRequest): Promise<VisualFetched | null> {
    const response = await this.#post(`visuals/${encodeURIComponent(visualId)}/fetch`, request, [404]);
    return response.status === 404 ? null : ((await response.json()) as VisualFetched);
  }

  async visualChanges(visualId: string, changes: unknown[]): Promise<void> {
    await this.#post(`visuals/${encodeURIComponent(visualId)}/changes`, { changes }, [404]);
  }

  async visualErrors(visualId: string, errors: string[]): Promise<void> {
    await this.#post(`visuals/${encodeURIComponent(visualId)}/errors`, { errors }, [404]);
  }

  async context(): Promise<ContextDetail | null> {
    const response = await wrapperFetch(this.#url('context'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`context: HTTP ${response.status}`);
    return ((await response.json()) as { detail: ContextDetail | null }).detail;
  }

  async spaces(): Promise<unknown> {
    const response = await wrapperFetch(this.#url('spaces'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`spaces: HTTP ${response.status}`);
    return await response.json();
  }

  async closeSpace(space: string): Promise<void> {
    await this.#post(`spaces/${encodeURIComponent(space)}/close`, {}, [404]);
  }

  async pastActions(): Promise<PastAction[]> {
    const response = await wrapperFetch(this.#url('past-actions'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`past-actions: HTTP ${response.status}`);
    return ((await response.json()) as { actions: PastAction[] }).actions;
  }

  async listedSpaces(): Promise<unknown> {
    const response = await wrapperFetch(this.#url('listed-spaces'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`listed-spaces: HTTP ${response.status}`);
    return await response.json();
  }

  async openSpace(space: string): Promise<boolean> {
    return (await this.#post(`spaces/${encodeURIComponent(space)}/open`, {}, [404])).status === 204;
  }

  async deleteSpace(space: string): Promise<boolean> {
    return (await this.#post(`spaces/${encodeURIComponent(space)}/delete`, {}, [404])).status === 204;
  }

  async follow(
    after: number,
    onEvent: (event: StoredEvent) => void,
    signal: AbortSignal,
    onLive: (event: LiveEvent) => void = () => {},
  ): Promise<void> {
    let last = after;
    while (!signal.aborted) {
      try {
        await followWrapper(this.#url(`events?after=${last}`), this.#headers(), signal, (event) => {
          if (!event.data) return;
          if (event.id === null) {
            onLive(JSON.parse(event.data) as LiveEvent);
            return;
          }
          const seq = Number(event.id);
          if (!Number.isSafeInteger(seq)) return;
          last = seq;
          onEvent({ ...(JSON.parse(event.data) as JarvisEvent), seq });
        });
      } catch (error) {
        if (signal.aborted) return;
        console.warn('[jarvis] events stream ended:', error);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  async #post(path: string, body: unknown, ok: number[] = [], timeoutMs?: number): Promise<Response> {
    const response = await wrapperFetch(this.#url(path), {
      method: 'POST',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    if (!response.ok && !ok.includes(response.status)) throw new Error(`${path}: HTTP ${response.status}`);
    return response;
  }

  #url(path: string): string {
    return `${this.#connection.baseUrl}/conversations/${encodeURIComponent(this.#conversation)}/${path}`;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#connection.token}` };
  }
}

export interface OutsideCommand {
  command: string;
  more: boolean;
}

export interface VisualRead {
  title: string;
  host: string;
}

export interface SetupView {
  onboarded: boolean;
  harness: string;
  auth: 'subscription' | 'api-key';
  permissionMode: PermissionMode;
  idleMinutes: IdleMinutes;
  networkHosts: string[];
  outsideCommands: OutsideCommand[];
  visualReads: VisualRead[];
  apiKey: { available: boolean; stored: boolean };
}

export type SetupChange = Partial<Pick<SetupView, 'onboarded' | 'auth' | 'permissionMode' | 'idleMinutes'>>;

export interface PluginsView {
  harness: string;
  chosen: boolean;
  owned: { id: string; name: string; marketplace: string; version?: string; description?: string; on: boolean }[];
}

export interface PluginsChange {
  carried: string[];
}

export type FolderAccess = Record<'desktop' | 'documents' | 'downloads', 'granted' | 'denied' | 'missing'>;

export class SetupClient {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  async read(): Promise<SetupView | null> {
    const response = await wrapperFetch(this.#url(''), { headers: clientHeaders(this.#connection) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`setup: HTTP ${response.status}`);
    return (await response.json()) as SetupView;
  }

  change(change: SetupChange): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('PUT', '', change);
  }

  saveKey(key: string): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('PUT', 'api-key', { key });
  }

  removeKey(): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('DELETE', 'api-key');
  }

  allowHost(host: string): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('POST', 'network-hosts', { host });
  }

  removeHost(host: string): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('DELETE', `network-hosts/${encodeURIComponent(host)}`);
  }

  removeOutsideCommand(rule: OutsideCommand): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('DELETE', 'outside-commands', rule);
  }

  removeVisualRead(read: VisualRead): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('DELETE', 'visual-reads', read);
  }

  async accessibility(): Promise<'granted' | 'missing' | 'unknown'> {
    const response = await wrapperFetch(this.#url('mac'), { headers: clientHeaders(this.#connection) });
    if (!response.ok) return 'unknown';
    return ((await response.json()) as { accessibility: 'granted' | 'missing' | 'unknown' }).accessibility;
  }

  async guideAccessibility(): Promise<boolean> {
    const response = await wrapperFetch(this.#url('mac/guide'), {
      method: 'POST',
      headers: clientHeaders(this.#connection),
    });
    return response.ok;
  }

  async folders(): Promise<FolderAccess | null> {
    const response = await wrapperFetch(this.#url('mac/folders'), {
      method: 'POST',
      headers: clientHeaders(this.#connection),
    });
    if (!response.ok) return null;
    return ((await response.json()) as { folders: FolderAccess }).folders;
  }

  async plugins(): Promise<PluginsView | null> {
    const response = await wrapperFetch(this.#url('plugins'), { headers: clientHeaders(this.#connection) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`plugins: HTTP ${response.status}`);
    return (await response.json()) as PluginsView;
  }

  setPlugins(change: PluginsChange): Promise<PluginsView | { error: string } | { status: number }> {
    return this.#send<PluginsView>('PUT', 'plugins', change);
  }

  async #send<T>(method: string, path: string, body?: unknown): Promise<T | { error: string } | { status: number }> {
    const response = await wrapperFetch(this.#url(path), {
      method,
      headers: { ...clientHeaders(this.#connection), 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const answer = (await response.json().catch(() => null)) as T | { error: string } | null;
    if (!response.ok)
      return answer && typeof answer === 'object' && 'error' in answer ? answer : { status: response.status };
    return answer ?? { status: response.status };
  }

  #url(path: string): string {
    return `${this.#connection.baseUrl}/setup${path ? `/${path}` : ''}`;
  }
}

export function openWebLink(url: string): Promise<void> {
  return invoke('open_web_link', { url: new URL(url).href });
}
