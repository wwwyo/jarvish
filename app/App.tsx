// The Jarvis panel: the conversation, the questions Jarvis waits on, what it is doing, and what it shows.
// Everything Claude Code's hooks raise (a permission, its own question, a block, an error, a sign-in) is
// drawn here from ready-made parts at once; no AI is called to draw them.
import { Button } from '@ui-sdk/react/button';
import { Textarea } from '@ui-sdk/react/textarea';
import { type FormEvent, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { AskCard } from './AskCard.tsx';
import { Blocks } from './Blocks.tsx';
import { type ConversationState, EMPTY, fold, type Item } from './conversation.ts';
import { NoticeCard } from './NoticeCard.tsx';
import { SignIn } from './SignIn.tsx';
import { Visual } from './Visual.tsx';
import { VisualBridge } from './visual-bridge.ts';
import { connect, SignInClient, type SignInState, type StoredEvent, WrapperClient } from './wrapper.ts';

// One conversation, shared with the voice. ?c=<id> opens another.
const CONVERSATION = new URLSearchParams(location.search).get('c') || 'main';
/** How many times the app asks whether Claude Code is signed in before it goes on without knowing. */
const SIGN_IN_CHECKS = 5;

type Action = { type: 'event'; event: StoredEvent } | { type: 'reset' };

function reducer(state: ConversationState, action: Action): ConversationState {
  return action.type === 'reset' ? EMPTY : fold(state, action.event);
}

export function App() {
  const [client, setClient] = useState<WrapperClient | null>(null);
  const [bridge, setBridge] = useState<VisualBridge | null>(null);
  // Whether Claude Code still needs signing in (the first start); null once there is nothing to do.
  const [signIn, setSignIn] = useState<{ client: SignInClient; state: SignInState } | null>(null);
  const [state, dispatch] = useReducer(reducer, EMPTY);
  const [input, setInput] = useState('');
  // A send whose answer never came back. Sent again with the same key, so it never makes a second turn.
  const [unsent, setUnsent] = useState<{ text: string; key: string } | null>(null);
  const [retry, setRetry] = useState<string | null>(null);
  const bottom = useRef<HTMLLIElement>(null);
  const onSignInState = useCallback(
    (next: SignInState) =>
      setSignIn((now) => (now && next.state !== 'signed-in' ? { client: now.client, state: next } : null)),
    [],
  );

  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    (async () => {
      // The app starts the wrapper; its token file appears once it is up.
      while (!stopped) {
        const connection = await connect();
        if (stopped) return;
        if (connection) {
          const it = new WrapperClient(connection, CONVERSATION);
          const visuals = new VisualBridge(it);
          const signing = new SignInClient(connection);
          // Not knowing (an error) shows the panel: a sign-in Claude Code still needs is said there too.
          void (async () => {
            // The wrapper may still be starting: look again a few times before giving up on knowing.
            for (let attempt = 0; attempt < SIGN_IN_CHECKS && !stopped; attempt++) {
              try {
                const state = await signing.status();
                if (!stopped && state && state.state !== 'signed-in') setSignIn({ client: signing, state });
                return;
              } catch {
                await new Promise((resolve) => setTimeout(resolve, 2_000));
              }
            }
          })();
          setClient(it);
          setBridge(visuals);
          dispatch({ type: 'reset' });
          await it.follow(
            0,
            (event) => dispatch({ type: 'event', event }),
            controller.signal,
            (event) => void visuals.handle(event),
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    })();
    return () => {
      stopped = true;
      controller.abort();
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when something new arrives
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [state.items.length, state.asks.length]);

  const deliver = async (pending: { text: string; key: string }) => {
    if (!client) return;
    setUnsent(pending);
    try {
      const result = await client.send(pending.text, pending.key);
      setUnsent(null);
      setRetry('retry' in result ? result.message : null);
    } catch {
      // It may or may not have arrived: keep the words and the key to send again.
    }
  };

  const send = async (text: string) => {
    const message = text.trim();
    if (message) await deliver({ text: message, key: crypto.randomUUID() });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = input;
    setInput('');
    await send(text);
  };

  const busy = state.turnId !== null;
  const ask = state.asks.at(-1);

  if (signIn) {
    return <SignIn client={signIn.client} state={signIn.state} onState={onSignInState} />;
  }

  return (
    <main className="panel">
      <header className="panel-header">
        <span>Jarvis</span>
        <Status connected={client !== null} busy={busy} tools={state.tools} waiting={ask !== undefined} />
      </header>
      <ol className="items" aria-live="polite">
        {state.items.map((item) => (
          <ItemView key={item.id} item={item} onChoose={send} bridge={bridge} />
        ))}
        <li ref={bottom} aria-hidden />
      </ol>
      {ask && client ? (
        <AskCard key={ask.askId} ask={ask} onAnswer={(choice) => client.answer(ask.askId, choice)} />
      ) : null}
      {unsent && !busy ? (
        <div className="error">
          <p>送れたか確かめられませんでした。</p>
          <Button type="button" onClick={() => deliver(unsent)}>
            送り直す
          </Button>
        </div>
      ) : retry && ask ? (
        <p className="error">{retry}</p>
      ) : null}
      <form className="composer" onSubmit={submit}>
        <Textarea
          aria-label="Jarvis へのメッセージ"
          placeholder={ask ? '答えを書く（例: 許可、やめて、2番）' : '話しかける'}
          value={input}
          onValueChange={setInput}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit();
          }}
          rows={2}
        />
        {busy && !ask ? (
          <Button type="button" onClick={() => client?.abort()}>
            止める
          </Button>
        ) : (
          <Button type="submit" disabled={!input.trim() || !client}>
            送る
          </Button>
        )}
      </form>
    </main>
  );
}

function Status({
  connected,
  busy,
  tools,
  waiting,
}: {
  connected: boolean;
  busy: boolean;
  tools: string[];
  waiting: boolean;
}) {
  const text = !connected
    ? 'つないでいます…'
    : waiting
      ? 'あなたの返事を待っています'
      : tools.length > 0
        ? `作業中（${toolLabel(tools.at(-1) ?? '')}）`
        : busy
          ? '考えています…'
          : '';
  return <span className="status">{text}</span>;
}

function toolLabel(name: string): string {
  return name.replace(/^mcp__/, '').replace(/__/g, ' の ');
}

function ItemView({
  item,
  onChoose,
  bridge,
}: {
  item: Item;
  onChoose: (text: string) => void;
  bridge: VisualBridge | null;
}) {
  switch (item.kind) {
    case 'user':
      return <li className="message message-user">{item.text}</li>;
    case 'notice':
      return (
        <li>
          <NoticeCard kind={item.notice} message={item.message} url={item.url} />
        </li>
      );
    case 'assistant':
      return (
        <li className={`message message-assistant${item.failed ? ' message-failed' : ''}`}>
          {item.parts.map((part, index) => {
            const key = `${item.id}-${index}`;
            if (part.type === 'text') return <p key={key}>{part.text}</p>;
            if (part.type === 'ui') return <Blocks key={key} blocks={part.blocks} onChoose={onChoose} />;
            return (
              <Visual
                key={part.visualId}
                visualId={part.visualId}
                title={part.title}
                html={part.html}
                bridge={bridge}
              />
            );
          })}
        </li>
      );
  }
}
