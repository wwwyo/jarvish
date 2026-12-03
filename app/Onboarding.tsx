// The first start, before the panel: seven short steps that set Jarvis up, each kept as the owner clicks. They
// cover the whole screen, the desktop blurred and dimmed behind them, with each step on a card in the middle and
// quiet music under them (setup-music.ts), muted from the corner.
// 1 the language; 2 the agent (Claude Code, how it signs in) and the model it starts with (ModelField.tsx); 3 the
// memory Jarvis keeps (MemoryPicker.tsx: Jarvis's own by default, Claude Code's own as the other choice); 4 the
// plugins the owner's own Claude Code has, to carry over, or one to add (PluginPicker.tsx); 5 the macOS permissions
// Jarvis uses (the microphone, the folders macOS guards, Accessibility) and opening at login, asked for here together
// so none comes up later in the middle of a task; 6 the voice Jarvis speaks with, which reads a line as it is picked;
// 7 what connecting an MCP server adds. Each step says in its heading what it sets and in one line under it what that
// is; the bar at the top has a piece per step. A step whose things are not done is simply passed with Continue, and
// the whole setup can be left for later; nothing here acts beyond what the owner clicks.
import { Accordion, AccordionHeader, AccordionItem, AccordionPanel, AccordionTrigger } from '@ui-sdk/react/accordion';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Toggle } from '@ui-sdk/react/toggle';
import {
  ArrowUp,
  AtSign,
  AudioLines,
  Blocks,
  Bot,
  Brain,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FileSearch,
  FolderOpen,
  IdCard,
  Languages,
  Loader,
  type LucideIcon,
  Mic,
  PersonStanding,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Unplug,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { AgentAuth } from './AgentAuth.tsx';
import {
  changeAssistant,
  followWrapper,
  type Language,
  LANGUAGES,
  type Messages,
  pickLanguage,
  useLanguage,
  useMessages,
} from './i18n/index.ts';
import { MemoryPicker } from './MemoryPicker.tsx';
import { ModelField } from './ModelField.tsx';
import { PluginPicker } from './PluginPicker.tsx';
import { openSettingsAt } from './settings-open.ts';
import { SpeakingSection } from './SettingsVoice.tsx';
import { setupMusic } from './setup-music.ts';
import {
  type AssistantView,
  type Connection,
  type FolderAccess,
  lowerPanel,
  placePanel,
  readAssistant,
  setStartAtLogin,
  SetupClient,
  type SetupView,
  SignInClient,
  type SignInState,
  startAtLogin,
} from './wrapper.ts';

const STEPS = ['language', 'name', 'calling', 'agent', 'memory', 'plugins', 'access', 'voice', 'mcp'] as const;
type Step = (typeof STEPS)[number];
/** The steps that use the microphone, or play a voice: the music goes quiet for them. */
const QUIET: ReadonlySet<Step> = new Set(['access', 'voice']);

export function Onboarding({
  connection,
  setup: first,
  onDone,
}: {
  connection: Connection;
  setup: SetupView;
  /** Called once the setup is kept as done. */
  onDone: () => void;
}) {
  const t = useMessages();
  const [setup, setSetup] = useState(first);
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState(false);
  const step = STEPS[at] as Step;
  // While the memory is being kept on leaving its step, the steps cannot be left.
  const [keeping, setKeeping] = useState(false);
  const [memoryKept, setMemoryKept] = useState(false);
  // The assistant's name and calling as kept, and as typed in their steps.
  const [assistant, setAssistant] = useState<AssistantView | null>(null);
  const [draft, setDraft] = useState({ name: '', calling: '' });
  useEffect(() => {
    readAssistant(connection).then((found) => {
      if (!found) return;
      // A name already typed or kept here is not overwritten by an answer that came late.
      setAssistant((now) => now ?? found);
      setDraft((now) => ({ name: now.name || found.name, calling: now.calling || found.calling }));
    });
  }, [connection]);
  /** Keeps what the name or calling step shows, when it changed. False when it could not be kept. */
  const keepAssistant = async (): Promise<boolean> => {
    if (step !== 'name' && step !== 'calling') return true;
    const typed = draft[step].trim();
    // Nothing typed is nothing changed, whether or not the kept name has been read yet; anything typed is kept.
    if (!typed || typed === assistant?.[step]) {
      if (assistant) setDraft({ name: assistant.name, calling: assistant.calling });
      return true;
    }
    setKeeping(true);
    const kept = await changeAssistant(connection, step === 'name' ? { name: typed } : { calling: typed });
    setKeeping(false);
    if (!kept) return false;
    // A new name brings its calling along, unless the calling was set apart from it.
    setAssistant(kept);
    setDraft({ name: kept.name, calling: kept.calling });
    return true;
  };
  /**
   * Moves to a step. Leaving the memory step keeps the memory it shows (Jarvis's own until the owner picks), so
   * going on without a click still sets it up; leaving the name or calling step keeps what was typed. If that
   * cannot be kept, the step stays, with the setup's error.
   */
  const go = async (next: number) => {
    if (keeping) return;
    setFailed(false);
    if (!(await keepAssistant())) {
      setFailed(true);
      return;
    }
    if (step === 'memory' && !memoryKept) {
      setFailed(false);
      setKeeping(true);
      const answer = await new SetupClient(connection).change({ memory: setup.memory }).catch(() => ({ status: 0 }));
      setKeeping(false);
      if (!('memory' in answer)) {
        setFailed(true);
        return;
      }
      setSetup(answer);
      setMemoryKept(true);
    }
    setAt(next);
  };

  useEffect(() => {
    void followWrapper(connection);
  }, [connection]);

  const finish = async () => {
    setFailed(false);
    if (!(await keepAssistant())) {
      setFailed(true);
      return;
    }
    const answer = await new SetupClient(connection).change({ onboarded: true }).catch(() => ({ status: 0 }));
    if ('onboarded' in answer) onDone();
    else setFailed(true);
  };

  const last = at === STEPS.length - 1;

  // The music starts with the screen. It used to wait for the first click, so it only began once the owner pressed
  // something; the web view lets the page play sound without one. A click still resumes it, should it be held back.
  const music = useMemo(() => setupMusic(), []);
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    const begin = () => music.start();
    begin();
    window.addEventListener('pointerdown', begin);
    return () => {
      window.removeEventListener('pointerdown', begin);
      music.stop();
    };
  }, [music]);
  useEffect(() => music.duck(QUIET.has(step)), [music, step]);
  // A step may let another window come over the steps (System Settings, the settings window); coming back to
  // them covers the screen again.
  useEffect(() => {
    const back = () => void placePanel('screen', 0, 0).catch(() => undefined);
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, []);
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
        {STEPS.map((name, index) => (
          <span key={name} data-state={index < at ? 'done' : index === at ? 'now' : 'next'} />
        ))}
        <small aria-hidden>{`${at + 1} / ${STEPS.length}`}</small>
      </div>
      <section className="setup-card glass" data-step={step} aria-live="polite">
        <div className="setup-body" key={step}>
          {step === 'language' ? <LanguageStep connection={connection} t={t} /> : null}
          {step === 'name' ? (
            <>
              <StepTitle icon={IdCard} lead={t.onboardingNameLead}>
                {t.onboardingNameTitle}
              </StepTitle>
              <SetupText
                label={t.assistantName}
                value={draft.name}
                onChange={(name) => setDraft((now) => ({ ...now, name }))}
                onDone={() => void go(at + 1)}
              />
            </>
          ) : null}
          {step === 'calling' ? (
            <>
              <StepTitle icon={AtSign} lead={t.onboardingCallingLead}>
                {t.onboardingCallingTitle}
              </StepTitle>
              <SetupText
                label={t.assistantCalling}
                value={draft.calling}
                onChange={(calling) => setDraft((now) => ({ ...now, calling }))}
                onDone={() => void go(at + 1)}
              />
              <p className="setup-hint">{t.onboardingCallingExample(draft.calling.trim() || draft.name)}</p>
            </>
          ) : null}
          {step === 'agent' ? <AgentStep connection={connection} setup={setup} onSetup={setSetup} t={t} /> : null}
          {step === 'memory' ? (
            <>
              <StepTitle icon={Brain} lead={t.onboardingMemoryLead}>
                {t.onboardingMemoryTitle}
              </StepTitle>
              <MemoryPicker
                connection={connection}
                setup={setup}
                onSetup={(next) => {
                  setSetup(next);
                  setMemoryKept(true);
                }}
                t={t}
              />
            </>
          ) : null}
          {step === 'plugins' ? (
            <>
              <StepTitle icon={Blocks} lead={t.onboardingPluginsLead}>
                {t.onboardingPluginsTitle}
              </StepTitle>
              <PluginPicker
                connection={connection}
                t={t}
                onSetup={setSetup}
                onAdd={() => void openSettingsFromSetup('connectors/plugins')}
              />
            </>
          ) : null}
          {step === 'access' ? <AccessStep connection={connection} t={t} /> : null}
          {step === 'voice' ? <VoiceStep t={t} /> : null}
          {step === 'mcp' ? <McpStep t={t} /> : null}
        </div>
        {failed ? (
          <p className="error" role="status">
            {t.setupNotKept}
          </p>
        ) : null}
        <footer className="setup-foot">
          {at > 0 ? (
            <Button type="button" className="with-icon" disabled={keeping} onClick={() => void go(at - 1)}>
              <ChevronLeft size={14} aria-hidden />
              {t.onboardingBack}
            </Button>
          ) : null}
          <span className="setup-foot-gap" />
          <Button type="button" className="setup-later" disabled={keeping} onClick={() => void finish()}>
            {t.onboardingLater}
          </Button>
          <Button
            type="button"
            data-variant="solid"
            className="setup-continue"
            disabled={keeping}
            onClick={() => (last ? void finish() : void go(at + 1))}
          >
            {last ? t.onboardingStart : t.onboardingContinue}
          </Button>
        </footer>
      </section>
      <Toggle
        className="setup-sound"
        pressed={!muted}
        aria-label={t.onboardingMusic}
        title={muted ? t.onboardingMusicOn : t.onboardingMusicOff}
        onPressedChange={(on) => {
          music.start();
          setMuted(!on);
        }}
      >
        {muted ? <VolumeX size={18} aria-hidden /> : <Volume2 size={18} aria-hidden />}
      </Toggle>
    </main>
  );
}

/** One line of text a step asks for, large; Return goes on to the next step. */
function SetupText({
  label,
  value,
  onChange,
  onDone,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  onDone: () => void;
}) {
  return (
    <Input
      className="setup-text"
      aria-label={label}
      value={value}
      maxLength={30}
      autoFocus
      onChange={(event) => onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onDone();
      }}
    />
  );
}

/** A step's heading, with its mark, and the one line under it that says what the step is for. */
function StepTitle({ icon: Icon, lead, children }: { icon: LucideIcon; lead?: string; children: ReactNode }) {
  return (
    <header className="step-head">
      <h1 className="step-title">
        <span className="step-icon" aria-hidden>
          <Icon size={18} />
        </span>
        {children}
      </h1>
      {lead ? <p className="setup-lead">{lead}</p> : null}
    </header>
  );
}

/**
 * Opens the settings window at a section from a step. The steps cover the screen above other windows, so they
 * step back first and let the settings window come in front; coming back to the steps covers the screen again.
 */
async function openSettingsFromSetup(section: string): Promise<void> {
  await lowerPanel().catch(() => undefined);
  await openSettingsAt(section);
}

/** How each language looks at a glance, on its tile. */
const GLYPHS: Record<Language, string> = { en: 'Aa', ja: 'あ' };

function LanguageStep({ connection, t }: { connection: Connection; t: Messages }) {
  const language = useLanguage();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <StepTitle icon={Languages} lead={t.onboardingLanguageLead}>
        {t.onboardingLanguageTitle}
      </StepTitle>
      <RadioGroup
        className="choice-grid"
        aria-label={t.onboardingLanguageList}
        value={language}
        onValueChange={async (code) => {
          if (code && code !== language) setFailed(!(await pickLanguage(connection, code as Language)));
        }}
      >
        {(Object.entries(LANGUAGES) as [Language, string][]).map(([code, name]) => (
          <label key={code} className="choice" lang={code}>
            <span className="choice-mark choice-glyph" aria-hidden>
              {GLYPHS[code]}
            </span>
            <strong>{name}</strong>
            <Radio value={code}>
              <RadioIndicator />
            </Radio>
          </label>
        ))}
      </RadioGroup>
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
        <StepTitle icon={Bot} lead={t.onboardingAgentLead}>
          {t.onboardingAgentTitle}
        </StepTitle>
        <p>{t.onboardingAgentOther(setup.harness)}</p>
        <ModelField connection={connection} t={t} label={t.onboardingModel} />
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
      <StepTitle icon={Bot} lead={t.onboardingAgentLead}>
        {t.onboardingAgentTitle}
      </StepTitle>
      <RadioGroup className="choice-grid" aria-label={t.onboardingAgentTitle} value="claude-code">
        <label className="choice">
          <span className="choice-mark choice-claude" aria-hidden>
            <SquareTerminal size={22} />
          </span>
          <strong>Claude Code</strong>
          <Radio value="claude-code">
            <RadioIndicator />
          </Radio>
        </label>
        <label className="choice">
          <span className="choice-mark" aria-hidden>
            <Cpu size={22} />
          </span>
          <strong>Pi</strong>
          <small>{t.comingSoon}</small>
          <Radio value="pi" disabled>
            <RadioIndicator />
          </Radio>
        </label>
      </RadioGroup>
      <div className="agent-connect">
        <span className="agent-state" data-ready={ready ? '' : undefined}>
          {ready === null ? (
            <Loader size={14} className="spin" aria-hidden />
          ) : ready ? (
            <Check size={14} strokeWidth={3} aria-hidden />
          ) : (
            <Unplug size={14} aria-hidden />
          )}
          {state}
        </span>
        <Button
          type="button"
          data-variant={ready ? undefined : 'solid'}
          className="with-icon"
          onClick={() => setDetail(true)}
        >
          <Plug size={14} aria-hidden />
          {t.agentConnectTitle}
        </Button>
      </div>
      <ModelField connection={connection} t={t} label={t.onboardingModel} />
    </>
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
    // Coming back from System Settings looks again, so a switch turned on there shows here (the steps cover the
    // screen again on their own, in Onboarding).
    const back = () => void lookMac();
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
        <StepTitle icon={ShieldCheck} lead={t.onboardingAccessLead}>
          {t.onboardingAccessTitle}
        </StepTitle>
        <Accordion
          className="access-cards"
          value={current ? [current] : []}
          onValueChange={(open) => {
            const next = open[0];
            if (next) setPicked(next);
          }}
        >
          {ACCESS_ORDER.map((kind) => {
            const card = cards[kind];
            const open = kind === current;
            return (
              <AccordionItem key={kind} value={kind} className="access-card" data-done={done[kind] ? '' : undefined}>
                <AccordionHeader>
                  <AccordionTrigger>
                    <span className="access-mark" aria-hidden>
                      <card.icon size={16} />
                    </span>
                    <span className="access-label">{card.label}</span>
                    <span className="access-done" role="img" aria-label={done[kind] ? t.accessDone : t.accessNotYet}>
                      {done[kind] ? <Check size={12} strokeWidth={3} aria-hidden /> : null}
                    </span>
                  </AccordionTrigger>
                </AccordionHeader>
                <AccordionPanel>
                  {card.problem ? <p className="error">{card.problem}</p> : null}
                  {/* The guide on the right is hidden from screen readers; its instruction is read here. */}
                  {open && kind === 'mac' && !done.mac ? <p className="visually-hidden">{t.guideMacHint}</p> : null}
                  {!done[kind] || kind === 'login' ? (
                    <div className="settings-inline">
                      <Button
                        type="button"
                        data-variant={done[kind] ? undefined : 'solid'}
                        onClick={() => void act(kind)}
                      >
                        {card.button}
                      </Button>
                      {kind === 'mac' ? (
                        <Button
                          type="button"
                          aria-label={t.agentRecheck}
                          title={t.agentRecheck}
                          onClick={() => void lookMac()}
                        >
                          <RefreshCw size={14} aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <p className="settings-sub">{t.accessDone}</p>
                  )}
                </AccordionPanel>
              </AccordionItem>
            );
          })}
        </Accordion>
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
              // A fixed row of blurred lines.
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
 * The voice Jarvis speaks with, as the settings window shows it (SettingsVoice.tsx): one voice a row, the picked one
 * ticked, and a line read with each voice as it is picked. How Jarvis hears is set in the settings window.
 */
function VoiceStep({ t }: { t: Messages }) {
  return (
    <>
      <StepTitle icon={AudioLines} lead={t.onboardingVoiceLead}>
        {t.onboardingVoiceTitle}
      </StepTitle>
      <div className="voice-step">
        <SpeakingSection />
      </div>
      <button type="button" className="link with-icon step-link" onClick={() => void openSettingsFromSetup('hearing')}>
        {t.onboardingVoiceOpen}
        <ChevronRight size={14} aria-hidden />
      </button>
    </>
  );
}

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
      <StepTitle icon={Plug} lead={t.onboardingMcpLead}>
        {t.onboardingMcpTitle}
      </StepTitle>
      <div className="mcp-hub" role="img" aria-label={t.onboardingMcpBody}>
        <svg className="mcp-lines" viewBox="0 0 320 180" aria-hidden>
          {HUB.map(([x, y], index) => (
            <line
              // Four fixed spokes.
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
        onClick={() => void openSettingsFromSetup('connectors/mcp')}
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
