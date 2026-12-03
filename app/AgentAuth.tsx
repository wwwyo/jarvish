// How Jarvis's Claude Code signs in, shown in the first-run steps (「アカウントを接続」) and in the settings window's
// Agent section. The default is the owner's own Claude Code login (their subscription), signed in here with the
// browser when it is not yet. The owner can instead keep an Anthropic API key, which the wrapper puts in the
// macOS Keychain: the page sends it once and never sees it again (the field empties, and only "kept" comes back).
// Bedrock, Vertex AI and Foundry are listed as coming later.
import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { type FormEvent, useCallback, useEffect, useState } from 'react';

import { type Messages, useMessages } from './i18n/index.ts';
import { type Connection, openLink, SetupClient, type SetupView, SignInClient, type SignInState } from './wrapper.ts';

/** Where the owner makes an API key (the app opens only Claude's and Anthropic's own hosts). */
const API_KEYS_PAGE = 'https://console.anthropic.com/settings/keys';
/** How often the sign-in is looked at again while the browser sign-in waits. */
const POLL_MS = 2_000;

type Method = SetupView['auth'];

export function AgentAuth({
  connection,
  setup,
  onSetup,
}: {
  connection: Connection;
  setup: SetupView;
  onSetup: (setup: SetupView) => void;
}) {
  const t = useMessages();
  const [signIn, setSignIn] = useState<SignInState | null>(null);
  const [checking, setChecking] = useState(false);
  // The radio the owner is on: the API key can be chosen before one is kept, to show its field.
  const [method, setMethod] = useState<Method>(setup.auth);
  const [note, setNote] = useState<string | null>(null);
  // While one change is on its way, no other pick is taken, so the method kept is always the last one picked.
  const [changing, setChanging] = useState(false);
  const client = new SetupClient(connection);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      setSignIn(await new SignInClient(connection).status());
    } catch {
      setSignIn({ state: 'failed', message: t.signInUnreachable });
    } finally {
      setChecking(false);
    }
  }, [connection, t]);

  useEffect(() => {
    void check();
  }, [check]);

  useEffect(() => setMethod(setup.auth), [setup.auth]);

  const pick = async (next: Method) => {
    setMethod(next);
    setNote(null);
    // The API key is kept only once there is one; until then the radio only shows its field.
    if (next === 'api-key' && !setup.apiKey.stored) return;
    if (next === setup.auth) return;
    setChanging(true);
    try {
      const answer = await client.change({ auth: next }).catch(() => ({ status: 0 }));
      if ('auth' in answer) onSetup(answer);
      else {
        setMethod(setup.auth);
        setNote(t.setupNotKept);
      }
    } finally {
      setChanging(false);
    }
  };

  return (
    <div className="agent-auth">
      <div className="settings-row">
        <StatusPill t={t} setup={setup} signIn={signIn} />
        <Button type="button" data-variant="secondary" disabled={checking} onClick={() => void check()}>
          {t.agentRecheck}
        </Button>
      </div>

      {setup.auth === 'subscription' && signIn && signIn.state !== 'signed-in' ? (
        <SignInFlow t={t} connection={connection} state={signIn} onState={setSignIn} />
      ) : null}

      <Field className="agent-methods">
        <FieldLabel>{t.agentMethod}</FieldLabel>
        <RadioGroup
          value={method}
          disabled={changing}
          onValueChange={(next) => {
            if (next === 'subscription' || next === 'api-key') void pick(next);
          }}
        >
          <label className="agent-method">
            <Radio value="subscription">
              <RadioIndicator />
            </Radio>
            <span>
              <strong>{t.agentMethodLogin}</strong>
              <span className="settings-sub">{t.agentMethodLoginAbout}</span>
            </span>
          </label>
          <label className="agent-method">
            <Radio value="api-key" disabled={!setup.apiKey.available}>
              <RadioIndicator />
            </Radio>
            <span>
              <strong>{t.agentMethodApiKey}</strong>
              {/* Said before the owner picks it: a key is billed for what it uses, apart from the subscription. */}
              <span className="settings-sub">
                {setup.apiKey.available ? t.agentApiKeyBilling : t.agentApiKeyNoKeychain}
              </span>
            </span>
          </label>
          {method === 'api-key' && setup.apiKey.available ? (
            <ApiKeyField t={t} client={client} setup={setup} onSetup={onSetup} onBusy={setChanging} />
          ) : null}
          {(['Amazon Bedrock', 'Google Vertex AI', 'Microsoft Foundry'] as const).map((provider) => (
            <label key={provider} className="agent-method" aria-disabled="true">
              <Radio value={provider} disabled>
                <RadioIndicator />
              </Radio>
              <span>
                <strong>{provider}</strong>
                <span className="settings-sub">{t.comingSoon}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </Field>
      {note ? (
        <p className="settings-note settings-note-failed" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

function StatusPill({ t, setup, signIn }: { t: Messages; setup: SetupView; signIn: SignInState | null }) {
  let text: string;
  let ok = false;
  if (setup.auth === 'api-key') {
    ok = setup.apiKey.stored;
    text = ok ? t.agentApiKeyKept : t.agentApiKeyMissing;
  } else if (!signIn) {
    text = t.agentChecking;
  } else if (signIn.state === 'signed-in') {
    ok = true;
    text = t.agentSignedIn;
  } else if (signIn.state === 'not-installed') {
    text = t.agentNotInstalled;
  } else if (signIn.state === 'waiting') {
    text = t.agentWaiting;
  } else {
    text = t.agentSignedOut;
  }
  return (
    <span className="pill" data-ok={ok ? '' : undefined} role="status">
      {text}
    </span>
  );
}

/** Signs Claude Code in with the browser, as the first-start screen does (SignIn.tsx). */
function SignInFlow({
  t,
  connection,
  state,
  onState,
}: {
  t: Messages;
  connection: Connection;
  state: SignInState;
  onState: (state: SignInState) => void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (state.state !== 'waiting') return;
    let current = true;
    const timer = setInterval(() => {
      new SignInClient(connection).status().then(
        (next) => {
          if (current) onState(next ?? { state: 'signed-in' });
        },
        () => {},
      );
    }, POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [connection, state.state, onState]);

  if (state.state === 'not-installed') return <p className="settings-note">{t.signInNotInstalled}</p>;

  if (state.state !== 'waiting') {
    return (
      <div className="settings-inline">
        {state.state === 'failed' ? <p className="error">{state.message}</p> : null}
        <Button
          type="button"
          onClick={async () => {
            setError(null);
            try {
              onState(await new SignInClient(connection).start());
            } catch {
              setError(t.signInUnreachable);
            }
          }}
        >
          {t.agentLogIn}
        </Button>
        {error ? <p className="error">{error}</p> : null}
      </div>
    );
  }

  const send = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (await new SignInClient(connection).code(code).catch(() => false)) setCode('');
    else setError(t.signInCodeFailed);
  };

  return (
    <form className="sign-in-code" onSubmit={send}>
      {state.url ? (
        <Button type="button" data-variant="secondary" onClick={() => void openLink(state.url as string)}>
          {t.signInOpenPage}
        </Button>
      ) : (
        <p className="sign-in-hint">{t.signInOpening}</p>
      )}
      <p className="sign-in-hint">{t.signInCodeHint}</p>
      <div className="settings-inline">
        <Input
          aria-label={t.signInCodeLabel}
          placeholder={t.signInCodePlaceholder}
          value={code}
          onValueChange={setCode}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="submit" disabled={!code.trim()}>
          {t.signInCodeSend}
        </Button>
      </div>
      {error ? <p className="error">{error}</p> : null}
    </form>
  );
}

/**
 * The key's field. What is typed goes to the wrapper once, on Save, and the field is emptied whatever comes back;
 * the page keeps no copy, and what it shows afterwards is only whether a key is kept.
 */
function ApiKeyField({
  t,
  client,
  setup,
  onSetup,
  onBusy,
}: {
  t: Messages;
  client: SetupClient;
  setup: SetupView;
  onSetup: (setup: SetupView) => void;
  /** Holds the method picks while a key is saved and picked, or removed, so no pick in between is undone. */
  onBusy: (busy: boolean) => void;
}) {
  const [key, setKey] = useState('');
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusyHere] = useState(false);
  const setBusy = (next: boolean) => {
    setBusyHere(next);
    onBusy(next);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const typed = key;
    setKey('');
    setBusy(true);
    setNote(null);
    try {
      const kept = await client.saveKey(typed).catch(() => ({ status: 0 }));
      if (!('auth' in kept)) {
        setNote({ text: t.agentApiKeyNotKept, failed: true });
        return;
      }
      // Keeping a key is picking it: the owner chose the API key and saved one.
      const picked = await client.change({ auth: 'api-key' }).catch(() => ({ status: 0 }));
      if ('auth' in picked) {
        onSetup(picked);
        setNote({ text: t.agentApiKeySaved, failed: false });
      } else {
        onSetup(kept);
        setNote({ text: t.agentApiKeyNotPicked, failed: true });
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setNote(null);
    try {
      const answer = await client.removeKey().catch(() => ({ status: 0 }));
      if ('auth' in answer) onSetup(answer);
      else setNote({ text: t.setupNotKept, failed: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="settings-form agent-key" onSubmit={save}>
      {setup.apiKey.stored ? (
        <div className="settings-row">
          <span className="settings-note">{t.agentApiKeyKept}</span>
          <Button type="button" data-variant="secondary" disabled={busy} onClick={() => void remove()}>
            {t.agentApiKeyRemove}
          </Button>
        </div>
      ) : null}
      <div className="settings-inline">
        <Input
          type="password"
          aria-label={t.agentApiKeyLabel}
          placeholder={setup.apiKey.stored ? t.agentApiKeyReplace : 'sk-ant-…'}
          value={key}
          onValueChange={setKey}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="submit" disabled={busy || !key.trim()}>
          {t.agentApiKeySave}
        </Button>
      </div>
      <p className="settings-sub">
        {t.agentApiKeyWhere}{' '}
        <button type="button" className="link" onClick={() => void openLink(API_KEYS_PAGE)}>
          {t.agentApiKeyGet}
        </button>
      </p>
      {note ? (
        <p className={`settings-note${note.failed ? ' settings-note-failed' : ''}`} role="status">
          {note.text}
        </p>
      ) : null}
    </form>
  );
}
