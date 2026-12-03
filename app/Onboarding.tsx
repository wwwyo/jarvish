// The first start, before the panel: six short steps that set Jarvis up, each kept as the owner clicks. They
// cover the whole screen, the desktop blurred and dimmed behind them, with each step on a card in the middle and
// quiet music under them (setup-music.ts), muted from the corner.
// 1 the language; 2 the agent (Claude Code, how it signs in) and the model it starts with; 3 the macOS permissions
// Jarvis uses (the microphone, the folders macOS guards, Accessibility) and opening at login, asked for here together so none comes up
// later in the middle of a task; 4 the voice; 5 what connecting an MCP server adds; 6 what Jarvis can do, whose
// "try" buttons send an example to Jarvis. Steps 3 and 4 can be skipped, and the whole setup can be left for
// later; nothing here acts beyond what the owner clicks.
import { Button } from '@ui-sdk/react/button';
import {
  ArrowUp,
  Bot,
  Check,
  ChevronLeft,
  Cpu,
  Eye,
  Hand,
  type LucideIcon,
  MessageSquare,
  Plug,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from 'react';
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
import { openSettingsAt } from './settings-open.ts';
import { setupMusic } from './setup-music.ts';
import { CONVERSATION } from './use-conversation.ts';
import {
  type Connection,
  type FolderAccess,
  lowerPanel,
  type Models,
  placePanel,
  SetupClient,
  type SetupView,
  SignInClient,
  type SignInState,
  setStartAtLogin,
  startAtLogin,
  WrapperClient,
} from './wrapper.ts';

const STEPS = ['language', 'agent', 'access', 'voice', 'mcp', 'tour'] as const;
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
      <section className="setup-card" data-step={step} aria-live="polite">
        <div className="setup-body" key={step}>
          {step === 'language' ? <LanguageStep connection={connection} t={t} /> : null}
          {step === 'agent' ? <AgentStep connection={connection} setup={setup} onSetup={setSetup} t={t} /> : null}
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
              <button type="button" className="link with-icon" onClick={() => setAt(at - 1)}>
                <ChevronLeft size={14} aria-hidden />
                {t.onboardingBack}
              </button>
            ) : null}
            {SKIPPABLE.has(step) ? (
              <button type="button" className="link" onClick={() => setAt(at + 1)}>
                {t.onboardingSkip}
              </button>
            ) : null}
          </div>
          <Button type="button" className="setup-continue" onClick={() => (last ? void finish(null) : setAt(at + 1))}>
            {last ? t.onboardingStart : t.onboardingContinue}
          </Button>
        </footer>
      </section>
      <button type="button" className="link setup-later" onClick={() => void finish(null)}>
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

function LanguageStep({ connection, t }: { connection: Connection; t: Messages }) {
  const language = useLanguage();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <h1 className="setup-title">{t.onboardingLanguageTitle}</h1>
      <p className="setup-lead">{t.onboardingLanguageBody}</p>
      <fieldset className="setup-choices">
        <legend className="visually-hidden">{t.onboardingLanguageList}</legend>
        {(Object.entries(LANGUAGES) as [Language, string][]).map(([code, name]) => (
          <label key={code} className="setup-choice" lang={code}>
            <input
              type="radio"
              name="language"
              value={code}
              checked={language === code}
              onChange={async () => setFailed(!(await pickLanguage(connection, code)))}
            />
            <span className="setup-check" aria-hidden>
              {language === code ? <Check size={13} strokeWidth={3} /> : null}
            </span>
            <strong>{name}</strong>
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
        <StepTitle icon={Bot}>{t.agentConnectTitle}</StepTitle>
        <p>{t.agentConnectBody}</p>
        <AgentAuth connection={connection} setup={setup} onSetup={onSetup} />
      </>
    );
  }

  const ready = setup.auth === 'api-key' ? setup.apiKey.stored : signIn === null ? null : signIn.state === 'signed-in';

  return (
    <>
      <StepTitle icon={Bot}>{t.onboardingAgentTitle}</StepTitle>
      <p>{t.onboardingAgentBody}</p>
      <div className="settings-card agent-card" data-picked="">
        <div className="settings-row">
          <strong>Claude Code</strong>
          <span className="pill with-icon" data-ok={ready ? '' : undefined}>
            {ready ? <Check size={12} aria-hidden /> : null}
            {ready === null
              ? t.agentChecking
              : ready
                ? setup.auth === 'api-key'
                  ? t.agentApiKeyKept
                  : t.agentSignedIn
                : t.agentNotConnected}
          </span>
        </div>
        <Button
          type="button"
          className="with-icon"
          data-variant={ready ? 'secondary' : undefined}
          onClick={() => setDetail(true)}
        >
          <Plug size={15} aria-hidden />
          {t.agentConnectTitle}
        </Button>
        <FirstModel connection={connection} t={t} />
      </div>
      <div className="settings-card agent-card" aria-disabled="true">
        <div className="settings-row">
          <strong>Pi</strong>
          <span className="pill">{t.comingSoon}</span>
        </div>
        <span className="settings-sub">{t.onboardingPiAbout}</span>
      </div>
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

  if (models === null) return <p className="settings-sub">{t.agentChecking}</p>;
  if (models === 'failed' || models.choices.length === 0) {
    return <p className="settings-sub">{t.onboardingModelLater}</p>;
  }
  return (
    <div className="settings-field">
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
      <span className="settings-sub">{notKept ? t.setupNotKept : t.onboardingModelAbout}</span>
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

  const cards: Record<AccessKind, { ask: string; done: string; about: string; button: string }> = {
    mic: {
      ask: t.accessMicAsk,
      done: t.accessMicDone,
      about: mic === 'denied' ? t.micNotAllowed : t.accessMicAbout,
      button: t.accessAllow,
    },
    folders: {
      ask: t.accessFoldersAsk,
      done: t.accessFoldersDone,
      about:
        folders === 'unknown'
          ? t.accessFoldersUnknown
          : refused.length > 0
            ? t.accessFoldersRefused(refused.map((key) => folderNames[key]))
            : t.accessFoldersAbout,
      button: t.accessAllow,
    },
    mac: {
      ask: t.accessMacAsk,
      done: t.accessMacDone,
      about: guideFailed ? t.macGuideFailed : t.accessMacAbout,
      button: t.accessOpen,
    },
    login: {
      ask: t.accessLoginAsk,
      done: t.accessLoginDone,
      about: loginFailed ? t.accessLoginFailed : t.accessLoginAbout,
      button: login ? t.accessLoginOff : t.accessLoginOn,
    },
  };

  return (
    <div className="access-step">
      <div className="access-side">
        <h1 className="setup-title">{t.onboardingAccessTitle}</h1>
        <ul className="access-cards">
          {ACCESS_ORDER.map((kind) => {
            const card = cards[kind];
            const open = kind === current;
            const state = done[kind] ? 'done' : open ? 'open' : 'later';
            return (
              <li key={kind} className="access-card" data-state={state}>
                <button type="button" className="access-card-head" aria-expanded={open} onClick={() => setPicked(kind)}>
                  <span>{done[kind] ? card.done : card.ask}</span>
                  {done[kind] ? (
                    <span className="access-done" aria-hidden>
                      <Check size={15} strokeWidth={3} />
                    </span>
                  ) : null}
                </button>
                {done[kind] || open ? (
                  <p className="access-about">
                    {card.about}
                    {/* The guide on the right is hidden from screen readers; its instruction is read here. */}
                    {kind === 'mac' && !done.mac ? <span className="visually-hidden"> {t.guideMacHint}</span> : null}
                  </p>
                ) : null}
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

/** The voice's choices live in the settings window, whose native side is the only one allowed to change them. */
function VoiceStep({ t }: { t: Messages }) {
  return (
    <>
      <StepTitle icon={Volume2}>{t.onboardingVoiceTitle}</StepTitle>
      <p>{t.onboardingVoiceBody}</p>
      <Button type="button" className="with-icon" onClick={() => void openSettingsAt('voice')}>
        <SettingsIcon size={15} aria-hidden />
        {t.onboardingVoiceOpen}
      </Button>
    </>
  );
}

/** What connecting an MCP server adds. Servers are added in the settings window, not here. */
function McpStep({ t }: { t: Messages }) {
  return (
    <>
      <StepTitle icon={Plug}>{t.onboardingMcpTitle}</StepTitle>
      <p>{t.onboardingMcpBody}</p>
      <ul className="mcp-points">
        {[t.onboardingMcpExample1, t.onboardingMcpExample2, t.onboardingMcpExample3].map((point) => (
          <li key={point} className="with-icon">
            <Sparkles size={14} aria-hidden />
            {point}
          </li>
        ))}
      </ul>
      <p className="settings-sub">{t.onboardingMcpHow}</p>
      <Button
        type="button"
        data-variant="secondary"
        className="with-icon"
        onClick={() => void openSettingsAt('extensions')}
      >
        <SettingsIcon size={15} aria-hidden />
        {t.onboardingMcpOpen}
      </Button>
    </>
  );
}

function TourStep({ t, onTry }: { t: Messages; onTry: (text: string) => void }) {
  const cards = [
    { icon: MessageSquare, title: t.tourTalkTitle, body: t.tourTalkBody, example: t.tourTalkExample },
    { icon: Eye, title: t.tourShowTitle, body: t.tourShowBody, example: t.tourShowExample },
    { icon: Hand, title: t.tourDoTitle, body: t.tourDoBody, example: t.tourDoExample },
  ];
  return (
    <>
      <StepTitle icon={Sparkles}>{t.onboardingTourTitle}</StepTitle>
      <ul className="settings-list">
        {cards.map(({ icon: Icon, ...card }) => (
          <li key={card.title} className="settings-card tour-card">
            <strong className="with-icon">
              <Icon size={15} aria-hidden />
              {card.title}
            </strong>
            <span className="settings-sub">{card.body}</span>
            <div className="settings-row">
              <span className="tour-example">{t.quote(card.example)}</span>
              <Button type="button" data-variant="secondary" onClick={() => onTry(card.example)}>
                {t.tourTry}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
