// The Jarvis panel: the conversation, the questions Jarvis waits on, what it shows, and in the bottom-left
// corner what it is doing, which model it thinks with and how full that model's context is.
// Everything Claude Code's hooks raise (a permission, its own question, a block, an error, a sign-in) is
// drawn here from ready-made parts at once; no AI is called to draw them.
import { Button } from '@ui-sdk/react/button';
import { Textarea } from '@ui-sdk/react/textarea';
import { type FormEvent, useEffect, useReducer, useRef, useState } from 'react';
import { AskCard } from './AskCard.tsx';
import { Blocks } from './Blocks.tsx';
import { type ConversationState, EMPTY, fold, type Item, modelPicked } from './conversation.ts';
import { NoticeCard } from './NoticeCard.tsx';
import { StatusBar } from './StatusBar.tsx';
import { Visual } from './Visual.tsx';
import { VisualBridge } from './visual-bridge.ts';
import { connect, type Models, type StoredEvent, WrapperClient } from './wrapper.ts';

// One conversation, shared with the voice. ?c=<id> opens another.
const CONVERSATION = new URLSearchParams(location.search).get('c') || 'main';

type Action = { type: 'event'; event: StoredEvent } | { type: 'reset' } | { type: 'model-picked' };

function reducer(state: ConversationState, action: Action): ConversationState {
  if (action.type === 'reset') return EMPTY;
  if (action.type === 'model-picked') return modelPicked(state);
  return fold(state, action.event);
}

export function App() {
  const [client, setClient] = useState<WrapperClient | null>(null);
  const [bridge, setBridge] = useState<VisualBridge | null>(null);
  const [state, dispatch] = useReducer(reducer, EMPTY);
  const [input, setInput] = useState('');
  // A send whose answer never came back. Sent again with the same key, so it never makes a second turn.
  const [unsent, setUnsent] = useState<{ text: string; key: string } | null>(null);
  const [retry, setRetry] = useState<string | null>(null);
  const [models, setModels] = useState<Models | null>(null);
  const bottom = useRef<HTMLLIElement>(null);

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
          setClient(it);
          setBridge(visuals);
          it.models().then(setModels, (error: unknown) => console.warn('[jarvis] models:', error));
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

  const pickModel = async (model: string | null) => {
    if (!client) return;
    try {
      if (await client.setModel(model)) dispatch({ type: 'model-picked' });
      setModels(await client.models());
    } catch (error) {
      console.warn('[jarvis] model:', error);
    }
  };

  const busy = state.turnId !== null;
  const ask = state.asks.at(-1);

  return (
    <main className="panel">
      <header className="panel-header">
        <span>Jarvis</span>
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
      <StatusBar
        activity={{
          connected: client !== null,
          busy,
          waiting: ask !== undefined,
          startedAt: state.turnStartedAt,
          tools: state.tools,
          lastStep: state.lastStep,
          steps: state.steps,
        }}
        model={state.model}
        switching={state.modelSwitch !== null}
        context={state.context}
        models={models}
        onPick={pickModel}
      />
    </main>
  );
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
