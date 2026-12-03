// The first start, before the panel: seven short steps that set Jarvis up, each kept as the owner clicks. They
// cover the whole screen, the desktop blurred and dimmed behind them, with each step on a card in the middle and
// quiet music under them (setup-music.ts), muted from the corner.
// 1 the language; 2 the agent (Claude Code, how it signs in) and the model it starts with; 3 the agent's plugins
// (memory checked, the owner's own Claude Code's plugins to carry over unchecked); 4 the macOS permissions Jarvis
// uses (the microphone, the folders macOS guards, Accessibility) and opening at login, asked for here together so
// none comes up later in the middle of a task; 5 the voice; 6 what connecting an MCP server adds; 7 what Jarvis can
// do, whose "try" buttons send an example to Jarvis. Steps 4 and 5 can be skipped, and the whole setup can be left for
// later; nothing here acts beyond what the owner clicks.
import { Button } from '@ui-sdk/react/button';
import {
  ArrowUp,
  AudioLines,
  Blocks,
  Bot,
  CalendarDays,
  Check,
  ChevronLeft,
  Cpu,
  Eye,
  FileSearch,
  FolderOpen,
  Hand,
  Languages,
  Loader,
  type LucideIcon,
  MessageSquare,
  Mic,
  PersonStanding,
  Play,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Unplug,
  User,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AgentAuth } from './AgentAuth.tsx';
import {
  followWrapper,
  LANGUAGES,
  type Language,
  type Messages,
  pickLanguage,
  useLanguage,
  useMessages,
} from './i18n/index.ts';
import { PluginPicker } from './PluginPicker.tsx';
import { openSettingsAt } from './settings-open.ts';
import { setupMusic } from './setup-music.ts';
import { CONVERSATION } from './use-conversation.ts';
import {
  type Connection,
  type FolderAccess,
  lowerPanel,
  type Models,
  type PluginsChange,
  placePanel,
  SetupClient,
  type SetupView,
  SignInClient,
  type SignInState,
  setStartAtLogin,
  startAtLogin,
  WrapperClient,
} from './wrapper.ts';

const STEPS = ['language', 'agent', 'plugins', 'access', 'voice', 'mcp', 'tour'] as const;
type Step = (typeof STEPS)[number];
/** The steps the owner can skip without anything changing. */
const SKIPPABLE: ReadonlySet<Step> = new Set(['access', 'voice']);
/** The steps that use the microphone, or send the owner to try the voice: the music goes quiet for them. */
const QUIET: ReadonlySet<Step> = new Set(['access', 'voice']);

export function Onboarding({
  connection,
  setup: first,
  onDone,
}: {
  connection: Connection;
  setup: SetupView;
  /** Called once the setup is kept as done, with an example to send to Jarvis when the owner pressed "try". */
  onDone: (tryText: string | null) => void;
}) {
  const t = useMessages();
  const [setup, setSetup] = useState(first);
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState(false);
  const step = STEPS[at] as Step;
  // The plugins checked by default, still to keep if the owner goes on without a click (PluginPicker).
  const pendingPlugins = useRef<PluginsChange | null>(null);
  // While picks are being kept, the step cannot be left.
  const [pluginsBusy, setPluginsBusy] = useState(false);
  const held = step === 'plugins' && pluginsBusy;
  const onPendingPlugins = useCallback((picks: PluginsChange | null) => {
    pendingPlugins.current = picks;
  }, []);
  /**
   * Moves to a step; leaving the plugins step keeps what it showed checked, unless the owner already chose. If that
   * cannot be kept, the step stays, with the setup's error, and is kept again on the next try.
   */
  const go = async (next: number) => {
    // A pick still being kept holds the step, so a failure is shown here and not lost.
    if (step === 'plugins' && pluginsBusy) return;
    const picks = pendingPlugins.current;
    if (step === 'plugins' && picks) {
      setFailed(false);
      setPluginsBusy(true);
      const answer = await new SetupClient(connection).setPlugins(picks).catch(() => ({ status: 0 }));
      setPluginsBusy(false);
      if (!('offered' in answer)) {
        setFailed(true);
        return;
      }
      pendingPlugins.current = null;
    }
    setAt(next);
  };

  useEffect(() => {
    void followWrapper(connection);
  }, [connection]);

  const finish = async (tryText: string | null) => {
    setFailed(false);
    const answer = await new SetupClient(connection).change({ onboarded: true }).catch(() => ({ status: 0 }));
    if ('onboarded' in answer) onDone(tryText);
    else setFailed(true);
  };

  const last = at === STEPS.length - 1;

  // The music starts on the first click anywhere, since macOS plays no sound before one.
  const music = useMemo(() => setupMusic(), []);
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    const begin = () => music.start();
    window.addEventListener('pointerdown', begin);
    return () => {
      window.removeEventListener('pointerdown', begin);
      music.stop();
    };
  }, [music]);
  useEffect(() => music.duck(QUIET.has(step)), [music, step]);
  useEffect(() => music.mute(muted), [music, muted]);

  return (
    <main className="setup-screen">
      <div className="setup-world" data-tauri-drag-region aria-hidden />
      <div
        className="setup-progress"
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={STEPS.length}
        aria-valuenow={at + 1}
        aria-label={t.onboardingStep(at + 1, STEPS.length)}
      >
        <span style={{ width: `${((at + 1) / STEPS.length) * 100}%` }} />
      </div>
      <section className="setup-card glass" data-step={step} aria-live="polite">
        <div className="setup-body" key={step}>
          {step === 'language' ? <LanguageStep connection={connection} t={t} /> : null}
          {step === 'agent' ? <AgentStep connection={connection} setup={setup} onSetup={setSetup} t={t} /> : null}
          {step === 'plugins' ? (
            <>
              <StepTitle icon={Blocks}>{t.onboardingPluginsTitle}</StepTitle>
              <PluginPicker
                connection={connection}
                t={t}
                draft
                onPending={onPendingPlugins}
                onSaving={setPluginsBusy}
                locked={pluginsBusy}
              />
            </>
          ) : null}
          {step === 'access' ? <AccessStep connection={connection} t={t} /> : null}
          {step === 'voice' ? <VoiceStep t={t} /> : null}
          {step === 'mcp' ? <McpStep t={t} /> : null}
          {step === 'tour' ? <TourStep t={t} onTry={(text) => void finish(text)} /> : null}
        </div>
        {failed ? (
          <p className="error" role="status">
            {t.setupNotKept}
          </p>
        ) : null}
        <footer className="setup-foot">
          <div className="setup-foot-row">
            {at > 0 ? (
              <button type="button" className="link with-icon" disabled={held} onClick={() => void go(at - 1)}>
                <ChevronLeft size={14} aria-hidden />
                {t.onboardingBack}
              </button>
            ) : null}
            {SKIPPABLE.has(step) ? (
              <button type="button" className="link" disabled={held} onClick={() => void go(at + 1)}>
                {t.onboardingSkip}
              </button>
            ) : null}
          </div>
          <Button
            type="button"
            className="setup-continue"
            disabled={held}
            onClick={() => (last ? void finish(null) : void go(at + 1))}
          >
            {last ? t.onboardingStart : t.onboardingContinue}
          </Button>
        </footer>
      </section>
      <button type="button" className="link setup-later" disabled={held} onClick={() => void finish(null)}>
        {t.onboardingLater}
      </button>
      <button
        type="button"
        className="setup-sound"
        aria-pressed={!muted}
        aria-label={muted ? t.onboardingMusicOn : t.onboardingMusicOff}
        title={muted ? t.onboardingMusicOn : t.onboardingMusicOff}
        onClick={() => {
          music.start();
          setMuted(!muted);
        }}
      >
        {muted ? <VolumeX size={18} aria-hidden /> : <Volume2 size={18} aria-hidden />}
      </button>
    </main>
  );
}

/** A step's heading, with its mark. */
function StepTitle({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <h1 className="step-title">
      <span className="step-icon" aria-hidden>
        <Icon size={18} />
      </span>
      {children}
    </h1>
  );
}

/** How each language looks at a glance, on its tile. */
const GLYPHS: Record<Language, string> = { en: 'Aa', ja: 'あ' };

function LanguageStep({ connection, t }: { connection: Connection; t: Messages }) {
  const language = useLanguage();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <StepTitle icon={Languages}>{t.onboardingLanguageTitle}</StepTitle>
      <fieldset className="language-tiles">
        <legend className="visually-hidden">{t.onboardingLanguageList}</legend>
        {(Object.entries(LANGUAGES) as [Language, string][]).map(([code, name]) => (
          <label key={code} className="language-tile" lang={code}>
            <input
              type="radio"
              name="language"
              value={code}
              checked={language === code}
              onChange={async () => setFailed(!(await pickLanguage(connection, code)))}
            />
            <span className="language-glyph" aria-hidden>
              {GLYPHS[code]}
            </span>
            <strong>{name}</strong>
            <span className="language-picked" aria-hidden>
              <Check size={13} strokeWidth={3} />
            </span>
          </label>
        ))}
      </fieldset>
      {failed ? <p className="error">{t.languageNotKept}</p> : null}
    </>
  );
}

function AgentStep({
  connection,
  setup,
  onSetup,
  t,
}: {
  connection: Connection;
  setup: SetupView;
  onSetup: (setup: SetupView) => void;
  t: Messages;
}) {
  const [detail, setDetail] = useState(false);
  const [signIn, setSignIn] = useState<SignInState | null>(null);

  useEffect(() => {
    if (detail) return;
    new SignInClient(connection).status().then(
      (state) => setSignIn(state),
      () => setSignIn(null),
    );
  }, [connection, detail]);

  if (setup.harness !== 'claude-code') {
    return (
      <>
        <StepTitle icon={Bot}>{t.onboardingAgentTitle}</StepTitle>
        <p>{t.onboardingAgentOther(setup.harness)}</p>
        <FirstModel connection={connection} t={t} />
      </>
    );
  }

  if (detail) {
    return (
      <>
        <button type="button" className="link with-icon" onClick={() => setDetail(false)}>
          <ChevronLeft size={14} aria-hidden />
          {t.onboardingBackToAgents}
        </button>
        <StepTitle icon={Plug}>{t.agentConnectTitle}</StepTitle>
        <AgentAuth connection={connection} setup={setup} onSetup={onSetup} />
      </>
    );
  }

  const ready = setup.auth === 'api-key' ? setup.apiKey.stored : signIn === null ? null : signIn.state === 'signed-in';
  const state =
    ready === null
      ? t.agentChecking
      : ready
        ? setup.auth === 'api-key'
          ? t.agentApiKeyKept
          : t.agentSignedIn
        : t.agentNotConnected;

  return (
    <>
      <StepTitle icon={Bot}>{t.onboardingAgentTitle}</StepTitle>
      <div className="agent-tiles">
        <div className="agent-tile" data-picked="" data-ready={ready ? '' : undefined}>
          <span className="agent-mark" aria-hidden>
            <SquareTerminal size={22} />
          </span>
          <strong>Claude Code</strong>
          <span className="agent-state" role="img" aria-label={state} title={state}>
            {ready === null ? (
              <Loader size={14} className="spin" aria-hidden />
            ) : ready ? (
              <Check size={14} strokeWidth={3} aria-hidden />
            ) : (
              <Unplug size={14} aria-hidden />
            )}
          </span>
          <Button
            type="button"
            className="with-icon"
            data-variant={ready ? 'secondary' : undefined}
            onClick={() => setDetail(true)}
          >
            <Plug size={15} aria-hidden />
            {t.agentConnectTitle}
          </Button>
        </div>
        <div className="agent-tile" aria-disabled="true">
          <span className="agent-mark" aria-hidden>
            <Cpu size={22} />
          </span>
          <strong>Pi</strong>
          <span className="pill">{t.comingSoon}</span>
        </div>
      </div>
      <FirstModel connection={connection} t={t} />
    </>
  );
}

const DEFAULT_MODEL = '';

/** The model Jarvis starts with: the same pick as the menu at the panel's foot, for the panel's conversation. */
function FirstModel({ connection, t }: { connection: Connection; t: Messages }) {
  const client = useMemo(() => new WrapperClient(connection, CONVERSATION), [connection]);
  const [models, setModels] = useState<Models | 'failed' | null>(null);
  const [notKept, setNotKept] = useState(false);
  const [saving, setSaving] = useState(false);
  const id = useId();

  useEffect(() => {
    client.models().then(setModels, () => setModels('failed'));
  }, [client]);

  if (models === null) return null;
  if (models === 'failed' || models.choices.length === 0) return null;
  return (
    <div className="settings-field first-model">
      <label htmlFor={id} className="with-icon">
        <Cpu size={14} aria-hidden />
        {t.onboardingModel}
      </label>
      <select
        id={id}
        value={models.selected ?? DEFAULT_MODEL}
        disabled={saving}
        onChange={async (event) => {
          const picked = event.currentTarget.value === DEFAULT_MODEL ? null : event.currentTarget.value;
          // One pick at a time, so an earlier answer never shows over a later pick.
          setSaving(true);
          const kept = await client.setModel(picked).catch(() => false);
          setNotKept(!kept);
          if (kept) setModels(await client.models().catch(() => models));
          setSaving(false);
        }}
      >
        <option value={DEFAULT_MODEL}>{models.defaultLabel}</option>
        {models.choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
      {notKept ? <span className="error">{t.setupNotKept}</span> : null}
    </div>
  );
}

type MicState = 'granted' | 'denied' | 'prompt' | 'unknown';

/** Whether the panel may use the microphone, read without asking. */
async function micState(): Promise<MicState> {
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    return status.state;
  } catch {
    return 'unknown';
  }
}

/** Asks for the microphone the way the voice does (app/voice.ts), then lets it go at once. */
async function askMic(): Promise<MicState> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return 'granted';
  } catch (error) {
    return error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'unknown';
  }
}

/** One thing to turn on in the access step. */
type AccessKind = 'mic' | 'folders' | 'mac' | 'login';
const ACCESS_ORDER: readonly AccessKind[] = ['mic', 'folders', 'mac', 'login'];

/**
 * The macOS permissions Jarvis uses, asked for here, together, so none comes up in the middle of a task later:
 * the microphone (the voice, always on), the folders macOS guards (Claude Code's work in them), and Accessibility
 * (operating apps); then opening Jarvis at login. They show as cards, one open at a time, with what it takes shown
 * moving on the right. macOS lets no app switch Accessibility on for itself, so that one is the owner's switch in
 * System Settings, which this step opens and watches.
 */
function AccessStep({ connection, t }: { connection: Connection; t: Messages }) {
  const setup = useMemo(() => new SetupClient(connection), [connection]);
  const [mic, setMic] = useState<MicState | null>(null);
  const [folders, setFolders] = useState<FolderAccess | 'unknown' | null>(null);
  const [mac, setMac] = useState<'granted' | 'missing' | 'unknown' | null>(null);
  const [login, setLogin] = useState<boolean | null>(null);
  const [loginFailed, setLoginFailed] = useState(false);
  const [guideFailed, setGuideFailed] = useState(false);
  const [picked, setPicked] = useState<AccessKind | null>(null);

  const lookMac = useCallback(async () => {
    setMac(await setup.accessibility().catch(() => 'unknown' as const));
  }, [setup]);

  useEffect(() => {
    void micState().then(setMic);
    void lookMac();
    startAtLogin().then(setLogin, () => setLogin(false));
    // Coming back from System Settings covers the screen again and looks again, so a switch turned on there
    // shows here.
    const back = () => {
      void placePanel('screen', 0, 0).catch(() => undefined);
      void lookMac();
    };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [lookMac]);

  const folderNames = { desktop: t.folderDesktop, documents: t.folderDocuments, downloads: t.folderDownloads };
  const refused =
    folders && folders !== 'unknown'
      ? (Object.keys(folderNames) as (keyof typeof folderNames)[]).filter((key) => folders[key] === 'denied')
      : [];

  const done: Record<AccessKind, boolean> = {
    mic: mic === 'granted',
    folders: folders !== null && folders !== 'unknown' && refused.length === 0,
    mac: mac === 'granted',
    login: login === true,
  };
  const current = picked ?? ACCESS_ORDER.find((kind) => !done[kind]) ?? null;

  // While the owner is in System Settings, look now and then, so the card turns done without a click.
  useEffect(() => {
    if (current !== 'mac' || done.mac) return;
    const timer = setInterval(() => void lookMac(), 3000);
    return () => clearInterval(timer);
  }, [current, done.mac, lookMac]);

  // Accessibility turned on while its card was picked: go on to the next card not done.
  useEffect(() => {
    if (picked === 'mac' && done.mac) setPicked(null);
  }, [picked, done.mac]);

  const act = async (kind: AccessKind) => {
    // macOS answers the microphone and folders at once, so the next card not done opens after them; the
    // Accessibility card stays open while the owner is in System Settings.
    if (kind === 'mic') {
      setMic(await askMic());
      setPicked(null);
    }
    if (kind === 'folders') {
      setFolders((await setup.folders().catch(() => null)) ?? 'unknown');
      setPicked(null);
    }
    if (kind === 'mac') {
      setGuideFailed(false);
      // The steps cover the screen above other apps: let System Settings come over them until the owner is back.
      await lowerPanel().catch(() => undefined);
      setGuideFailed(!(await setup.guideAccessibility().catch(() => false)));
    }
    if (kind === 'login') {
      setLoginFailed(false);
      const now = await setStartAtLogin(!login).catch(() => null);
      if (now === null) setLoginFailed(true);
      else setLogin(now);
    }
  };

  // Each card is a mark and a word; what it takes shows moving on the right, so only a problem needs a sentence.
  const cards: Record<AccessKind, { icon: LucideIcon; label: string; problem: string | null; button: string }> = {
    mic: {
      icon: Mic,
      label: t.accessMicLabel,
      problem: mic === 'denied' ? t.micNotAllowed : null,
      button: t.accessAllow,
    },
    folders: {
      icon: FolderOpen,
      label: t.accessFoldersLabel,
      problem:
        folders === 'unknown'
          ? t.accessFoldersUnknown
          : refused.length > 0
            ? t.accessFoldersRefused(refused.map((key) => folderNames[key]))
            : null,
      button: t.accessAllow,
    },
    mac: {
      icon: PersonStanding,
      label: t.accessMacLabel,
      problem: guideFailed ? t.macGuideFailed : null,
      button: t.accessOpen,
    },
    login: {
      icon: Power,
      label: t.accessLoginLabel,
      problem: loginFailed ? t.accessLoginFailed : null,
      button: login ? t.accessLoginOff : t.accessLoginOn,
    },
  };

  return (
    <div className="access-step">
      <div className="access-side">
        <StepTitle icon={ShieldCheck}>{t.onboardingAccessTitle}</StepTitle>
        <ul className="access-cards">
          {ACCESS_ORDER.map((kind) => {
            const card = cards[kind];
            const open = kind === current;
            const state = done[kind] ? 'done' : open ? 'open' : 'later';
            return (
              <li key={kind} className="access-card" data-state={state}>
                <button type="button" className="access-card-head" aria-expanded={open} onClick={() => setPicked(kind)}>
                  <span className="access-mark" aria-hidden>
                    <card.icon size={16} />
                  </span>
                  <span className="access-label">{card.label}</span>
                  <span className="access-done" role="img" aria-label={done[kind] ? t.accessDone : t.accessNotYet}>
                    {done[kind] ? <Check size={14} strokeWidth={3} aria-hidden /> : null}
                  </span>
                </button>
                {card.problem ? <p className="access-about error">{card.problem}</p> : null}
                {/* The guide on the right is hidden from screen readers; its instruction is read here. */}
                {open && kind === 'mac' && !done.mac ? <p className="visually-hidden">{t.guideMacHint}</p> : null}
                {open && (!done[kind] || kind === 'login') ? (
                  <div className="settings-inline">
                    <Button
                      type="button"
                      className="access-allow"
                      data-variant={done[kind] ? 'secondary' : undefined}
                      onClick={() => void act(kind)}
                    >
                      {card.button}
                    </Button>
                    {kind === 'mac' ? (
                      <Button
                        type="button"
                        data-variant="secondary"
                        className="icon-button"
                        aria-label={t.agentRecheck}
                        title={t.agentRecheck}
                        onClick={() => void lookMac()}
                      >
                        <RefreshCw size={14} aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="access-guide" aria-hidden>
        {current ? <AccessGuide kind={current} t={t} /> : <AccessGuide kind="login" t={t} />}
      </div>
    </div>
  );
}

/**
 * What the open card takes, shown moving: the macOS question with the pointer pressing Allow, System Settings'
 * Accessibility list with Jarvis's switch turning on, or the note macOS shows when a login item is added. Drawn
 * here in HTML and CSS; nothing in it can be pressed.
 */
function AccessGuide({ kind, t }: { kind: AccessKind; t: Messages }) {
  if (kind === 'mac') {
    return (
      <div className="guide guide-mac" key={kind}>
        <div className="guide-window">
          <div className="guide-sidebar">
            <span className="guide-lights">
              <i />
              <i />
              <i />
            </span>
            <span className="guide-search">
              <Search size={11} aria-hidden />
              {t.guideSearch}
            </span>
            {Array.from({ length: 9 }, (_, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of blurred lines
              <span key={index} className="guide-blur-row" data-picked={index === 6 ? '' : undefined}>
                {index === 6 ? t.guidePrivacy : null}
              </span>
            ))}
          </div>
          <div className="guide-pane">
            <strong className="guide-pane-title">
              <ChevronLeft size={13} aria-hidden />
              {t.guideSettings}
            </strong>
            <div className="guide-list">
              <span className="guide-list-about">{t.guideSettingsAbout}</span>
              <span className="guide-list-row">
                <i className="guide-app-blur" />
                <i className="guide-line" />
                <i className="guide-switch" />
              </span>
              <span className="guide-list-row guide-jarvis">
                <i className="guide-app" />
                Jarvis
                <i className="guide-switch" />
              </span>
              <span className="guide-plus">+ −</span>
            </div>
          </div>
          <span className="guide-pointer" />
        </div>
        <div className="guide-hint">
          <span className="guide-hint-icon">
            <ArrowUp size={13} aria-hidden />
          </span>
          {t.guideMacHint}
        </div>
      </div>
    );
  }
  if (kind === 'login') {
    return (
      <div className="guide guide-login" key={kind}>
        <div className="guide-desktop">
          <div className="guide-banner">
            <i className="guide-gear" />
            <span>
              <strong>{t.guideLoginTitle}</strong>
              {t.guideLoginBody}
            </span>
          </div>
          <div className="guide-notch-demo">
            <span />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="guide guide-prompt" key={kind}>
      <div className="guide-dialog">
        <i className="guide-app" />
        <strong>{kind === 'mic' ? t.guideMicPrompt : t.guideFolderPrompt}</strong>
        <span className="guide-dialog-buttons">
          <span>{t.guidePromptDeny}</span>
          <span className="guide-dialog-allow">{t.guidePromptAllow}</span>
        </span>
        <span className="guide-pointer" />
      </div>
    </div>
  );
}

/**
 * Talking, drawn: the owner's voice going in, Jarvis's coming back. The voice's choices live in the settings
 * window, whose native side is the only one allowed to change them.
 */
function VoiceStep({ t }: { t: Messages }) {
  return (
    <>
      <StepTitle icon={AudioLines}>{t.onboardingVoiceTitle}</StepTitle>
      <div className="voice-duet" role="img" aria-label={t.onboardingVoiceBody}>
        <span className="duet-end">
          <User size={26} aria-hidden />
        </span>
        <span className="duet-waves" aria-hidden>
          <span className="duet-wave" data-way="in">
            {DUET.map((weight, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of bars
              <i key={index} style={{ '--weight': weight, '--index': index } as CSSProperties} />
            ))}
          </span>
          <span className="duet-wave" data-way="out">
            {DUET.map((weight, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of bars
              <i key={index} style={{ '--weight': weight, '--index': index } as CSSProperties} />
            ))}
          </span>
        </span>
        <span className="duet-end duet-jarvis">
          <Sparkles size={26} aria-hidden />
        </span>
      </div>
      <Button
        type="button"
        data-variant="secondary"
        className="with-icon step-action"
        onClick={() => void openSettingsAt('voice')}
      >
        <SettingsIcon size={15} aria-hidden />
        {t.onboardingVoiceOpen}
      </Button>
    </>
  );
}

const DUET = [0.35, 0.6, 0.9, 0.6, 1, 0.7, 0.4, 0.75, 0.5, 0.3];

/** What connecting an MCP server adds, drawn: Jarvis in the middle, joined to what it can reach. Servers are
 * added in the settings window, not here. */
function McpStep({ t }: { t: Messages }) {
  const reach: { icon: LucideIcon; label: string }[] = [
    { icon: CalendarDays, label: t.onboardingMcpExample1 },
    { icon: FileSearch, label: t.onboardingMcpExample2 },
    { icon: Wrench, label: t.onboardingMcpExample3 },
    { icon: Plus, label: t.onboardingMcpMore },
  ];
  return (
    <>
      <StepTitle icon={Plug}>{t.onboardingMcpTitle}</StepTitle>
      <div className="mcp-hub" role="img" aria-label={t.onboardingMcpBody}>
        <svg className="mcp-lines" viewBox="0 0 320 180" aria-hidden>
          {HUB.map(([x, y], index) => (
            <line
              // biome-ignore lint/suspicious/noArrayIndexKey: four fixed spokes
              key={index}
              x1="160"
              y1="90"
              x2={x}
              y2={y}
              style={{ '--index': index } as CSSProperties}
            />
          ))}
        </svg>
        <span className="mcp-center" aria-hidden>
          <Sparkles size={22} />
        </span>
        {reach.map(({ icon: Icon, label }, index) => (
          <span
            key={label}
            className="mcp-node"
            data-more={index === reach.length - 1 ? '' : undefined}
            style={
              { '--x': `${(HUB[index]?.[0] ?? 0) / 3.2}%`, '--y': `${(HUB[index]?.[1] ?? 0) / 1.8}%` } as CSSProperties
            }
            aria-hidden
          >
            <Icon size={18} />
            <small>{label}</small>
          </span>
        ))}
      </div>
      <Button
        type="button"
        data-variant="secondary"
        className="with-icon step-action"
        onClick={() => void openSettingsAt('extensions')}
      >
        <Plus size={15} aria-hidden />
        {t.onboardingMcpOpen}
      </Button>
    </>
  );
}

/** Where the hub's four nodes sit, in the 320 by 180 drawing. */
const HUB: readonly (readonly [number, number])[] = [
  [48, 36],
  [272, 36],
  [48, 144],
  [272, 144],
];

function TourStep({ t, onTry }: { t: Messages; onTry: (text: string) => void }) {
  const cards = [
    { icon: MessageSquare, title: t.tourTalkTitle, body: t.tourTalkBody, example: t.tourTalkExample },
    { icon: Eye, title: t.tourShowTitle, body: t.tourShowBody, example: t.tourShowExample },
    { icon: Hand, title: t.tourDoTitle, body: t.tourDoBody, example: t.tourDoExample },
  ];
  return (
    <>
      <StepTitle icon={Sparkles}>{t.onboardingTourTitle}</StepTitle>
      <ul className="tour-tiles">
        {cards.map(({ icon: Icon, ...card }) => (
          <li key={card.title} className="tour-tile" title={card.body}>
            <span className="tour-mark" aria-hidden>
              <Icon size={22} />
            </span>
            <strong>{card.title}</strong>
            <span className="tour-bubble">{card.example}</span>
            <Button
              type="button"
              data-variant="secondary"
              className="with-icon"
              aria-label={`${t.tourTry}: ${t.quote(card.example)}`}
              onClick={() => onTry(card.example)}
            >
              <Play size={13} aria-hidden />
              {t.tourTry}
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}
