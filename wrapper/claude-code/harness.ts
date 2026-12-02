// Claude Code as a harness: the ordinary interactive `claude`, run on the owner's own subscription in a
// terminal nobody sees. The person's words are pasted in; what happens comes back through Claude Code's hooks
// (hook.mjs posts each one to the wrapper), not by reading the screen.
//
// Jarvis's Claude Code signs in as the owner's own Claude Code does (the same login, by default the same
// CLAUDE_CONFIG_DIR), but takes nothing else of the owner's setup: only the settings of Jarvis's work folder
// (--setting-sources project) and the wrapper's, no CLAUDE.md, only the wrapper's MCP servers, only the plugins
// named here, and skills from the work folder.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AlwaysContext, type AlwaysLoaded, alwaysWarning } from '../always.ts';
import { ALLOW, permissionOptions } from '../answers.ts';
import type { ContextUse, ModelInfo, NoticeKind } from '../events.ts';
import {
  ALL_TOOLS,
  type Extensions,
  fingerprint,
  type McpServerEntry,
  passesToServer,
  syncSkills,
  variablesOf,
} from '../extensions.ts';
import type { HarnessContext, HarnessEvent, HarnessSession, ModelChoice } from '../harness.ts';
import { languageInstruction } from '../instructions.ts';
import { API_KEY_HELPER } from '../keychain.ts';
import { drawsOnPanel, JARVIS_MCP, toolLabel } from '../tool-labels.ts';
import { type Words, wordsFor } from '../words/index.ts';
import { type Pty, type SpawnPty, spawnPty } from './pty.ts';
import { blockedMessage, codeModeQuestion, permissionQuestion, toolQuestions, trustQuestion } from './questions.ts';
import { Screen, type TrustPrompt } from './screen.ts';

export const HOOK_SCRIPT = fileURLToPath(new URL('./hook.mjs', import.meta.url));

/** Where the skills the owner adds through Jarvis are written: the work folder's own, which only Jarvis reads. */
export function skillsFolder(workDir: string): string {
  return join(workDir, '.claude', 'skills');
}

// The same events Orca listens to for "working / waiting / done", less the ones a hidden, single-session
// Claude Code never needs (see README: what each hook is for).
const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
  'Notification',
  'Stop',
  'StopFailure',
] as const;

/** AskUserQuestion holds one to four questions. */
const MAX_QUESTIONS = 4;
/** Hooks that take a tool matcher. */
const TOOL_HOOKS = new Set<string>([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
]);

/** Claude Code's own multiple-choice question; its terminal dialog is answered here instead. */
const ASK_USER_QUESTION = 'AskUserQuestion';

export interface ClaudeCodeOptions {
  /** The `claude` command. */
  claudeBin: string;
  /** Where the per-conversation settings and MCP files are written. */
  dataDir: string;
  /** The folder Claude Code works in. */
  workDir: string;
  /** Where hook.mjs posts, for example http://127.0.0.1:8790/hooks. */
  hookUrl: string;
  instructions: string;
  /**
   * SOUL.md and what the owner always loads (always.ts). SOUL.md joins the system prompt; the list is read at
   * each SessionStart (start, resume, compaction) and given to Claude as that hook's context.
   */
  always?: AlwaysContext;
  /** The model when the owner picked none (JARVIS_CLAUDE_MODEL); unset leaves it to Claude Code. */
  model?: string;
  /** The models the owner can switch a conversation to on the panel (full names, so Code Mode stays on). */
  models?: readonly ModelChoice[];
  pluginDirs?: readonly string[];
  /**
   * The MCP servers, plugins and skills the owner added (extensions.ts), read at each start. When they change,
   * the next message restarts Claude Code and resumes the session.
   */
  extensions?: { extensions(): Extensions };
  /** How long a permission question waits; must match the wrapper's own limit. */
  askTimeoutMs: number;
  /** Claude Code's permission mode: `default` asks before risky steps, `auto` lets its classifier decide. */
  permissionMode?: 'default' | 'auto' | 'acceptEdits';
  /**
   * Claude Code's Code Mode (experimental): Claude writes JavaScript that calls its tools, run in the session's
   * REPL tool, instead of calling them one at a time. Each tool call inside still passes the same hooks and
   * permission questions. Its first session asks once whether to turn it on; that question goes to the owner.
   */
  codeMode?: boolean;
  /**
   * What the owner set up (setup.ts), read at each start: the way Claude Code signs in, Code Mode, and whether the
   * owner already let Claude Code use the work folder. A change restarts Claude Code at the next message.
   */
  setup?: ClaudeSetup;
  spawn?: SpawnPty;
  /** The Node that runs hook.mjs. */
  nodeBin?: string;
  readyTimeoutMs?: number;
  acceptTimeoutMs?: number;
}

/** The owner's setup choices the harness reads (setup.ts keeps them). */
export interface ClaudeSetup {
  /**
   * `subscription`: the owner's own Claude Code login. `api-key`: the Anthropic API key kept in the macOS
   * Keychain, which Claude Code reads itself through its `apiKeyHelper`; never put in its environment or files.
   */
  auth(): ClaudeAuth;
  /** `on`: Code Mode, and its first-run question answered yes; `off`; `ask`: on, its question asked on the card. */
  codeMode(): CodeModeChoice;
  /** The owner already let Claude Code use the work folder, so its trust question is answered yes. */
  folderTrusted(): boolean;
  /** Called before each message: lets the setup notice what changed outside it (a key removed from the Keychain). */
  check?(): Promise<void>;
}

export type ClaudeAuth = 'subscription' | 'api-key';
export type CodeModeChoice = 'on' | 'off' | 'ask';

export class ClaudeCodeHarness {
  readonly name = 'claude-code';
  readonly models: readonly ModelChoice[];
  readonly #model: string | undefined;
  readonly #options: ClaudeCodeOptions;
  readonly #byHookToken = new Map<string, ClaudeCodeSession>();

  constructor(options: ClaudeCodeOptions) {
    this.#options = options;
    this.models = options.models ?? [];
    this.#model = options.model;
  }

  defaultModelLabel(w: Words): string {
    return this.#model ? w.model.defaultOf(this.#model) : w.model.claudeCodeDefault;
  }

  async start(context: HarnessContext): Promise<HarnessSession> {
    const session = new ClaudeCodeSession(this.#options, context, {
      register: (token, it) => this.#byHookToken.set(token, it),
      unregister: (token) => this.#byHookToken.delete(token),
    });
    session.spawn();
    return session;
  }

  /** Answers a hook posted by hook.mjs. Null for a token no running session owns. */
  handleHook = async (token: string, payload: unknown): Promise<{ output: unknown } | null> => {
    const session = this.#byHookToken.get(token);
    if (!session) return null;
    return { output: await session.onHook(payload) };
  };
}

interface Registry {
  register(token: string, session: ClaudeCodeSession): void;
  unregister(token: string): void;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class ClaudeCodeSession implements HarnessSession {
  readonly #options: ClaudeCodeOptions;
  readonly #context: HarnessContext;
  readonly #registry: Registry;
  readonly #dir: string;
  #sessionId: string;
  #resuming: boolean;
  #pty: Pty | null = null;
  #hookToken = '';
  #screen = new Screen();
  #ready = deferred();
  #started = false;
  #accepted: Deferred | null = null;
  #turnId: string | null = null;
  #signInShown: string | null = null;
  /** Code Mode's one-time question while the owner is being asked; words wait until it is answered. */
  #codeModeAsk: Promise<void> | null = null;
  /** Code Mode's question is asked at most once for each start of Claude Code. */
  #codeModeAsked = false;
  /**
   * Code Mode was turned down on a question whose "no" could not be read, so it is left off while the owner's
   * setup stays the choice it was then (this holds the choice); a new choice in the setup wins.
   */
  #codeModeOffFor: CodeModeChoice | null = null;
  /** The folder-trust question while the owner is being asked; words wait until it is answered. */
  #trustAsk: Promise<void> | null = null;
  /** The folder-trust question is asked at most once for each start of Claude Code. */
  #trustAsked = false;
  /** The owner did not let Claude Code use the work folder, so this start cannot go on. */
  #trustRefused = false;
  /** Settled when the owner refuses the work folder, so the start stops waiting at once. */
  #refused = deferred();
  /** What the owner had added when Claude Code last started. */
  #extensionsSeen = '';
  /** The model the owner picked (null: the default), and the one Claude Code last started with. */
  #model: string | null;
  #modelStarted: string | null = null;
  /** The setup Claude Code last started with (setup.ts), so a change restarts it. */
  #setupStarted = '';
  #codeModeChoice: CodeModeChoice = 'off';
  #closed = false;

  constructor(options: ClaudeCodeOptions, context: HarnessContext, registry: Registry) {
    this.#options = options;
    this.#context = context;
    this.#registry = registry;
    this.#dir = join(options.dataDir, 'claude-code', context.conversationId);
    this.#sessionId = context.resumeId ?? randomUUID();
    this.#resuming = context.resumeId !== null;
    this.#model = context.model;
  }

  get resumeId(): string {
    return this.#sessionId;
  }

  spawn(): void {
    const options = this.#options;
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    mkdirSync(options.workDir, { recursive: true });

    const extensions = options.extensions?.extensions() ?? NO_EXTENSIONS;
    this.#extensionsSeen = this.#fingerprint(extensions);
    // Skills live in the work folder's .claude/skills, which only this Claude Code reads (project settings).
    syncSkills(skillsFolder(options.workDir), extensions.skills);

    this.#hookToken = randomBytes(32).toString('base64url');
    this.#registry.register(this.#hookToken, this);
    const auth = options.setup?.auth() ?? 'subscription';
    this.#codeModeChoice = this.#codeModeNow();
    this.#setupStarted = this.#setupNow();
    const settingsPath = join(this.#dir, 'settings.json');
    const mcpPath = join(this.#dir, 'mcp.json');
    writeFileSync(settingsPath, JSON.stringify(claudeSettings(options, extensions.mcpServers, auth), null, 2), {
      mode: 0o600,
    });
    writeFileSync(mcpPath, JSON.stringify(mcpConfig(this.#context.mcp, extensions.mcpServers), null, 2), {
      mode: 0o600,
    });
    const pluginDirs = [...new Set([...(options.pluginDirs ?? []), ...extensions.plugins])];
    const variables = new Set(extensions.mcpServers.flatMap(variablesOf));
    this.#modelStarted = this.#model;
    const model = this.#model ?? options.model;

    const args = [
      // The work folder's settings and skills only: never the owner's own (user) settings, skills, agents,
      // commands, hooks or plugins.
      '--setting-sources',
      'project',
      '--settings',
      settingsPath,
      '--strict-mcp-config',
      '--mcp-config',
      mcpPath,
      '--permission-mode',
      options.permissionMode ?? 'default',
      '--append-system-prompt',
      [options.instructions, options.always?.soul() ?? ''].filter(Boolean).join('\n\n'),
      ...(this.#resuming ? ['--resume', this.#sessionId] : ['--session-id', this.#sessionId]),
      ...(model ? ['--model', model] : []),
      ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    ];

    this.#screen = new Screen();
    this.#codeModeAsked = false;
    this.#trustAsked = false;
    this.#trustRefused = false;
    this.#refused = deferred();
    // A message may already be waiting for the start (a resume that failed and is tried again fresh);
    // keep its promise and only make a new one once the last start has happened.
    if (this.#started) this.#ready = deferred();
    this.#started = false;
    const pty = (options.spawn ?? spawnPty)(options.claudeBin, args, {
      cwd: options.workDir,
      env: claudeEnv(options, this.#hookToken, variables, this.#codeModeChoice !== 'off'),
      // Wide, so a sign-in link is printed on one line.
      cols: 400,
      rows: 50,
    });
    this.#pty = pty;
    pty.onData((data) => this.#onScreen(data));
    pty.onExit(({ exitCode }) => this.#onExit(pty, exitCode));
  }

  async send(turnId: string, text: string): Promise<void> {
    await this.#options.setup?.check?.();
    if (
      this.#pty &&
      this.#started &&
      (this.#extensionsChanged() || this.#model !== this.#modelStarted || this.#setupNow() !== this.#setupStarted)
    ) {
      this.#restart();
    }
    if (!this.#pty) this.spawn();
    await this.#waitReady();
    if (this.#trustAsk) await this.#trustAsk;
    if (this.#codeModeAsk) await this.#codeModeAsk;
    // The owner changed how Claude Code starts while it was still starting: this message goes to the new choice.
    if (this.#setupNow() !== this.#setupStarted) {
      this.#restart();
      await this.#waitReady();
      if (this.#trustAsk) await this.#trustAsk;
      if (this.#codeModeAsk) await this.#codeModeAsk;
    }
    this.#turnId = turnId;
    const accepted = deferred();
    this.#accepted = accepted;
    // Bracketed paste, so line breaks in the words do not send early; escapes are removed so the words
    // cannot drive the terminal. Enter goes separately, after the paste has landed.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters on purpose
    const words = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    this.#pty?.write(`\u001b[200~${words}\u001b[201~`);
    await sleep(50);
    this.#pty?.write('\r');
    const took = await within(accepted.promise, this.#options.acceptTimeoutMs ?? 20_000);
    this.#accepted = null;
    if (!took) {
      this.#notice('failed', this.#words().notice.notReceived);
      throw new Error('Claude Code did not take the message (no UserPromptSubmit)');
    }
  }

  setModel(model: string | null): void {
    this.#model = model;
  }

  /** True until the next message starts Claude Code with the model picked since it was last started. */
  get modelPending(): boolean {
    return this.#model !== this.#modelStarted;
  }

  /** Code Mode for this start: the owner's setup, else on with its question asked when the wrapper turns it on. */
  #codeModeNow(): CodeModeChoice {
    const chosen = this.#options.setup?.codeMode() ?? (this.#options.codeMode ? 'ask' : 'off');
    if (this.#codeModeOffFor === null) return chosen;
    if (this.#codeModeOffFor === chosen) return 'off';
    this.#codeModeOffFor = null;
    return chosen;
  }

  /** The setup that changes how Claude Code starts, as one string to compare. */
  #setupNow(): string {
    return `${this.#options.setup?.auth() ?? 'subscription'} ${this.#codeModeNow()}`;
  }

  /** What the owner added, and what Jarvis always loads, changed since Claude Code last started. */
  #extensionsChanged(): boolean {
    const extensions = this.#options.extensions?.extensions() ?? NO_EXTENSIONS;
    return this.#fingerprint(extensions) !== this.#extensionsSeen;
  }

  /**
   * Taken before SOUL.md and the list are read for the start, so a change made in between costs one more
   * restart at the next message, never a SOUL.md or a list left stale.
   */
  #fingerprint(extensions: Extensions): string {
    return fingerprint(extensions) + (this.#options.always?.fingerprint() ?? '');
  }

  /** The entries last warned about, so the same warning is not shown again. */
  #unread = '';

  /** What the owner always loads, as SessionStart's context; a warning names whatever could not be read. */
  async #sessionStart(): Promise<unknown> {
    const always = this.#options.always;
    if (!always) return {};
    const loaded = await always
      .load()
      .catch(
        (error: unknown): AlwaysLoaded => ({ text: '', failed: [{ why: { kind: 'error', message: String(error) } }] }),
      );
    // Once per change: a resume or a compaction that finds the same entries unreadable says nothing new.
    const unread = loaded.failed.length > 0 ? JSON.stringify(loaded.failed) : '';
    if (unread && unread !== this.#unread) this.#notice('warning', alwaysWarning(loaded.failed, this.#words()));
    this.#unread = unread;
    if (!loaded.text) return {};
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: loaded.text } };
  }

  /** Starts Claude Code again on the same session, so what the owner added is picked up and the talk goes on. */
  #restart(): void {
    this.#resuming = true;
    this.#respawn();
  }

  #respawn(): void {
    const pty = this.#pty;
    this.#pty = null;
    this.#registry.unregister(this.#hookToken);
    pty?.kill();
    this.spawn();
  }

  async abort(): Promise<void> {
    const turnId = this.#turnId;
    if (!turnId) return;
    this.#turnId = null;
    this.#pty?.write('\u001b');
    this.#context.emit({ type: 'turn-end', turnId, reason: 'aborted' });
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#registry.unregister(this.#hookToken);
    this.#pty?.kill();
    this.#pty = null;
  }

  /** One hook from hook.mjs. The return value is printed as the hook's output. */
  async onHook(payload: unknown): Promise<unknown> {
    const hook = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const event = hook.hook_event_name;
    const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : '';

    switch (event) {
      case 'SessionStart': {
        const output = await this.#sessionStart();
        this.#started = true;
        this.#ready.resolve();
        return output;
      }
      case 'UserPromptSubmit':
        this.#accepted?.resolve();
        // The language is told with each message, so a new pick in the settings window holds from the next one.
        return {
          hookSpecificOutput: {
            hookEventName: 'UserPromptSubmit',
            additionalContext: languageInstruction(this.#context.language()),
          },
        };
      case 'PreToolUse':
        if (toolName === ASK_USER_QUESTION) return this.#answerQuestions(hook.tool_input);
        this.#toolPhase('start', toolName, hook.tool_input);
        return {};
      case 'PostToolUse':
      case 'PostToolUseFailure':
        if (toolName !== ASK_USER_QUESTION) this.#toolPhase('end', toolName, hook.tool_input);
        return {};
      case 'PermissionRequest': {
        const choice = await this.#context.ask({
          kind: 'permission',
          question: permissionQuestion(toolName, hook.tool_input, this.#words()),
          options: permissionOptions(this.#words()),
        });
        // Anything but a clear allow (no, no answer, a stopped turn) is a no.
        return {
          hookSpecificOutput: {
            hookEventName: 'PermissionRequest',
            decision:
              choice === ALLOW ? { behavior: 'allow' } : { behavior: 'deny', message: 'The owner did not allow this.' },
          },
        };
      }
      case 'PermissionDenied':
        // Auto mode's classifier stopped a step. It cannot be undone from here, so the person is only told.
        this.#notice('blocked', blockedMessage(toolName, hook.tool_input, this.#words()));
        return {};
      case STATUS_EVENT:
        // Claude Code's status line: the model and how full the context is, after each change.
        this.#emit({ type: 'status', model: modelOf(hook.model), context: contextOf(hook.context_window) });
        return {};
      case 'Notification':
        if (hook.notification_type === 'auth_success') {
          this.#signInShown = null;
          this.#notice('signed-in', this.#words().notice.signedIn);
        }
        return {};
      case 'Stop': {
        const turnId = this.#turnId;
        if (!turnId) return {};
        this.#turnId = null;
        const answer = typeof hook.last_assistant_message === 'string' ? hook.last_assistant_message.trim() : '';
        if (answer) this.#emit({ type: 'text-delta', turnId, text: answer });
        this.#emit({ type: 'turn-end', turnId, reason: 'completed' });
        return {};
      }
      case 'StopFailure': {
        // The turn ended on an API error instead of an answer; without this it would look like it never ends.
        const [kind, message] = stopFailureNotice(hook.error, this.#words());
        this.#notice(kind, message);
        const turnId = this.#turnId;
        if (turnId) {
          this.#turnId = null;
          this.#emit({ type: 'turn-end', turnId, reason: 'failed' });
        }
        return {};
      }
      default:
        return {};
    }
  }

  /** A step the panel shows as "working…", with what it does in a few words. Drawing on the panel is no step. */
  #toolPhase(phase: 'start' | 'end', toolName: string, input: unknown): void {
    if (!this.#turnId || !toolName || drawsOnPanel(toolName)) return;
    this.#emit({
      type: 'tool',
      turnId: this.#turnId,
      phase,
      name: toolName,
      label: toolLabel(toolName, input, this.#words()),
    });
  }

  /**
   * Claude Code's AskUserQuestion, asked one question at a time on screen and by voice. The answers go back
   * as the tool's input, which skips its terminal dialog. A question nobody answered stops the tool.
   */
  async #answerQuestions(toolInput: unknown): Promise<unknown> {
    const questions = toolQuestions(toolInput);
    if (!questions) return deny('Jarvis could not read the question.');
    const answers: Record<string, string> = {};
    for (const question of questions) {
      const choice = await this.#context.ask(question.request);
      const picked = question.request.options.find((option) => option.id === choice);
      if (!picked) return deny('The owner did not answer.');
      answers[question.text] = picked.label;
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { ...(toolInput as Record<string, unknown>), answers },
      },
    };
  }

  async #waitReady(): Promise<void> {
    const readyMs = this.#options.readyTimeoutMs ?? 60_000;
    // Ready, or the owner refused the work folder: either ends the wait at once.
    const settled = () => within(Promise.race([this.#ready.promise, this.#refused.promise]), readyMs);
    const refused = () => new Error('The owner did not let Claude Code use the work folder');
    if (await settled()) {
      if (this.#trustRefused) throw refused();
      return;
    }
    // The folder-trust and Code Mode questions hold the start until the owner answers them.
    while (this.#trustAsk || this.#codeModeAsk) {
      await (this.#trustAsk ?? this.#codeModeAsk);
      if (this.#trustRefused) throw refused();
      if (await settled()) {
        if (this.#trustRefused) throw refused();
        return;
      }
    }
    if (this.#trustRefused) {
      // Already said on the card.
    } else if (this.#signInShown) {
      // The sign-in link is already on the card.
    } else if (this.#codeModeChoice !== 'off' && this.#screen.mentionsCodeMode()) {
      // Code Mode's question is up, but in words the harness does not know.
      this.#notice('stopped', this.#words().notice.codeModeUnreadable);
    } else {
      this.#notice('stopped', this.#words().notice.wontStart);
    }
    throw new Error('Claude Code did not start (no SessionStart)');
  }

  #onScreen(data: string): void {
    this.#screen.append(data);
    // Asked the first time Claude Code starts in the work folder, before anything else.
    if (!this.#started && !this.#trustAsked) {
      const trust = this.#screen.trustPrompt();
      if (trust) {
        this.#trustAsked = true;
        this.#trustAsk = this.#askTrust(trust).finally(() => (this.#trustAsk = null));
      }
    }
    // The question comes before the session starts; anything drawn later is the session's own output.
    if (this.#codeModeChoice !== 'off' && !this.#started && !this.#codeModeAsked) {
      const optIn = this.#screen.codeModeOptIn();
      if (optIn) {
        this.#codeModeAsked = true;
        this.#codeModeAsk = this.#askCodeMode(optIn).finally(() => (this.#codeModeAsk = null));
      }
    }
    const url = this.#screen.signInUrl();
    if (url && url !== this.#signInShown) {
      this.#signInShown = url;
      this.#notice('sign-in', this.#words().notice.signIn, url);
    }
  }

  /**
   * Asks the owner whether Claude Code may use the work folder (its one-time trust question) and picks "yes" in
   * the hidden terminal. Anything else stops this start: Claude Code does not run in a folder it does not trust.
   */
  async #askTrust(trust: TrustPrompt): Promise<void> {
    const pty = this.#pty;
    // The owner already let Claude Code use this folder in the setup, so the question is not asked again.
    const choice = this.#options.setup?.folderTrusted()
      ? ALLOW
      : await this.#context.ask(trustQuestion(this.#options.workDir, this.#words()));
    if (this.#pty !== pty) return;
    if (choice === ALLOW) {
      this.#pty?.write(trust.yes);
      return;
    }
    this.#trustRefused = true;
    this.#refused.resolve();
    this.#notice('stopped', this.#words().notice.folderRefused);
    this.#pty?.write('\u001b');
  }

  /** Asks the owner Code Mode's one-time question and picks their answer in the hidden terminal. */
  async #askCodeMode(optIn: { yes: string; no: string | null }): Promise<void> {
    const pty = this.#pty;
    // The owner turned Code Mode on in the setup: that switch is their yes, so the question is not asked again.
    const choice = this.#codeModeChoice === 'on' ? ALLOW : await this.#context.ask(codeModeQuestion(this.#words()));
    if (this.#pty !== pty) return;
    // Anything but a clear yes (no, no answer) keeps Code Mode off for this session.
    if (choice === ALLOW) this.#pty?.write(optIn.yes);
    else if (optIn.no) this.#pty?.write(optIn.no);
    else {
      // No "no" to pick: start again with Code Mode off, which asks nothing.
      this.#codeModeOffFor = this.#options.setup?.codeMode() ?? (this.#options.codeMode ? 'ask' : 'off');
      this.#respawn();
    }
  }

  #onExit(pty: Pty, exitCode: number): void {
    if (this.#pty !== pty) return;
    this.#pty = null;
    this.#registry.unregister(this.#hookToken);
    if (this.#closed) return;
    console.error(`[jarvis] claude exited with ${exitCode} in ${this.#context.conversationId}`);
    // A resume that fails before the session starts (the history is gone) starts a fresh session instead.
    if (!this.#started && this.#resuming) {
      this.#resuming = false;
      this.#sessionId = randomUUID();
      this.spawn();
      return;
    }
    const turnId = this.#turnId;
    if (turnId) {
      this.#turnId = null;
      this.#notice('stopped', this.#words().notice.stopped);
      this.#emit({ type: 'turn-end', turnId, reason: 'failed' });
    }
    // The next message starts it again, resuming the same session.
    this.#resuming = true;
  }

  #emit(event: HarnessEvent): void {
    this.#context.emit(event);
  }

  /** The owner's words in the language they picked, read afresh each time it changes. */
  #words(): Words {
    return wordsFor(this.#context.language());
  }

  #notice(kind: NoticeKind, message: string, url?: string): void {
    this.#emit(url ? { type: 'notice', kind, message, url } : { type: 'notice', kind, message });
  }
}

function claudeSettings(
  options: ClaudeCodeOptions,
  added: readonly McpServerEntry[],
  auth: ClaudeAuth = 'subscription',
): unknown {
  const command = `${shellQuote(options.nodeBin ?? process.execPath)} ${shellQuote(HOOK_SCRIPT)}`;
  const askSeconds = Math.ceil(options.askTimeoutMs / 1000);
  const hooks: Record<string, unknown> = {};
  for (const event of HOOK_EVENTS) {
    // AskUserQuestion holds up to four questions, asked one after another.
    const timeout =
      event === 'PermissionRequest' ? askSeconds + 30 : event === 'PreToolUse' ? askSeconds * MAX_QUESTIONS + 30 : 15;
    const entry: Record<string, unknown> = { hooks: [{ type: 'command', command, timeout }] };
    if (TOOL_HOOKS.has(event)) entry.matcher = '*';
    hooks[event] = [entry];
  }
  return {
    hooks,
    // The status line is not drawn (nobody sees the terminal); it is how the model and the context reach the panel.
    statusLine: { type: 'command', command: `${command} status`, padding: 0 },
    // The wrapper's own tools only draw UI, so they never need a question; nor do the added servers' tools the
    // owner chose to let run without one. Every other tool of an added server asks.
    permissions: { allow: [`mcp__${JARVIS_MCP}`, ...added.flatMap(allowRules)] },
    // A settings file's env wins over the process's, and the owner's own settings may turn Agent Teams on, which
    // Code Mode does not work with. Jarvis's Claude Code never uses it.
    env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0' },
    // Only while the owner picked the API key: Claude Code reads it from the macOS Keychain itself. The file holds
    // the command, never the key, and without it Claude Code uses the owner's own login (the subscription).
    ...(auth === 'api-key' ? { apiKeyHelper: API_KEY_HELPER } : {}),
  };
}

/** Claude Code's allow rules for the tools of an added server that run without asking (`mcp__server` is all). */
export function allowRules(entry: McpServerEntry): string[] {
  const allowed = entry.allowed ?? [];
  if (allowed.includes(ALL_TOOLS)) return [`mcp__${entry.name}`];
  return allowed.map((tool) => `mcp__${entry.name}__${tool}`);
}

/** What hook.mjs names a status line run, which is no hook of Claude Code's own. */
export const STATUS_EVENT = 'StatusLine';

/** The status line's `model` ({ id, display_name }). */
export function modelOf(value: unknown): ModelInfo | null {
  if (!value || typeof value !== 'object') return null;
  const { id, display_name: name } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id) return null;
  return { id, name: typeof name === 'string' && name ? name : id };
}

/** The status line's `context_window` (its size, the tokens taken now and their share). */
export function contextOf(value: unknown): ContextUse | null {
  if (!value || typeof value !== 'object') return null;
  const window = value as Record<string, unknown>;
  const size = window.context_window_size;
  if (typeof size !== 'number' || !(size > 0)) return null;
  const used =
    typeof window.total_input_tokens === 'number' && window.total_input_tokens > 0 ? window.total_input_tokens : 0;
  const percent = typeof window.used_percentage === 'number' ? window.used_percentage : Math.round((used / size) * 100);
  return { used, size, percent: Math.min(100, Math.max(0, percent)) };
}

function deny(reason: string): unknown {
  return {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  };
}

/** What the person is told when a turn ends on an API error (StopFailure's `error`). */
export function stopFailureNotice(error: unknown, w: Words): [NoticeKind, string] {
  switch (error) {
    case 'rate_limit':
    case 'billing_error':
      return ['limit', w.notice.claudeLimit];
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'account_on_hold':
      return ['sign-in', w.notice.claudeSignIn];
    default:
      return ['failed', w.notice.claudeError];
  }
}

const NO_EXTENSIONS: Extensions = { mcpServers: [], plugins: [], skills: [] };

function mcpConfig(mcp: { url: string; token: string }, added: readonly McpServerEntry[]): unknown {
  const servers: Record<string, unknown> = {};
  // Claude Code fills each ${NAME} from its environment, so the keys never pass through the wrapper's files.
  for (const entry of added) {
    servers[entry.name] =
      entry.type === 'stdio'
        ? {
            type: 'stdio',
            command: entry.command,
            args: entry.args ?? [],
            env: Object.fromEntries((entry.env ?? []).map((name) => [name, `\${${name}}`])),
          }
        : { type: entry.type, url: entry.url, headers: entry.headers ?? {} };
  }
  servers[JARVIS_MCP] = { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } };
  return { mcpServers: servers };
}

/**
 * Variables Claude Code is not given: those that would make it use something other than the subscription signed
 * in here, the wrapper's own, and any other provider's key (`*_API_KEY`, set for Pi or Jev).
 */
function leftOut(key: string): boolean {
  return !passesToServer(key) || key.endsWith('_API_KEY');
}

/**
 * Claude Code's environment: the wrapper's own, less the variables above. A variable an added MCP server names
 * (its key, say NOTION_API_KEY) is let through for it, but never one that would change Claude Code's sign-in.
 */
function claudeEnv(
  options: ClaudeCodeOptions,
  hookToken: string,
  named: ReadonlySet<string>,
  codeMode: boolean,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const forAServer = named.has(key) && passesToServer(key);
    if (forAServer || !leftOut(key)) env[key] = value;
  }
  return {
    ...env,
    TERM: 'xterm-256color',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    // No CLAUDE.md, not even the owner's own ~/.claude/CLAUDE.md, which no setting source keeps out.
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    // Not the MCP servers of the owner's claude.ai account either.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    // On or off here, whatever the owner's own shell says.
    CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeMode ? '1' : '0',
    JARVIS_HOOK_URL: options.hookUrl,
    JARVIS_HOOK_TOKEN: hookToken,
    JARVIS_ASK_WAIT_MS: String(options.askTimeoutMs * MAX_QUESTIONS + 20_000),
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True when the promise settles within the time, false otherwise. */
async function within(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
