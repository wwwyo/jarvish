// The app's line to the wrapper on 127.0.0.1. The address and the client token come from the app's own
// process (it reads the token file only the owner can read); the page never stores them.
import { invoke } from '@tauri-apps/api/core';

import type { IdleMinutes } from '../src/idle.ts';
import { isLanguage, type Language } from '../src/language.ts';
import type { PermissionMode } from '../src/permission-mode.ts';
import type { AlwaysItem } from '../wrapper/always.ts';
import type {
  ContextDetail,
  JarvisEvent,
  LiveEvent,
  ModelChoice,
  SettingsView,
  SignInState,
} from '../wrapper/events.ts';
import type { Skill } from '../wrapper/extensions.ts';
import type { ServerInside } from '../wrapper/mcp-inspect.ts';
import type { PanelTiming } from '../wrapper/timings.ts';
import type { SetSummary, SetView } from '../wrapper/transcription-eval.ts';
import type { VoiceNow } from '../wrapper/voice-calls.ts';

export type { ServerInside, SignInState };

export interface Connection {
  baseUrl: string;
  token: string;
}

/** `at` is when the wrapper stored it (ISO time). */
export type StoredEvent = JarvisEvent & { seq: number; at?: string };

/** The models the owner can pick for the conversation, the one picked (null: the default), and whether the
 * pick has yet to answer (`pending`: the harness still runs on the model from before). */
export interface Models {
  choices: ModelChoice[];
  defaultLabel: string;
  selected: string | null;
  pending: boolean;
}

/** Null while the wrapper is still starting (no token file yet). */
export async function connect(): Promise<Connection | null> {
  try {
    return await invoke<Connection>('connection');
  } catch {
    return null;
  }
}

/** Opens a sign-in or settings link in the owner's browser; the app only allows known hosts. */
export function openLink(url: string): Promise<void> {
  return invoke('open_link', { url });
}

/**
 * Opens the window where the UI pieces and visuals of one subject show (`window`, src/ui/blocks.ts), or brings it
 * to the front when it is open already; each subject has a window of its own, set off from the others
 * (src-tauri/src/main.rs). `title` names it in its title bar.
 */
export function openView(window: string, title: string | null = null, width: number | null = null): Promise<void> {
  return invoke('open_view', { window, title, width });
}

/**
 * Sizes a window beside the panel (a subject's window or the context window) to what its page shows, in points: it
 * keeps its place, takes the height and grows wider when it needs to (src-tauri/src/views.rs).
 */
export function fitView(width: number, height: number): Promise<void> {
  return invoke('fit_view', { width, height });
}

/** Opens the context window (what fills the conversation's context), or brings it to the front. */
export function openContext(title: string): Promise<void> {
  return invoke('open_context', { title });
}

/** Takes a subject's window off the screen, without saying so to the wrapper (it already knows). */
export function closeView(window: string): Promise<void> {
  return invoke('close_view', { window });
}

/** Whether a subject's window is open on the screen now. */
export function viewOpen(window: string): Promise<boolean> {
  return invoke<boolean>('view_open', { window });
}

/**
 * The top of the screen the notch hangs from, in points: the menu bar's height and the camera notch's width (0
 * without one), and whether macOS draws glass under the open card (Liquid Glass, or the blur before macOS 26).
 */
export interface ScreenTop {
  bar: number;
  notch: number;
  glass?: boolean;
}

/** Where the glass goes under the open card, in points from the window's top-left corner (app/notch.ts). */
export interface GlassPane {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

/**
 * Sizes the panel's window to what it shows, in points, and keeps it in place: the notch hanging from the top
 * centre of the screen, over the menu bar, or the whole screen for the first-run steps and the sign-in
 * (src-tauri/src/main.rs), with glass under the open card where `glass` says. Answers the top of the screen the
 * notch hangs from, and whether the glass is drawn.
 */
export function placePanel(
  placement: 'notch' | 'screen',
  width: number,
  height: number,
  glass: GlassPane | null = null,
): Promise<ScreenTop> {
  return invoke<ScreenTop>('place_panel', { placement, width, height, glass });
}

/** Lets other windows, such as System Settings, come over the panel until it is placed again. */
export function lowerPanel(): Promise<void> {
  return invoke<void>('lower_panel');
}

/**
 * Makes the panel the key window as its card opens, so what the owner types or pastes lands in it; the app they
 * were in is noted (src-tauri/src/main.rs).
 */
export function focusPanel(): Promise<void> {
  return invoke<void>('focus_panel');
}

/** The owner closed the card: the app they were in before comes back to the front, if Jarvis still is. */
export function releasePanel(): Promise<void> {
  return invoke<void>('release_panel');
}

/** Whether Jarvis opens when the owner logs in to their Mac (src-tauri/src/login.rs). */
export function startAtLogin(): Promise<boolean> {
  return invoke<boolean>('start_at_login');
}

/** Turns opening at login on or off; answers how it now stands. */
export function setStartAtLogin(on: boolean): Promise<boolean> {
  return invoke<boolean>('set_start_at_login', { on });
}

/**
 * Sizes the window for what Jarvis asks (ask.html) to its page and shows it at the screen's top right, without
 * taking the focus from the owner's app (src-tauri/src/main.rs).
 */
export function placeAsk(width: number, height: number): Promise<void> {
  return invoke('place_ask', { width, height });
}

/**
 * Gives the question's window the keys while the owner fills in its form; the app they were in is noted, to go back
 * to once it is answered (`releaseAsk`).
 */
export function focusAsk(): Promise<void> {
  return invoke('focus_ask');
}

/** The form was answered: the app the owner was in comes back to the front, if Jarvis still is. */
export function releaseAsk(): Promise<void> {
  return invoke('release_ask');
}

/** Hides the window for what Jarvis asks once nothing is asked. */
export function hideAsk(): Promise<void> {
  return invoke('hide_ask');
}

/** Brings the settings window (what the owner added to Jarvis) to the front (src-tauri/src/main.rs). */
export function showSettings(): Promise<void> {
  return invoke('show_settings');
}

/** Opens debug mode's transcription test in its own window, or brings it to the front if it is open. */
export function openEval(title: string): Promise<void> {
  return invoke('open_eval', { title });
}

/**
 * What a change in the settings window came to: the wrapper's words for the owner, or, when it gave none, the
 * HTTP status, which the window puts in the owner's language.
 */
export type SettingsChange = { message: string } | { error: string } | { status: number };

/** The language the owner picked, as the wrapper keeps it (it tells Jarvis and the voice too). */
export async function readLanguage(connection: Connection): Promise<Language | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/language`, { headers: clientHeaders(connection) });
    const body = (await response.json()) as { language?: unknown };
    return response.ok && isLanguage(body.language) ? body.language : null;
  } catch {
    return null;
  }
}

/** Keeps the owner's pick in the wrapper. False when it was not kept. */
export async function saveLanguage(connection: Connection, language: Language): Promise<boolean> {
  try {
    const response = await fetch(`${connection.baseUrl}/language`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify({ language }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Debug mode as the wrapper keeps it (wrapper/debug.ts): whether it is on, the jarvish checkout its tools work in,
 * what is wrong with that folder (none: no folder set yet), and the commit this Jarvis was built from (null when it
 * runs from a checkout; wrapper/build.ts).
 */
export interface DebugView {
  on: boolean;
  repo: string | null;
  repoProblem: 'none' | 'not-absolute' | 'not-jarvish' | null;
  build?: string | null;
}

export async function readDebug(connection: Connection): Promise<DebugView | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/debug`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as DebugView) : null;
  } catch {
    return null;
  }
}

/** Switches debug mode or names the checkout: the view as kept, or why the folder was refused. */
export async function saveDebug(
  connection: Connection,
  change: { on: boolean } | { repo: string },
): Promise<DebugView | { error: string } | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/debug`, {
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

/** How the last restart from the checkout ended (desktop:restart's status) and when, if it has. */
export interface RestartEnd {
  status: string;
  at: string;
}

/** Whether a restart is under way, and how the last one ended; null when it could not be read. */
export async function readRestart(
  connection: Connection,
): Promise<{ running: boolean; last: RestartEnd | null } | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/debug/restart`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as { running: boolean; last: RestartEnd | null }) : null;
  } catch {
    return null;
  }
}

/**
 * Starts pulling main, building and restarting Jarvis (wrapper/debug.ts, POST /debug/restart): when it was asked,
 * or why it did not start (RestartRefusal there; null when the wrapper could not be reached).
 */
export async function startRestart(connection: Connection): Promise<{ at: string } | { error: string } | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/debug/restart`, {
      method: 'POST',
      headers: clientHeaders(connection),
    });
    const body = (await response.json()) as { at: string } | { error: string };
    return response.ok || 'error' in body ? body : null;
  } catch {
    return null;
  }
}

/** The transcription test's sets (wrapper/transcription-eval.ts), newest first; null when they could not be read. */
export async function readEvalSets(connection: Connection): Promise<SetSummary[] | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/debug/eval/sets`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as { sets: SetSummary[] }).sets : null;
  } catch {
    return null;
  }
}

/** A set with its recordings and its scored runs. */
export async function readEvalSet(connection: Connection, id: string): Promise<SetView | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/debug/eval/sets/${encodeURIComponent(id)}`, {
      headers: clientHeaders(connection),
    });
    return response.ok ? ((await response.json()) as SetView) : null;
  } catch {
    return null;
  }
}

/** Collects a new set from what the owner said lately: the set, 'none' when no sentence fit, or null. */
export async function makeEvalSet(
  connection: Connection,
  source: SetSummary['source'],
): Promise<SetView | 'none' | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/debug/eval/sets`, {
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

/** The assistant's name and how the owner calls it (wrapper/assistant.ts). */
export interface AssistantView {
  name: string;
  calling: string;
}

export async function readAssistant(connection: Connection): Promise<AssistantView | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/assistant`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as AssistantView) : null;
  } catch {
    return null;
  }
}

/** Keeps a new name or calling: the view as kept, or null when it was not kept. */
export async function saveAssistant(
  connection: Connection,
  change: Partial<AssistantView>,
): Promise<AssistantView | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/assistant`, {
      method: 'PUT',
      headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
      body: JSON.stringify(change),
    });
    return response.ok ? ((await response.json()) as AssistantView) : null;
  } catch {
    return null;
  }
}

/** A word speech recognition should get right: its spelling, readings and mistakes (wrapper/vocabulary.ts). */
export interface VocabularyWord {
  word: string;
  readings: string[];
  mistakes: string[];
}

/** The speech vocabulary as kept, or null when it could not be read. */
export async function readVocabulary(connection: Connection): Promise<VocabularyWord[] | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/vocabulary`, { headers: clientHeaders(connection) });
    return response.ok ? ((await response.json()) as { words: VocabularyWord[] }).words : null;
  } catch {
    return null;
  }
}

/**
 * Adds or fixes a word (PUT, with its readings) or removes one (DELETE): the vocabulary as kept, or null when the
 * change was not kept.
 */
export async function changeVocabulary(
  connection: Connection,
  change: { put: VocabularyWord; was?: string } | { remove: string },
): Promise<VocabularyWord[] | null> {
  try {
    const response = await fetch(`${connection.baseUrl}/vocabulary`, {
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

/** What Jarvis always loads (wrapper/always.ts): the list, why always.json could not be read, SOUL.md's path,
 * and the names of the MCP servers the owner added, to pick a resource's server from. */
export interface AlwaysView {
  items: AlwaysItem[];
  broken?: string;
  soul: string;
  /** SOUL.md as the owner wrote it; null when it could not be read. */
  soulText: string | null;
  servers: string[];
}

export async function readAlways(connection: Connection): Promise<AlwaysView> {
  const response = await fetch(`${connection.baseUrl}/always`, { headers: clientHeaders(connection) });
  if (!response.ok) throw new Error(`always: HTTP ${response.status}`);
  return (await response.json()) as AlwaysView;
}

/** Keeps the whole list: the list as kept, the wrapper's words on why not, or the HTTP status. */
export async function saveAlways(
  connection: Connection,
  items: AlwaysItem[],
): Promise<{ items: AlwaysItem[] } | { error: string } | { status: number }> {
  const response = await fetch(`${connection.baseUrl}/always`, {
    method: 'PUT',
    headers: { ...clientHeaders(connection), 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  const answer = (await response.json().catch(() => null)) as { items: AlwaysItem[] } | { error: string } | null;
  return answer ?? { status: response.status };
}

/** Keeps SOUL.md as the owner rewrote it: the text as kept, the wrapper's words on why not, or the HTTP status. */
export async function saveSoul(
  connection: Connection,
  text: string,
): Promise<{ soulText: string | null } | { error: string } | { status: number }> {
  const response = await fetch(`${connection.baseUrl}/always/soul`, {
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

/** The settings window's line to the wrapper: what the owner added, read and changed by their own clicks. */
/** Whether the owner added a server, or a plugin brings it (its tools are set alike; only the owner's is removed). */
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
    const response = await fetch(this.#url(''), { headers: this.#headers() });
    if (!response.ok) throw new Error(`extensions: HTTP ${response.status}`);
    return (await response.json()) as SettingsView;
  }

  addServer(server: unknown): Promise<SettingsChange> {
    return this.#change('POST', 'mcp-servers', server);
  }

  /**
   * What the server offers now (its tools and resources), or why it could not be reached. `source` says whether
   * the owner added it or a plugin brings it.
   */
  async inside(
    name: string,
    source: ServerSource = 'added',
  ): Promise<ServerInside | { unreachable: string } | { error: string } | { status: number }> {
    const response = await fetch(this.#url(`${serversPath(source)}/${encodeURIComponent(name)}/inside`), {
      headers: this.#headers(),
    });
    const answer = (await response.json().catch(() => null)) as ServerInside | { unreachable: string } | null;
    return answer ?? { status: response.status };
  }

  /** Changes an added server, its name kept; `keep` names the Keychain headers whose values stay as they are. */
  editServer(name: string, server: unknown): Promise<SettingsChange> {
    return this.#change('PUT', `mcp-servers/${encodeURIComponent(name)}`, server);
  }

  removeServer(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `mcp-servers/${encodeURIComponent(name)}`);
  }

  /** Keeps a variable's value in the Keychain, new or in place of the one kept; it is never read back. */
  setVariable(name: string, value: string): Promise<SettingsChange> {
    return this.#change('PUT', `variables/${encodeURIComponent(name)}`, { value });
  }

  removeVariable(name: string): Promise<SettingsChange> {
    return this.#change('DELETE', `variables/${encodeURIComponent(name)}`);
  }

  /** The tool (`*`: all of them) runs without asking from its next call on. */
  allowTool(server: string, tool: string, source: ServerSource = 'added'): Promise<SettingsChange> {
    return this.#change('POST', `${serversPath(source)}/${encodeURIComponent(server)}/allowed`, { tool });
  }

  /** The tool (`*`: the "all tools" setting) asks again each time. */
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

  /** The plugin added at `from`, moved to `path`. */
  movePlugin(from: string, path: string): Promise<SettingsChange> {
    return this.#change('PUT', 'plugins', { from, path });
  }

  /** A skill whole, its body too; null when it could not be read. */
  async skill(name: string): Promise<Skill | null> {
    const response = await fetch(this.#url(`skills/${encodeURIComponent(name)}`), { headers: this.#headers() });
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
    const response = await fetch(this.#url(path), {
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
  /** With `added`, the words went to the turn in progress (a turn-add event at `seq`) instead of starting one. */
  | { turnId: string; seq: number; added?: true }
  | { answered: string; choice: string }
  | { closed: string }
  | { duplicate: true }
  | { ignored: true };

/** Signing Claude Code in from the app. Only the Claude Code harness has it; null means there is nothing to do. */
export class SignInClient {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  async status(): Promise<SignInState | null> {
    const response = await fetch(this.#url('sign-in'), { headers: this.#headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`sign-in: HTTP ${response.status}`);
    return (await response.json()) as SignInState;
  }

  async start(): Promise<SignInState> {
    const response = await fetch(this.#url('sign-in'), { method: 'POST', headers: this.#headers() });
    if (!response.ok) throw new Error(`sign-in: HTTP ${response.status}`);
    return (await response.json()) as SignInState;
  }

  /** False when no sign-in was waiting for a code, or it was no code. */
  async code(code: string): Promise<boolean> {
    const response = await fetch(this.#url('sign-in/code'), {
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

export class WrapperClient {
  readonly #connection: Connection;
  readonly #conversation: string;

  constructor(connection: Connection, conversation: string) {
    this.#connection = connection;
    this.#conversation = conversation;
  }

  send(text: string, key: string, from: { voice?: boolean } = {}): Promise<SendResult> {
    return this.#post('messages', { text, key, ...from }).then((response) => response.json() as Promise<SendResult>);
  }

  /** False when the question had already closed. */
  /** Answers a question; a form's `values` go only to the wrapper, never into the conversation's events. */
  async answer(askId: string, choice: string, values?: Record<string, string>): Promise<boolean> {
    const body = values ? { choice, values } : { choice };
    const response = await this.#post(`answers/${encodeURIComponent(askId)}`, body, [404]);
    return response.status === 204;
  }

  async models(): Promise<Models> {
    const response = await fetch(this.#url('models'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`models: HTTP ${response.status}`);
    return (await response.json()) as Models;
  }

  /** Thinks with this model from the next message on (null: the default). False when it is not offered. */
  async setModel(model: string | null): Promise<boolean> {
    const response = await this.#post('model', { model }, [404]);
    return response.status === 204;
  }

  async abort(): Promise<void> {
    await this.#post('abort', {});
  }

  /** Gets Jarvis ready for words on their way (the owner started talking), so its start does not hold them up. */
  async warm(): Promise<void> {
    await this.#post('warm', {});
  }

  /** What the panel measured for a turn started by voice, for the turn's trace. */
  async timing(timing: PanelTiming): Promise<void> {
    await this.#post('timings', timing);
  }

  /** The frame's answer to a call from Jarvis (visual_read, visual_act). False when the call stopped waiting. */
  async answerVisualCall(callId: string, answer: { result: unknown } | { error: string }): Promise<boolean> {
    const response = await this.#post(`visual-calls/${encodeURIComponent(callId)}`, answer, [404]);
    return response.status === 204;
  }

  async answerVoiceCall(callId: string, answer: { result: VoiceNow } | { error: string }): Promise<boolean> {
    const response = await this.#post(`voice-calls/${encodeURIComponent(callId)}`, answer, [404]);
    return response.status === 204;
  }

  /** What the owner changed in a visual, for Jarvis's next read. */
  async visualChanges(visualId: string, changes: unknown[]): Promise<void> {
    await this.#post(`visuals/${encodeURIComponent(visualId)}/changes`, { changes }, [404]);
  }

  /** The windows something shows in, as the wrapper reads them from the record (app/views.ts, toReopen). */
  /** What fills the conversation's context now, row by row; null before Jarvis has started or when it cannot say. */
  async context(): Promise<ContextDetail | null> {
    const response = await fetch(this.#url('context'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`context: HTTP ${response.status}`);
    return ((await response.json()) as { detail: ContextDetail | null }).detail;
  }

  async windows(): Promise<unknown> {
    const response = await fetch(this.#url('windows'), { headers: this.#headers() });
    if (!response.ok) throw new Error(`windows: HTTP ${response.status}`);
    return await response.json();
  }

  /** The owner closed a subject's window: what showed in it is gone, and its visuals are closed for Jarvis too. */
  async closeWindow(window: string): Promise<void> {
    await this.#post(`windows/${encodeURIComponent(window)}/close`, {}, [404]);
  }

  /**
   * Follows the conversation's events after `after`, calling `onEvent` for each (and `onLive` for the live
   * ones, which are not stored), and reconnects from the last one seen until `signal` aborts. Server-sent events are read with fetch, since EventSource cannot
   * send the token.
   */
  async follow(
    after: number,
    onEvent: (event: StoredEvent) => void,
    signal: AbortSignal,
    onLive: (event: LiveEvent) => void = () => {},
  ): Promise<void> {
    let last = after;
    while (!signal.aborted) {
      try {
        const response = await fetch(this.#url(`events?after=${last}`), { headers: this.#headers(), signal });
        if (!response.ok || !response.body) throw new Error(`events: HTTP ${response.status}`);
        for await (const event of readSse(response.body)) {
          if (!event.data) continue;
          // A live event (a call to a visual) has no id: it is never replayed.
          if (event.id === undefined) {
            onLive(JSON.parse(event.data) as LiveEvent);
            continue;
          }
          const seq = Number(event.id);
          if (!Number.isSafeInteger(seq)) continue;
          last = seq;
          onEvent({ ...(JSON.parse(event.data) as JarvisEvent), seq });
        }
      } catch (error) {
        if (signal.aborted) return;
        console.warn('[jarvis] events stream ended:', error);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  async #post(path: string, body: unknown, ok: number[] = []): Promise<Response> {
    const response = await fetch(this.#url(path), {
      method: 'POST',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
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

async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ id?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let id: string | undefined;
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('id:')) id = line.slice(3).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      yield { id, data: data.join('\n') };
      end = buffer.indexOf('\n\n');
    }
  }
}

/** The owner's setup, as the wrapper keeps it (wrapper/setup.ts). The API key itself is never read back. */
export interface SetupView {
  onboarded: boolean;
  harness: string;
  auth: 'subscription' | 'api-key';
  /** How Claude Code asks before a step: `auto` (the default), `default` or `acceptEdits`. */
  permissionMode: PermissionMode;
  idleMinutes: IdleMinutes;
  apiKey: { available: boolean; stored: boolean };
}

export type SetupChange = Partial<Pick<SetupView, 'onboarded' | 'auth' | 'permissionMode' | 'idleMinutes'>>;

/** The plugins Jarvis's Claude Code starts with, as wrapper/plugins.ts answers them. */
export interface PluginsView {
  harness: string;
  /** False until the owner has chosen: `on` then says what is checked by default. */
  chosen: boolean;
  offered: {
    key: string;
    plugin: string;
    marketplace: string;
    version?: string;
    /** Its tools run without asking until the owner sets them otherwise. */
    withoutAsking: boolean;
    on: boolean;
    byDefault: boolean;
    installed: boolean;
  }[];
  owned: { id: string; name: string; marketplace: string; version?: string; description?: string; on: boolean }[];
}

export interface PluginsChange {
  offered: string[];
  carried: string[];
}

/** Per folder macOS guards: it could be read, it was refused, or there is no such folder (wrapper/setup.ts). */
export type FolderAccess = Record<'desktop' | 'documents' | 'downloads', 'granted' | 'denied' | 'missing'>;

/** The first-run steps' and the settings window's line to the wrapper's setup. Each change is the owner's click. */
export class SetupClient {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  /** Null when this wrapper has no setup (an older one): the app then skips the first-run steps. */
  async read(): Promise<SetupView | null> {
    const response = await fetch(this.#url(''), { headers: clientHeaders(this.#connection) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`setup: HTTP ${response.status}`);
    return (await response.json()) as SetupView;
  }

  /** The setup as kept, or the wrapper's reason (`no-api-key`) or the HTTP status when it was not. */
  change(change: SetupChange): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('PUT', '', change);
  }

  /** Hands the key to the wrapper, which keeps it in the macOS Keychain; the answer never holds it. */
  saveKey(key: string): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('PUT', 'api-key', { key });
  }

  removeKey(): Promise<SetupView | { error: string } | { status: number }> {
    return this.#send<SetupView>('DELETE', 'api-key');
  }

  async accessibility(): Promise<'granted' | 'missing' | 'unknown'> {
    const response = await fetch(this.#url('mac'), { headers: clientHeaders(this.#connection) });
    if (!response.ok) return 'unknown';
    return ((await response.json()) as { accessibility: 'granted' | 'missing' | 'unknown' }).accessibility;
  }

  /** Opens System Settings where the owner switches Jarvis on; Jarvis never grants it itself. False when it did
   * not open. */
  async guideAccessibility(): Promise<boolean> {
    const response = await fetch(this.#url('mac/guide'), { method: 'POST', headers: clientHeaders(this.#connection) });
    return response.ok;
  }

  /** Has the wrapper read the folders macOS guards, so macOS asks about each now. Null off a Mac. */
  async folders(): Promise<FolderAccess | null> {
    const response = await fetch(this.#url('mac/folders'), {
      method: 'POST',
      headers: clientHeaders(this.#connection),
    });
    if (!response.ok) return null;
    return ((await response.json()) as { folders: FolderAccess }).folders;
  }

  /** The Claude Code plugins Jarvis starts with (wrapper/plugins.ts); null when this wrapper has none. */
  async plugins(): Promise<PluginsView | null> {
    const response = await fetch(this.#url('plugins'), { headers: clientHeaders(this.#connection) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`plugins: HTTP ${response.status}`);
    return (await response.json()) as PluginsView;
  }

  /** Keeps the picks; the wrapper fetches the offered plugins turned on, and answers which it could not. */
  setPlugins(
    change: PluginsChange,
  ): Promise<(PluginsView & { failed: string[] }) | { error: string } | { status: number }> {
    return this.#send<PluginsView & { failed: string[] }>('PUT', 'plugins', change);
  }

  async #send<T>(method: string, path: string, body?: unknown): Promise<T | { error: string } | { status: number }> {
    const response = await fetch(this.#url(path), {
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

/** Opens a web address from Jarvis's answer (a link it gave) in the owner's browser: http and https only. */
export function openWebLink(url: string): Promise<void> {
  // Sent as the browser writes it (non-ASCII percent-encoded, the host in ASCII), the only form the app opens.
  return invoke('open_web_link', { url: new URL(url).href });
}
