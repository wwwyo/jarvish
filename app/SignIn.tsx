// The first start: Jarvis thinks with Claude Code on the owner's own Claude subscription. When Claude Code is not
// signed in yet, this screen signs it in (the browser opens Claude's sign-in page) before the panel is shown, so
// the owner never needs a terminal. An owner already signed in to their own Claude Code never sees it.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { type FormEvent, useEffect, useState } from 'react';
import { useMessages } from './i18n/index.ts';
import { openLink, type SignInClient, type SignInState } from './wrapper.ts';

/** How often the screen looks again while the sign-in waits for the browser. */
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

  // While the browser sign-in runs, look again until it ends.
  useEffect(() => {
    if (state.state !== 'waiting') return;
    // An answer that comes back after this wait ended (a new sign-in started) is old news.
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

  // Claude Code opens the sign-in page in the browser itself; the button is for when it did not.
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
    <main className="panel sign-in">
      <header className="panel-header" data-tauri-drag-region>
        <span>Jarvis</span>
      </header>
      <section className="sign-in-body">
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
