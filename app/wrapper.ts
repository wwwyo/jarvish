import { invoke } from '@tauri-apps/api/core';

import type { AppAnswer } from '../src/app-settings.ts';
import { type EdgeCard, type Looking, LOOKING_AT_NOTHING, type Pointing } from '../src/edge-card.ts';
import type { Effort } from '../src/effort.ts';
import type { FieldAnswer } from '../src/field.ts';
import type { IdleMinutes } from '../src/idle.ts';
import type { SentImage } from '../src/images.ts';
import type { InboxItem } from '../src/inbox.ts';
import type { PermissionMode } from '../src/permission-mode.ts';
import type { Pointed, PointedPart } from '../src/pointed.ts';
import type { ScheduleView, ScheduleWhen } from '../src/schedule.ts';
import type { Looked, Seen } from '../src/seen.ts';
import type { FrameBox } from '../src/ui/frame.ts';
import type { Mark } from '../src/ui/mark.ts';
import type { AlwaysItem } from '../wrapper/always.ts';
import type { DebugWork } from '../wrapper/debug-works.ts';
import type { CheckAnswer, MarkedTurn } from '../wrapper/dictation-check.ts';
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
import type { FrameFetched, FrameFetchRequest } from '../wrapper/frame-fetch.ts';
import type { ServerInside } from '../wrapper/mcp-inspect.ts';
import type { SettingChanges, SettingKey, SettingValues } from '../wrapper/setting-ledger.ts';
import type { PanelTiming } from '../wrapper/timings.ts';
import type { SetSummary, SetView } from '../wrapper/transcription-eval.ts';
import type { Box } from './edge.ts';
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
  return invoke('space_close', { space });
}

export function spaceOpen(space: string): Promise<boolean> {
  return invoke<boolean>('space_open', { space });
}

export function looking(): Promise<Looking> {
  return invoke<Omit<Looking, 'pointed' | 'seen'>>('looking')
    .then((seen) => ({ ...seen, pointed: null, seen: null }))
    .catch(() => LOOKING_AT_NOTHING);
}

export function pointed(): Promise<Pointed | null> {
  return invoke<Pointed | null>('pointed').catch(() => null);
}

export function seen(): Promise<Seen | null> {
  return invoke<Seen | null>('seen').catch(() => null);
}

export async function pointing(): Promise<Pointing> {
  const [inSpace, elsewhere] = await Promise.all([pointed(), seen()]);
  return { pointed: inSpace, seen: inSpace ? null : elsewhere };
}

export function look(at: Seen, image: boolean): Promise<AppAnswer> {
  return invoke<Looked>('look', { seen: at, image }).then(
    (looked) => ({ look: looked }),
    (error: unknown) => ({ error: String(error) }),
  );
}

export function answerPoint(ask: number, answer: { frame: string; parts: PointedPart[] } | null): Promise<void> {
  return invoke('point_answer', { ask, answer });
}

export function showCard(card: EdgeCard | null): Promise<void> {
  return invoke('show_card', { card });
}

export interface ScreenTop {
  bar: number;
  notch: number;
  glass?: boolean;
  replyGlass?: boolean;
}

export interface GlassPane {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  alpha?: number;
}

export interface GlassPanes {
  notch: GlassPane | null;
  reply: GlassPane | null;
}

export function placePanel(
  placement: 'notch' | 'screen',
  width: number,
  height: number,
  glass: GlassPanes | null = null,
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

export function placeEdge(width: number, height: number, drawn: Box[]): Promise<void> {
  return invoke('place_edge', { width, height, drawn });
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

export type Settings = Partial<SettingValues>;

export async function readSettings(connection: Connection): Promise<Settings | null> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/settings`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as Settings) : null;
  } catch {
    return null;
  }
}

export type SettingSaved<K extends SettingKey> = { value: SettingValues[K] } | { error: string } | null;

export async function saveSetting<K extends SettingKey>(
  connection: Connection,
  key: K,
  value: SettingChanges[K],
): Promise<SettingSaved<K>> {
  try {
    const response = await wrapperFetch(`${connection.baseUrl}/settings/${key}`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify({ value }),
    });
    const body = (await response.json().catch(() => null)) as SettingSaved<K>;
    return body && (response.ok ? 'value' in body : 'error' in body) ? body : null;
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
  return (await readSettings(connection))?.assistant ?? null;
}

export interface VocabularyWord {
  word: string;
  readings: string[];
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

export type MemoryRefused = 'not-absolute' | 'dreaming' | 'unusable';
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
  date: string;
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

function clientHeaders(connection: Connection): Record<string, string> {
  return { authorization: `Bearer ${connection.token}` };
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
  ): Promise<ServerInside | { unreachable: string } | { signIn: 'needed' } | { error: string } | { status: number }> {
    const response = await wrapperFetch(this.#url(`${serversPath(source)}/${encodeURIComponent(name)}/inside`), {
      headers: this.#headers(),
    });
    const answer = (await response.json().catch(() => null)) as
      ServerInside | { unreachable: string } | { signIn: 'needed' } | null;
    return answer ?? { status: response.status };
  }

  async signIn(name: string): Promise<SettingsChange> {
    const answer = (await this.#change('POST', `mcp-servers/${encodeURIComponent(name)}/sign-in`)) as
      SettingsChange | { authorizationHost: string };
    return 'authorizationHost' in answer ? { message: answer.authorizationHost } : answer;
  }

  signOut(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `mcp-servers/${encodeURIComponent(name)}/sign-in`);
  }

  editServer(name: string, server: unknown): Promise<SettingsChange> {
    return this.#change('PUT', `mcp-servers/${encodeURIComponent(name)}`, server);
  }

  removeServer(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `mcp-servers/${encodeURIComponent(name)}`);
  }

  setSecret(name: string, value: string): Promise<SettingsChange> {
    return this.#change('PUT', `secrets/${encodeURIComponent(name)}`, { value });
  }

  removeSecret(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `secrets/${encodeURIComponent(name)}`);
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
const CHECK_TIMEOUT_MS = 10_000;

function framePath(space: string, frameId: string): string {
  return `spaces/${encodeURIComponent(space)}/frames/${encodeURIComponent(frameId)}`;
}

function markPath(space: string, markId: string): string {
  return `spaces/${encodeURIComponent(space)}/marks/${encodeURIComponent(markId)}`;
}

export class WrapperClient {
  readonly #connection: Connection;
  readonly #conversation: string;

  constructor(connection: Connection, conversation: string) {
    this.#connection = connection;
    this.#conversation = conversation;
  }

  send(
    text: string,
    key: string,
    from: { voice?: boolean; looking?: Looking; images?: readonly SentImage[] } = {},
  ): Promise<SendResult> {
    const { voice, looking, images } = from;
    const body = {
      text,
      key,
      voice,
      looking: looking?.space,
      card: looking?.card,
      pointed: looking?.pointed,
      seen: looking?.seen,
      ...(images && images.length > 0
        ? { images: images.map(({ type, data, thumb }) => ({ type, data, thumb })) }
        : {}),
    };
    return this.#post('messages', body).then((response) => response.json() as Promise<SendResult>);
  }

  async checkDictated(app: string, turn: string, before: string): Promise<CheckAnswer> {
    const response = await this.#post('dictation/checks', { app, turn, before }, [], CHECK_TIMEOUT_MS);
    return (await response.json()) as CheckAnswer;
  }

  async runCommand(commandId: string): Promise<boolean> {
    const response = await this.#post(`dictation/commands/${encodeURIComponent(commandId)}/run`, {}, [404, 409, 502]);
    return response.status === 204;
  }

  async sendMarked(marked: MarkedTurn): Promise<SendResult> {
    const response = await this.#post('dictation/marked', marked);
    return (await response.json()) as SendResult;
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

  async answerAppCall(callId: string, answer: AppAnswer): Promise<boolean> {
    const response = await this.#post(`app-calls/${encodeURIComponent(callId)}`, answer, [404]);
    return response.status === 204;
  }

  async answerFieldCall(callId: string, answer: FieldAnswer): Promise<boolean> {
    const response = await this.#post(`field-calls/${encodeURIComponent(callId)}`, answer, [404]);
    return response.status === 204;
  }

  async answerFrameCall(callId: string, answer: { result: unknown } | { error: string }): Promise<boolean> {
    const response = await this.#postAt(this.#root(`frame-calls/${encodeURIComponent(callId)}`), answer, [404]);
    return response.status === 204;
  }

  async frameFetch(space: string, frameId: string, request: FrameFetchRequest): Promise<FrameFetched | null> {
    const at = `${framePath(space, frameId)}/fetch?c=${encodeURIComponent(this.#conversation)}`;
    const response = await this.#postAt(this.#root(at), request, [404]);
    return response.status === 404 ? null : ((await response.json()) as FrameFetched);
  }

  async frameChanges(space: string, frameId: string, changes: unknown[]): Promise<void> {
    await this.#postAt(this.#root(`${framePath(space, frameId)}/changes`), { changes }, [404]);
  }

  async frameErrors(space: string, frameId: string, errors: string[]): Promise<void> {
    await this.#postAt(this.#root(`${framePath(space, frameId)}/errors`), { errors }, [404]);
  }

  async context(): Promise<ContextDetail | null> {
    const response = await wrapperFetch(this.#url('context'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`context: HTTP ${response.status}`);
    return ((await response.json()) as { detail: ContextDetail | null }).detail;
  }

  async spaces(): Promise<unknown> {
    const response = await wrapperFetch(this.#root('spaces'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`spaces: HTTP ${response.status}`);
    return await response.json();
  }

  async space(space: string): Promise<unknown> {
    const response = await wrapperFetch(this.#root(`spaces/${encodeURIComponent(space)}`), {
      headers: this.#headers(),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`space: HTTP ${response.status}`);
    return await response.json();
  }

  async deleteSpace(space: string): Promise<boolean> {
    const response = await wrapperFetch(this.#root(`spaces/${encodeURIComponent(space)}`), {
      method: 'DELETE',
      headers: this.#headers(),
    });
    if (!response.ok && response.status !== 404) throw new Error(`delete space: HTTP ${response.status}`);
    return response.status === 204;
  }

  async placeFrame(space: string, frameId: string, box: FrameBox): Promise<void> {
    const response = await wrapperFetch(this.#root(framePath(space, frameId)), {
      method: 'PATCH',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify(box),
    });
    if (!response.ok && response.status !== 404) throw new Error(`place frame: HTTP ${response.status}`);
  }

  async removeFrame(space: string, frameId: string): Promise<void> {
    const response = await wrapperFetch(this.#root(framePath(space, frameId)), {
      method: 'DELETE',
      headers: this.#headers(),
    });
    if (!response.ok && response.status !== 404) throw new Error(`remove frame: HTTP ${response.status}`);
  }

  async keepMark(space: string, { id, ...body }: Mark): Promise<void> {
    const response = await wrapperFetch(this.#root(markPath(space, id)), {
      method: 'PUT',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status >= 500) throw new Error(`keep mark: HTTP ${response.status}`);
  }

  async removeMark(space: string, markId: string): Promise<void> {
    const response = await wrapperFetch(this.#root(markPath(space, markId)), {
      method: 'DELETE',
      headers: this.#headers(),
    });
    if (response.status >= 500) throw new Error(`remove mark: HTTP ${response.status}`);
  }

  async pastActions(): Promise<PastAction[]> {
    const response = await wrapperFetch(this.#url('past-actions'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`past-actions: HTTP ${response.status}`);
    return ((await response.json()) as { actions: PastAction[] }).actions;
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

  #post(path: string, body: unknown, ok: number[] = [], timeoutMs?: number): Promise<Response> {
    return this.#postAt(this.#url(path), body, ok, timeoutMs);
  }

  async #postAt(url: string, body: unknown, ok: number[] = [], timeoutMs?: number): Promise<Response> {
    const response = await wrapperFetch(url, {
      method: 'POST',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    if (!response.ok && !ok.includes(response.status))
      throw new Error(`${new URL(url).pathname}: HTTP ${response.status}`);
    return response;
  }

  #url(path: string): string {
    return this.#root(`conversations/${encodeURIComponent(this.#conversation)}/${path}`);
  }

  #root(path: string): string {
    return `${this.#connection.baseUrl}/${path}`;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#connection.token}` };
  }
}

export interface OutsideCommand {
  command: string;
  more: boolean;
}

export interface FrameRead {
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
  frameReads: FrameRead[];
  apiKey: { available: boolean; stored: boolean };
}

export type SetupChange = Partial<Pick<SetupView, 'onboarded' | 'auth'>>;

export interface PluginsView {
  harness: string;
  chosen: boolean;
  owned: { id: string; name: string; marketplace: string; version?: string; description?: string; on: boolean }[];
}

export type FolderAccess = Record<'desktop' | 'documents' | 'downloads', 'granted' | 'denied' | 'missing'>;

export interface ChromeView {
  extension: 'connected' | 'outdated' | 'not-connected';
  folder: string;
}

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

  removeFrameRead(read: FrameRead): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('DELETE', 'frame-reads', read);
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

  async chrome(): Promise<ChromeView | null> {
    const response = await wrapperFetch(this.#url('chrome'), { headers: clientHeaders(this.#connection) });
    if (!response.ok) return null;
    return (await response.json()) as ChromeView;
  }

  async revealChrome(): Promise<boolean> {
    const response = await wrapperFetch(this.#url('chrome/folder'), {
      method: 'POST',
      headers: clientHeaders(this.#connection),
    });
    return response.ok;
  }

  async plugins(): Promise<PluginsView | null> {
    const response = await wrapperFetch(this.#url('plugins'), { headers: clientHeaders(this.#connection) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`plugins: HTTP ${response.status}`);
    return (await response.json()) as PluginsView;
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
