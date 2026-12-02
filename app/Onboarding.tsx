// The first start, before the panel: seven short steps that set Jarvis up, each kept by the wrapper as the owner
// clicks (wrapper/setup.ts). 1 the language; 2 the agent (Claude Code, how it signs in, Code Mode); 3 letting it
// use the work folder; 4 the voice; 5 operating the Mac; 6 the other AI tools on the Mac; 7 what Jarvis can do,
// whose "try" buttons send an example to Jarvis. Steps 4 to 6 can be skipped, and the whole setup can be left
// for later; nothing here acts beyond what the owner clicks.
import { Button } from '@ui-sdk/react/button';
import { useCallback, useEffect, useId, useState } from 'react';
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
import {
  type Connection,
  SetupClient,
  type SetupView,
  type ShareClient,
  type ShareResult,
  SignInClient,
  type SignInState,
} from './wrapper.ts';

const STEPS = ['language', 'agent', 'folder', 'voice', 'mac', 'others', 'tour'] as const;
type Step = (typeof STEPS)[number];
/** The steps the owner can skip without anything changing. */
const SKIPPABLE: ReadonlySet<Step> = new Set(['voice', 'mac', 'others']);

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
      <header className="onboarding-head">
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
        {step === 'folder' ? <FolderStep connection={connection} setup={setup} onSetup={setSetup} t={t} /> : null}
        {step === 'voice' ? <VoiceStep t={t} /> : null}
        {step === 'mac' ? <MacStep connection={connection} t={t} /> : null}
        {step === 'others' ? <OthersStep connection={connection} t={t} /> : null}
        {step === 'tour' ? <TourStep t={t} onTry={(text) => void finish(text)} /> : null}
      </section>
      {failed ? (
        <p className="error" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
      <footer className="onboarding-foot">
        {at > 0 ? (
          <Button type="button" data-variant="secondary" onClick={() => setAt(at - 1)}>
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
          <Button type="button" onClick={() => (last ? void finish(null) : setAt(at + 1))}>
            {last ? t.onboardingStart : t.onboardingNext}
          </Button>
        </div>
      </footer>
    </main>
  );
}

function LanguageStep({ connection, t }: { connection: Connection; t: Messages }) {
  const language = useLanguage();
  const id = useId();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <h1>{t.onboardingLanguageTitle}</h1>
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
        <h1>{t.onboardingAgentTitle}</h1>
        <p>{t.onboardingAgentOther(setup.harness)}</p>
      </>
    );
  }

  if (detail) {
    return (
      <>
        <button type="button" className="link" onClick={() => setDetail(false)}>
          {t.onboardingBackToAgents}
        </button>
        <h1>{t.agentConnectTitle}</h1>
        <p>{t.agentConnectBody}</p>
        <AgentAuth connection={connection} setup={setup} onSetup={onSetup} />
      </>
    );
  }

  const ready = setup.auth === 'api-key' ? setup.apiKey.stored : signIn === null ? null : signIn.state === 'signed-in';

  return (
    <>
      <h1>{t.onboardingAgentTitle}</h1>
      <p>{t.onboardingAgentBody}</p>
      <div className="settings-card agent-card" data-picked="">
        <div className="settings-row">
          <strong>Claude Code</strong>
          <span className="pill" data-ok={ready ? '' : undefined}>
            {ready === null
              ? t.agentChecking
              : ready
                ? setup.auth === 'api-key'
                  ? t.agentApiKeyKept
                  : t.agentSignedIn
                : t.agentNotConnected}
          </span>
        </div>
        <Button type="button" data-variant={ready ? 'secondary' : undefined} onClick={() => setDetail(true)}>
          {t.agentConnectTitle}
        </Button>
        <CodeModeSwitch connection={connection} setup={setup} onSetup={onSetup} t={t} />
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

/** Code Mode, on or off. On, its own first-run question is answered yes, since this switch is the owner's yes. */
export function CodeModeSwitch({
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
  const [failed, setFailed] = useState(false);
  return (
    <label className="switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={setup.codeMode}
        checked={setup.codeMode}
        onChange={async (event) => {
          const answer = await new SetupClient(connection)
            .change({ codeMode: event.currentTarget.checked })
            .catch(() => ({ status: 0 }));
          if ('codeMode' in answer) onSetup(answer);
          setFailed(!('codeMode' in answer));
        }}
      />
      <span>
        <strong>{t.codeModeTitle}</strong>
        <span className="settings-sub">{failed ? t.setupNotKept : t.codeModeAbout}</span>
      </span>
    </label>
  );
}

/** Lets Claude Code use the work folder now, so its own trust question is answered yes when it first starts. */
export function FolderTrust({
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
  const [failed, setFailed] = useState(false);
  return (
    <>
      <p className="settings-where">
        <code>{setup.workDir}</code>
      </p>
      <label className="switch">
        <input
          type="checkbox"
          checked={setup.folderTrusted}
          onChange={async (event) => {
            const answer = await new SetupClient(connection)
              .change({ folderTrusted: event.currentTarget.checked })
              .catch(() => ({ status: 0 }));
            if ('folderTrusted' in answer) onSetup(answer);
            setFailed(!('folderTrusted' in answer));
          }}
        />
        <span>
          <strong>{t.folderTrustLabel}</strong>
          <span className="settings-sub">{failed ? t.setupNotKept : t.folderTrustAbout}</span>
        </span>
      </label>
    </>
  );
}

function FolderStep(props: {
  connection: Connection;
  setup: SetupView;
  onSetup: (setup: SetupView) => void;
  t: Messages;
}) {
  return (
    <>
      <h1>{props.t.onboardingFolderTitle}</h1>
      <p>{props.t.onboardingFolderBody}</p>
      <FolderTrust {...props} />
    </>
  );
}

/** The voice's choices live in the settings window, whose native side is the only one allowed to change them. */
function VoiceStep({ t }: { t: Messages }) {
  return (
    <>
      <h1>{t.onboardingVoiceTitle}</h1>
      <p>{t.onboardingVoiceBody}</p>
      <Button type="button" onClick={() => void openSettingsAt('voice')}>
        {t.onboardingVoiceOpen}
      </Button>
      <p className="settings-sub">{t.onboardingVoiceLater}</p>
    </>
  );
}

function MacStep({ connection, t }: { connection: Connection; t: Messages }) {
  const [state, setState] = useState<'granted' | 'missing' | 'unknown' | null>(null);
  const [guideFailed, setGuideFailed] = useState(false);
  const client = new SetupClient(connection);
  const look = useCallback(async () => {
    setState(null);
    setState(await new SetupClient(connection).accessibility().catch(() => 'unknown' as const));
  }, [connection]);

  useEffect(() => {
    void look();
  }, [look]);

  return (
    <>
      <h1>{t.onboardingMacTitle}</h1>
      <p>{t.onboardingMacBody}</p>
      <div className="settings-row">
        <span className="pill" data-ok={state === 'granted' ? '' : undefined} role="status">
          {state === null
            ? t.agentChecking
            : state === 'granted'
              ? t.macGranted
              : state === 'missing'
                ? t.macMissing
                : t.macUnknown}
        </span>
        <Button type="button" data-variant="secondary" onClick={() => void look()}>
          {t.agentRecheck}
        </Button>
      </div>
      {state !== 'granted' ? (
        <Button
          type="button"
          onClick={async () => {
            setGuideFailed(false);
            setGuideFailed(!(await client.guideAccessibility().catch(() => false)));
          }}
        >
          {t.macOpenSettings}
        </Button>
      ) : null}
      {guideFailed ? (
        <p className="settings-note settings-note-failed" role="status">
          {t.macGuideFailed}
        </p>
      ) : null}
    </>
  );
}

function OthersStep({ connection, t }: { connection: Connection; t: Messages }) {
  return (
    <>
      <h1>{t.onboardingOthersTitle}</h1>
      <p>{t.onboardingOthersBody}</p>
      <ShareServers connection={connection} t={t} />
    </>
  );
}

/**
 * Adds a server the owner added to Jarvis to the other AI tools they tick, on their click only (the first-run
 * steps and the settings window's Agent section). Nothing is ticked at first, and an entry already there is kept.
 */
export function ShareServers({
  connection,
  t,
  refresh = 0,
}: {
  connection: Connection;
  t: Messages;
  /** Changes each time the list should be read again (the settings window shown anew). */
  refresh?: number;
}) {
  const [list, setList] = useState<{ clients: ShareClient[]; servers: { name: string; command: string }[] } | null>(
    null,
  );
  const [server, setServer] = useState('');
  // Off until the owner ticks a tool: nothing is added to another tool by default.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Each answer belongs to the server it was for, so another server never shows it.
  const [results, setResults] = useState<{ server: string; answers: Record<string, ShareResult> | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = results?.server === server ? results.answers : null;
  const id = useId();

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again each time the window is shown
  useEffect(() => {
    let current = true;
    new SetupClient(connection).shareList().then(
      (found) => {
        if (!current) return;
        setList(found);
        // The server picked stays picked while it is still there.
        setServer((was) => (found.servers.some((each) => each.name === was) ? was : (found.servers[0]?.name ?? '')));
      },
      () => {
        if (current) setList({ clients: [], servers: [] });
      },
    );
    return () => {
      current = false;
    };
  }, [connection, refresh]);

  const found = list?.clients.filter((client) => client.found) ?? [];

  return (
    <>
      {list === null ? (
        <p className="settings-empty">{t.agentChecking}</p>
      ) : list.servers.length === 0 ? (
        <p className="settings-note">{t.othersNoServers}</p>
      ) : found.length === 0 ? (
        <p className="settings-note">{t.othersNoTools}</p>
      ) : (
        <>
          <div className="settings-field">
            <label htmlFor={id}>{t.othersServer}</label>
            <select id={id} value={server} onChange={(event) => setServer(event.currentTarget.value)}>
              {list.servers.map((each) => (
                <option key={each.name} value={each.name}>
                  {each.name} ({each.command})
                </option>
              ))}
            </select>
          </div>
          <ul className="settings-list">
            {found.map((client) => (
              <li key={client.id}>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={picked.has(client.id)}
                    onChange={(event) => {
                      const next = new Set(picked);
                      if (event.currentTarget.checked) next.add(client.id);
                      else next.delete(client.id);
                      setPicked(next);
                    }}
                  />
                  <span>
                    <strong>{client.name}</strong>
                    <span className="settings-sub settings-where">
                      {shown?.[client.id] ? t.othersResult(shown[client.id] as ShareResult) : client.where}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Button
            type="button"
            disabled={busy || picked.size === 0 || !server}
            onClick={async () => {
              setBusy(true);
              const asked = server;
              try {
                const answers = await new SetupClient(connection).share(asked, [...picked]).catch(() => null);
                setResults({ server: asked, answers });
              } finally {
                setBusy(false);
              }
            }}
          >
            {t.othersAdd(picked.size)}
          </Button>
          {results?.server === server && results.answers === null ? (
            <p className="settings-note settings-note-failed" role="status">
              {t.othersFailed}
            </p>
          ) : null}
        </>
      )}
    </>
  );
}

function TourStep({ t, onTry }: { t: Messages; onTry: (text: string) => void }) {
  const cards = [
    { title: t.tourTalkTitle, body: t.tourTalkBody, example: t.tourTalkExample },
    { title: t.tourShowTitle, body: t.tourShowBody, example: t.tourShowExample },
    { title: t.tourDoTitle, body: t.tourDoBody, example: t.tourDoExample },
  ];
  return (
    <>
      <h1>{t.onboardingTourTitle}</h1>
      <ul className="settings-list">
        {cards.map((card) => (
          <li key={card.title} className="settings-card">
            <strong>{card.title}</strong>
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
