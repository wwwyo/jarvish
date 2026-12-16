import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { type FormEvent, useEffect, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { openLink, type SignInClient, type SignInState } from './wrapper.ts';

const POLL_MS = 2_000;

export function SignIn({
  client,
  state,
  onState,
}: {
  client: SignInClient;
  state: SignInState;
  onState: (state: SignInState) => void;
}) {
  const t = useMessages();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (state.state !== 'waiting') return;
    let current = true;
    const timer = setInterval(() => {
      client.status().then(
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
  }, [client, state.state, onState]);

  const url = state.state === 'waiting' ? state.url : null;

  const start = async () => {
    setError(null);
    try {
      onState(await client.start());
    } catch {
      setError(t.signInUnreachable);
    }
  };

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    setCodeError(null);
    if (await client.code(code).catch(() => false)) setCode('');
    else setCodeError(t.signInCodeFailed);
  };

  return (
    <main className="setup-screen">
      <div className="setup-world" data-tauri-drag-region aria-hidden />
      <section className="setup-card glass sign-in-body">
        <h1>{t.signInTitle}</h1>
        <p>{t.signInBody}</p>
        {state.state === 'not-installed' ? (
          <p className="error">{t.signInNotInstalled}</p>
        ) : state.state === 'waiting' ? (
          <>
            <p>{t.signInWaiting}</p>
            {url ? (
              <Button type="button" onClick={() => openLink(url)}>
                {t.signInOpenPage}
              </Button>
            ) : (
              <p className="sign-in-hint">{t.signInOpening}</p>
            )}
            <form className="sign-in-code" onSubmit={sendCode}>
              <p className="sign-in-hint">{t.signInCodeHint}</p>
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
              {codeError ? <p className="error">{codeError}</p> : null}
            </form>
          </>
        ) : (
          <>
            {state.state === 'failed' ? <p className="error">{state.message}</p> : null}
            <Button type="button" onClick={start}>
              {t.signInStart}
            </Button>
          </>
        )}
        {error ? <p className="error">{error}</p> : null}
      </section>
    </main>
  );
}
