// The first start: Jarvis thinks with Claude Code on the owner's own Claude subscription. When Claude Code is not
// signed in yet, this screen signs it in (the browser opens Claude's sign-in page) before the panel is shown, so
// the owner never needs a terminal. An owner already signed in to their own Claude Code never sees it.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { type FormEvent, useEffect, useState } from 'react';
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
      setError('Jarvis につながりませんでした。少し待ってもう一度押してください。');
    }
  };

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    setCodeError(null);
    if (await client.code(code).catch(() => false)) setCode('');
    else setCodeError('コードを受け取れませんでした。ブラウザに出たコードをそのまま貼ってください。');
  };

  return (
    <main className="panel sign-in">
      <header className="panel-header">
        <span>Jarvis</span>
      </header>
      <section className="sign-in-body">
        <h1>はじめに Claude にサインイン</h1>
        <p>
          Jarvis はあなたの Claude のサブスクリプションで考えます。いつもの Claude Code
          と同じサインインで、一度だけです。
        </p>
        {state.state === 'not-installed' ? (
          <p className="error">Claude Code が見つかりません。Claude Code を入れてから、Jarvis を開き直してください。</p>
        ) : state.state === 'waiting' ? (
          <>
            <p>ブラウザで Claude にサインインして、許可してください。終わるとこの画面は自動で進みます。</p>
            {url ? (
              <Button type="button" onClick={() => openLink(url)}>
                サインインのページを開く
              </Button>
            ) : (
              <p className="sign-in-hint">サインインのページを開いています…</p>
            )}
            <form className="sign-in-code" onSubmit={sendCode}>
              <p className="sign-in-hint">ブラウザにコードが表示されたときだけ、ここに貼ってください。</p>
              <Input
                aria-label="ブラウザに表示されたコード"
                placeholder="コード"
                value={code}
                onValueChange={setCode}
                autoComplete="off"
                spellCheck={false}
              />
              <Button type="submit" disabled={!code.trim()}>
                送る
              </Button>
              {codeError ? <p className="error">{codeError}</p> : null}
            </form>
          </>
        ) : (
          <>
            {state.state === 'failed' ? <p className="error">{state.message}</p> : null}
            <Button type="button" onClick={start}>
              Claude にサインイン
            </Button>
          </>
        )}
        {error ? <p className="error">{error}</p> : null}
      </section>
    </main>
  );
}
