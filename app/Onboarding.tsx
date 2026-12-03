// The first start, before the panel: six short steps that set Jarvis up, each kept as the owner clicks.
// 1 the language; 2 the agent (Claude Code, how it signs in) and the model it starts with; 3 the macOS permissions
// Jarvis uses (the microphone, the folders macOS guards, Accessibility), asked for here together so none comes up
// later in the middle of a task; 4 the voice; 5 what connecting an MCP server adds; 6 what Jarvis can do, whose
// "try" buttons send an example to Jarvis. Steps 3 and 4 can be skipped, and the whole setup can be left for
// later; nothing here acts beyond what the owner clicks.
import { Button } from '@ui-sdk/react/button';
import {
  Accessibility,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  Cpu,
  ExternalLink,
  Eye,
  FolderOpen,
  Hand,
  Languages,
  type LucideIcon,
  MessageSquare,
  Mic,
  Plug,
  RefreshCw,
  Rocket,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
  Volume2,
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
import { CONVERSATION } from './use-conversation.ts';
import {
  type Connection,
  type FolderAccess,
  type Models,
  SetupClient,
  type SetupView,
  SignInClient,
  type SignInState,
  WrapperClient,
} from './wrapper.ts';

const STEPS = ['language', 'agent', 'access', 'voice', 'mcp', 'tour'] as const;
type Step = (typeof STEPS)[number];
/** The steps the owner can skip without anything changing. */
const SKIPPABLE: ReadonlySet<Step> = new Set(['access', 'voice']);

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

  return (
    <main className="panel onboarding">
      <header className="onboarding-head" data-tauri-drag-region>
        <span>{t.onboardingStep(at + 1, STEPS.length)}</span>
        <button type="button" className="link" onClick={() => void finish(null)}>
          {t.onboardingLater}
        </button>
      </header>
      <ol className="onboarding-dots" aria-hidden>
        {STEPS.map((each, index) => (
          <li key={each} data-done={index < at ? '' : undefined} data-here={index === at ? '' : undefined} />
        ))}
      </ol>
      <section className="onboarding-body" aria-live="polite">
        {step === 'language' ? <LanguageStep connection={connection} t={t} /> : null}
        {step === 'agent' ? <AgentStep connection={connection} setup={setup} onSetup={setSetup} t={t} /> : null}
        {step === 'access' ? <AccessStep connection={connection} t={t} /> : null}
        {step === 'voice' ? <VoiceStep t={t} /> : null}
        {step === 'mcp' ? <McpStep t={t} /> : null}
        {step === 'tour' ? <TourStep t={t} onTry={(text) => void finish(text)} /> : null}
      </section>
      {failed ? (
        <p className="error" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
      <footer className="onboarding-foot">
        {at > 0 ? (
          <Button type="button" data-variant="secondary" className="with-icon" onClick={() => setAt(at - 1)}>
            <ChevronLeft size={15} aria-hidden />
            {t.onboardingBack}
          </Button>
        ) : (
          <span />
        )}
        <div className="settings-inline">
          {SKIPPABLE.has(step) ? (
            <Button type="button" data-variant="secondary" onClick={() => setAt(at + 1)}>
              {t.onboardingSkip}
            </Button>
          ) : null}
          <Button type="button" className="with-icon" onClick={() => (last ? void finish(null) : setAt(at + 1))}>
            {last ? t.onboardingStart : t.onboardingNext}
            {last ? <Rocket size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
          </Button>
        </div>
      </footer>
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
  const id = useId();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <StepTitle icon={Languages}>{t.onboardingLanguageTitle}</StepTitle>
      <p>{t.onboardingLanguageBody}</p>
      <div className="settings-field">
        <label htmlFor={id}>{t.language}</label>
        <select
          id={id}
          value={language}
          onChange={async (event) => {
            setFailed(!(await pickLanguage(connection, event.currentTarget.value as Language)));
          }}
        >
          {(Object.entries(LANGUAGES) as [Language, string][]).map(([code, name]) => (
            <option key={code} value={code} lang={code}>
              {name}
            </option>
          ))}
        </select>
      </div>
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

/**
 * The macOS permissions Jarvis uses, asked for here, together, so none comes up in the middle of a task later:
 * the microphone (the panel's voice), the folders macOS guards (Claude Code's work in them), and Accessibility
 * (operating apps). macOS lets no app switch Accessibility on for itself, so that one is the owner's switch in
 * System Settings, which this step opens.
 */
function AccessStep({ connection, t }: { connection: Connection; t: Messages }) {
  const setup = useMemo(() => new SetupClient(connection), [connection]);
  const [mic, setMic] = useState<MicState | null>(null);
  const [folders, setFolders] = useState<FolderAccess | 'unknown' | null>(null);
  const [mac, setMac] = useState<'granted' | 'missing' | 'unknown' | null>(null);
  const [guideFailed, setGuideFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const lookMac = useCallback(async () => {
    setMac(null);
    setMac(await setup.accessibility().catch(() => 'unknown' as const));
  }, [setup]);

  useEffect(() => {
    void micState().then(setMic);
    void lookMac();
    // Coming back from System Settings looks again, so a switch turned on there shows here.
    const back = () => void lookMac();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [lookMac]);

  const askFolders = async () => setFolders((await setup.folders().catch(() => null)) ?? 'unknown');
  const guide = async () => {
    setGuideFailed(false);
    setGuideFailed(!(await setup.guideAccessibility().catch(() => false)));
  };

  const all = async () => {
    setBusy(true);
    try {
      if (mic !== 'granted') setMic(await askMic());
      await askFolders();
      if (mac !== 'granted') await guide();
    } finally {
      setBusy(false);
    }
  };

  const folderNames = { desktop: t.folderDesktop, documents: t.folderDocuments, downloads: t.folderDownloads };
  const refused =
    folders && folders !== 'unknown'
      ? (Object.keys(folderNames) as (keyof typeof folderNames)[]).filter((key) => folders[key] === 'denied')
      : [];

  return (
    <>
      <StepTitle icon={ShieldCheck}>{t.onboardingAccessTitle}</StepTitle>
      <p>{t.onboardingAccessBody}</p>
      <Button type="button" className="with-icon" disabled={busy} onClick={() => void all()}>
        <ShieldCheck size={15} aria-hidden />
        {t.accessAll}
      </Button>
      <ul className="access-list">
        <AccessRow
          icon={Mic}
          title={t.accessMicTitle}
          about={mic === 'denied' ? t.micNotAllowed : t.accessMicAbout}
          state={mic === null ? null : mic === 'granted' ? 'on' : mic === 'denied' ? 'refused' : 'off'}
          t={t}
          action={
            mic !== 'granted' && mic !== 'denied' ? (
              <Button type="button" data-variant="secondary" onClick={async () => setMic(await askMic())}>
                {t.accessAllow}
              </Button>
            ) : null
          }
        />
        <AccessRow
          icon={FolderOpen}
          title={t.accessFoldersTitle}
          about={
            folders === 'unknown'
              ? t.accessFoldersUnknown
              : refused.length > 0
                ? t.accessFoldersRefused(refused.map((key) => folderNames[key]))
                : t.accessFoldersAbout
          }
          state={folders === null ? 'off' : folders === 'unknown' ? 'unknown' : refused.length > 0 ? 'refused' : 'on'}
          t={t}
          action={
            folders === null || folders === 'unknown' ? (
              <Button type="button" data-variant="secondary" onClick={() => void askFolders()}>
                {t.accessAllow}
              </Button>
            ) : null
          }
        />
        <AccessRow
          icon={Accessibility}
          title={t.accessMacTitle}
          about={guideFailed ? t.macGuideFailed : t.accessMacAbout}
          state={mac === null ? null : mac === 'granted' ? 'on' : mac === 'missing' ? 'off' : 'unknown'}
          t={t}
          action={
            <span className="settings-inline">
              <Button type="button" data-variant="secondary" className="with-icon" onClick={() => void guide()}>
                <ExternalLink size={13} aria-hidden />
                {t.accessOpen}
              </Button>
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
            </span>
          }
        />
      </ul>
    </>
  );
}

/** One permission: its mark, its name and state (or the button that asks for it), and what it is for. */
function AccessRow({
  icon: Icon,
  title,
  about,
  state,
  action,
  t,
}: {
  icon: LucideIcon;
  title: string;
  about: string;
  /** null while it is being looked at. */
  state: 'on' | 'off' | 'refused' | 'unknown' | null;
  /** What to press while it is not on; the state shows in its place otherwise. */
  action: ReactNode;
  t: Messages;
}) {
  const pill = (
    <span className="pill with-icon" data-ok={state === 'on' ? '' : undefined} role="status">
      {state === 'on' ? <Check size={12} aria-hidden /> : null}
      {state === null
        ? t.agentChecking
        : state === 'on'
          ? t.accessOn
          : state === 'refused'
            ? t.accessRefused
            : state === 'off'
              ? t.accessOff
              : t.macUnknown}
    </span>
  );
  return (
    <li className="access-row">
      <span className="access-icon" aria-hidden>
        <Icon size={16} />
      </span>
      <strong>{title}</strong>
      <span className="access-side">{state !== 'on' && state !== null && action ? action : pill}</span>
      <span className="settings-sub access-about">{about}</span>
    </li>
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
