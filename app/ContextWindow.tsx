// The context window, opened from the panel's meter: how full the conversation's context is, what fills it row by
// row (the system prompt, tools, memory, the talk so far, the reserve kept for compacting, what is free) and the
// largest single things in it. It asks the wrapper again after each answer, when the meter changes. The window is
// shown at once; the wave fills it until the wrapper's first count comes.
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useRef, useState } from 'react';

import type { ContextDetail } from '../wrapper/events.ts';
import { type Messages, useMessages } from './i18n/index.ts';
import { tokens } from './StatusBar.tsx';
import { useConversation } from './use-conversation.ts';
import { useFit } from './use-fit.ts';
import { WaveLoading } from './WaveLoading.tsx';

const WIDTH = 400;

export function ContextWindow() {
  const t = useMessages();
  const { client, state } = useConversation();
  const [detail, setDetail] = useState<ContextDetail | null>(null);
  // Until the first count is back (or failed), the wave shows.
  const [counted, setCounted] = useState(false);
  const content = useRef<HTMLElement>(null);
  useFit(content, WIDTH);

  useEffect(() => {
    document.title = t.contextTitle;
    void getCurrentWindow()
      .setTitle(t.contextTitle)
      .catch(() => undefined);
  }, [t]);

  // Counted afresh when the window opens and after each answer (the meter's numbers change then).
  useEffect(() => {
    if (!client) return;
    let live = true;
    client
      .context()
      .then((it) => live && setDetail(it))
      // An old count is not shown in place of the meter's newer one.
      .catch(() => live && setDetail(null))
      .finally(() => live && setCounted(true));
    return () => {
      live = false;
    };
  }, [client, state.context?.used, state.context?.size]);

  const use = detail ?? state.context;
  return (
    <main ref={content} className="context-window">
      <header className="context-head" data-tauri-drag-region>
        <h1>{t.contextTitle}</h1>
        {state.model ? <p>{state.model.name}</p> : null}
      </header>
      {!counted ? (
        <WaveLoading label={t.loading} />
      ) : use ? (
        <>
          <p className="context-total">
            <strong>{Math.round(use.percent)}%</strong>
            <span>
              {tokens(use.used)} / {tokens(use.size)}
            </span>
          </p>
          {detail ? <ContextRows detail={detail} t={t} /> : null}
        </>
      ) : (
        <p className="context-empty">{t.contextEmpty}</p>
      )}
    </main>
  );
}

function ContextRows({ detail, t }: { detail: ContextDetail; t: Messages }) {
  const share = (count: number) => `${Math.max(0, Math.min(100, (count / detail.size) * 100))}%`;
  // What is used first, then the reserve kept for compacting, then what is free (left blank on the bar).
  const rows = [
    ...detail.parts.filter((part) => part.kind === 'used'),
    ...detail.parts.filter((part) => part.kind === 'buffer'),
    ...detail.parts.filter((part) => part.kind === 'free'),
  ];
  const used = rows.filter((part) => part.kind !== 'free');
  return (
    <>
      <div
        className="context-bar"
        role="img"
        aria-label={t.contextFill(Math.round(detail.percent), tokens(detail.used), tokens(detail.size))}
      >
        {used.map((part) => (
          <span key={part.id} data-kind={part.kind} style={{ width: share(part.tokens) }} />
        ))}
      </div>
      <ul className="context-rows">
        {rows.map((part) => (
          <li key={part.id} data-kind={part.kind}>
            <span>{t.contextPart(part.id) ?? part.name}</span>
            <span>{tokens(part.tokens)}</span>
          </li>
        ))}
      </ul>
      {detail.items.length > 0 ? (
        <section className="context-largest">
          <h2>{t.contextLargest}</h2>
          <ul className="context-rows">
            {detail.items.map((item) => (
              <li key={`${item.group}:${item.name}`}>
                <span>
                  <span className="context-group">{t.contextGroup(item.group)}</span> {item.name}
                </span>
                <span>{tokens(item.tokens)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
