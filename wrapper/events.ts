// What a client (the web UI, the voice) hears from a conversation. Every harness speaks through these,
// so a client never knows which one answered.
import type { Language } from '../src/language.ts';
import type { UiBlock } from '../src/ui/blocks.ts';
import type { VoiceCall } from './voice-calls.ts';

export type TurnEndReason = 'completed' | 'failed' | 'aborted';

/** Why the wrapper needs the person. Each kind comes with one plain sentence and, where there is one, a next step. */
export type NoticeKind =
  | 'sign-in'
  | 'signed-in'
  | 'limit'
  | 'not-installed'
  | 'stopped'
  | 'failed'
  | 'blocked'
  /** A macOS permission Jarvis needs and only the owner can give (Accessibility). */
  | 'permission'
  /** Something went wrong, but the talk goes on (an entry of what Jarvis always loads could not be read). */
  | 'warning'
  /** Jarvis was rebuilt and restarted from debug mode (debug.ts), and the new one is running. */
  | 'restarted';

/** Whether Claude Code is signed in, as the app's first-start screen sees it (GET /claude/sign-in). */
export type SignInState =
  | { state: 'signed-in' }
  | { state: 'signed-out' }
  /** `claude auth login` is running; the link appears once it has printed it. */
  | { state: 'waiting'; url: string | null }
  | { state: 'not-installed' }
  | { state: 'failed'; message: string };

/** One answer the person can pick, by click or by voice. */
export interface AskOption {
  id: string;
  label: string;
}

/** permission: may Jarvis take a step (allow / deny). question: Jarvis asks the person to pick one of its options. */
export type AskKind = 'permission' | 'question';

/**
 * A field the person fills in on the card (a form card). What they type goes only to whoever asked, with the option
 * they clicked; it is never in an event, a log or anything the model reads unless the asker hands it on. A secret is
 * typed hidden. A choice is one of `choices`, by id.
 */
export interface AskField {
  id: string;
  label: string;
  type: 'text' | 'secret' | 'number' | 'choice';
  required?: boolean;
  choices?: AskOption[];
  /** One short line under the label. */
  hint?: string;
}

/** What a harness asks the person. */
export interface AskRequest {
  kind: AskKind;
  question: string;
  options: AskOption[];
  /**
   * A form card: fields to fill in. Every option but `deny` sends what was filled in, so it waits until the required
   * fields are; words never pick it (a value is typed, never said).
   */
  fields?: AskField[];
  /** What will really run (a command, a page tool's input), shown on the card and never spoken. */
  detail?: string;
  /** What the voice says in place of `question`, when the card's sentence is too long to hear. */
  say?: string;
}

/** The model a conversation thinks with, as the harness names it. */
export interface ModelInfo {
  id: string;
  /** A short name for the panel (Opus 5.5). */
  name: string;
}

/** A model the owner can switch a conversation to (GET /conversations/:id/models). */
export interface ModelChoice {
  id: string;
  /** A short name for the panel. */
  label: string;
}

/** How full the model's context window is, as of the model's last answer. */
/** What fills the context, for the window that shows it: the rows that take room, and the largest things in them. */
export interface ContextDetail extends ContextUse {
  /** Claude Code's id for the model, when it says. */
  model: string | null;
  /** The rows of the window, largest first: what is used, the reserve kept for compacting, and what is free. */
  parts: { id: string; name: string; tokens: number; kind: 'used' | 'buffer' | 'free' }[];
  /** The largest single things in the used rows: MCP servers, memory files, skills and agents. */
  items: { group: 'mcp' | 'memory' | 'skill' | 'agent'; name: string; tokens: number }[];
}

export interface ContextUse {
  /** Tokens the conversation takes up now. */
  used: number;
  /** The model's context window, in tokens. */
  size: number;
  /** used / size, 0 to 100. */
  percent: number;
}

/**
 * How a question was closed: the person picked (by click or by words), it waited too long, or the turn stopped.
 * `words` is kept for conversations stored before: words that picked no option used to close the question
 * (`heard` holds them). Now they leave it open and go to the turn at work (turn-add).
 */
export type AskClosedBy = 'person' | 'words' | 'timeout' | 'abort';

export type JarvisEvent =
  | { type: 'turn-start'; turnId: string; text: string }
  /**
   * Words the person said while the turn was working, given to it instead of stopping it: Jarvis takes them in at
   * its next pause between steps and answers them in the same turn.
   */
  | { type: 'turn-add'; turnId: string; text: string }
  /** Part of the answer. A harness that only knows the whole answer at the end sends it as one delta. */
  | { type: 'text-delta'; turnId: string; text: string }
  /**
   * The answer's text stops here for now: a step, a drawing or the end comes next. The voice reads what it holds
   * at once instead of waiting for a full stop that may only come after the step.
   */
  | { type: 'text-end'; turnId: string }
  /**
   * UI pieces, shown in the window named `window` (one window per subject, src/ui/blocks.ts). Events stored before
   * windows had names have none, and each shows in a window of its own.
   */
  | { type: 'ui'; turnId: string | null; blocks: UiBlock[]; window?: string }
  /**
   * A free-form visual (HTML) the app draws in a sandboxed frame, in the window named `window`. A later one with the
   * same `visualId` replaces it where it stands (update_visual), in the same window.
   */
  | { type: 'visual'; turnId: string | null; visualId: string; title: string; html: string; window?: string }
  /** The visual is taken off its window (close_visual). */
  | { type: 'visual-closed'; visualId: string }
  /** The window is closed (the owner closed it, or close_window): what showed in it is gone, its visuals closed. */
  | { type: 'window-closed'; window: string }
  /**
   * Pieces move from one window to another (move_to_window): the one at `piece` (its place among the pieces of
   * `from`, in the order shown, counted from 0), or all of them, which puts the two windows together. Each keeps
   * its place in the order things were shown; a window left with nothing in it is gone.
   */
  | { type: 'moved'; from: string; to: string; piece?: number }
  /** A step of the turn. `label` says in a few words what it is doing (「「東京 天気」を検索」), for the panel. */
  | { type: 'tool'; turnId: string; phase: 'start' | 'end'; name: string; label?: string }
  /**
   * Jarvis answered the turn's words with a reaction instead of words (conversation_react): one emoji, shown on the
   * owner's words with a short tone, and nothing read aloud.
   */
  | { type: 'reaction'; turnId: string; emoji: string }
  /**
   * Which model the conversation thinks with and how full its context is, when either changes. Null when the
   * harness cannot tell yet.
   */
  | { type: 'status'; model: ModelInfo | null; context: ContextUse | null }
  /**
   * A question the turn waits on. Answered by POST /conversations/:id/answers/:askId with an option id (a click),
   * or by the person's words sent as a message while it is open (typed or spoken).
   */
  /** `spoken` is the question as the voice reads it, with how to answer. */
  | ({ type: 'ask'; turnId: string | null; askId: string; spoken: string } & AskRequest)
  /** Kept for conversations stored before: the question was asked again when words picked no option. */
  | { type: 'ask-retry'; askId: string; heard: string; message: string }
  /** `choice` is the picked option id, or null when nobody picked. `heard` is the words that picked it. */
  | { type: 'ask-closed'; askId: string; choice: string | null; by: AskClosedBy; heard?: string }
  | { type: 'notice'; kind: NoticeKind; message: string; url?: string }
  /**
   * The conversation was started over (the owner asked Jarvis to, which clears it once its reply ends): the talk
   * before it is let go and the next message starts a fresh session. The windows open stay as they are.
   */
  | { type: 'cleared' }
  | { type: 'turn-end'; turnId: string; reason: TurnEndReason };

export type StoredEvent = JarvisEvent & { seq: number; at: string };

/** What a visual's agent bridge answers to (UI SDK's createAgent inside the frame). */
export type VisualMethod = 'snapshot' | 'query' | 'act';

/**
 * Events sent to the clients listening now and never stored or replayed: a call only means something while
 * the tool that made it waits, and a window opened once must not open again when the talk is read back.
 */
export type LiveEvent =
  | {
      type: 'visual-call';
      callId: string;
      visualId: string;
      method: VisualMethod;
      input: unknown;
    }
  /** Bring the settings window (what the owner added to Jarvis) to the front. */
  | { type: 'open-settings' }
  /** Take the window off the screen (close_window); the stored window-closed event says it is gone. */
  | { type: 'close-window'; window: string }
  /**
   * Mute the microphone once the turn `turnId` has ended and its reply has been read aloud (microphone_mute: the
   * owner asked Jarvis to). Null when no turn runs: mute now. Only the owner unmutes, with the microphone button.
   */
  | { type: 'mute'; turnId: string | null }
  | ({ type: 'voice-call'; callId: string } & VoiceCall)
  | { type: 'language'; language: Language };

/** An MCP server the owner added, as the settings window shows it (extensions.ts keeps it). */
export interface AddedServer {
  name: string;
  type: 'http' | 'sse' | 'stdio';
  url?: string;
  /** Header names and values; a key is only ever written as ${NAME}. */
  headers?: Record<string, string>;
  /** The headers whose values the owner typed in the settings window, by name; the values are only in the Keychain. */
  secretHeaders?: string[];
  /** When those values were last typed. */
  secretsAt?: number;
  command?: string;
  args?: string[];
  /** The environment variables handed to the server, by name. */
  env?: string[];
  /** The tools that run without asking; `*` is every tool. */
  allowed?: string[];
}

/** An MCP server a plugin brings (a picked one, the memory, or one the owner added), as the settings window shows it. */
export interface PluginServerView {
  /** Its name in Claude Code: `plugin_<plugin>_<server>`. */
  name: string;
  /** The plugin it comes with. */
  plugin: string;
  /** The tools that run without asking; `*` is every tool. */
  allowed: string[];
}

/** What the settings window shows (GET /extensions): what the owner added. A skill's body stays out. */
export interface SettingsView {
  mcpServers: AddedServer[];
  /** The servers the plugins bring, whose tools the owner sets like an added server's. */
  pluginServers: PluginServerView[];
  plugins: string[];
  skills: { name: string; description: string }[];
  /** The variables kept for the servers, by name and when each was set; their values are never answered. */
  variables: { name: string; setAt: number }[];
}
