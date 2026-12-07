import { Button } from '@ui-sdk/react/button';
import { CalendarClock, Check, Clock, ListTodo, type LucideIcon, MessagesSquare, TimerOff } from 'lucide-react';
import { useState } from 'react';

import { type InboxItem, type InboxKind, isLater } from '../src/inbox.ts';
import { textPieces } from '../src/links.ts';
import { pastTime } from './action-stack.ts';
import { type Messages, useMessages } from './i18n/index.ts';
import { LinkedText } from './LinkedText.tsx';

const KIND_ICONS: Record<InboxKind, LucideIcon> = {
  missed: TimerOff,
  board: MessagesSquare,
  report: CalendarClock,
  task: ListTodo,
};

const KIND_LABELS: Record<InboxKind, keyof Messages> = {
  missed: 'inboxMissed',
  board: 'inboxBoard',
  report: 'inboxReport',
  task: 'inboxTask',
};

export function InboxItems({
  items,
  onDone,
  onLater,
}: {
  items: readonly InboxItem[];
  onDone: (id: string) => Promise<boolean>;
  onLater: (id: string) => Promise<boolean>;
}) {
  const t = useMessages();
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  if (items.length === 0) return null;
  const now = new Date();
  const send = async (id: string, act: (id: string) => Promise<boolean>) => {
    setSending(id);
    try {
      await act(id);
    } catch {
      setSending(null);
      return;
    }
    setSending(null);
    setUnfolded(null);
  };
  return (
    <ul className="inbox-items" aria-label={t.inboxLabel}>
      {items.map((item) => {
        const Kind = KIND_ICONS[item.kind];
        const open = unfolded === item.id;
        const later = isLater(item, now.getTime());
        return (
          <li
            key={item.id}
            className="inbox-item"
            data-kind={item.kind}
            data-open={open ? '' : undefined}
            data-later={later ? '' : undefined}
          >
            <button
              type="button"
              className="inbox-item-pick"
              aria-expanded={open}
              onClick={() => setUnfolded(open ? null : item.id)}
            >
              <span className="past-action-kind" aria-hidden>
                <Kind size={14} />
              </span>
              <span className="inbox-item-text">
                <span className="inbox-item-title">{item.title}</span>
                <span className="inbox-item-meta">
                  {t[KIND_LABELS[item.kind]] as string}
                  {item.folded > 0 ? ` · ${t.inboxFolded(item.folded)}` : ''}
                </span>
              </span>
              <time className="inbox-item-at" dateTime={item.at}>
                {later && item.laterUntil ? t.inboxLaterUntil(pastTime(item.laterUntil, now)) : pastTime(item.at, now)}
              </time>
            </button>
            {open ? (
              <div className="inbox-item-more">
                {item.body ? (
                  <p className="inbox-item-body">
                    <LinkedText pieces={textPieces(item.body)} />
                  </p>
                ) : null}
                <div className="action-options">
                  {later ? null : (
                    <Button
                      className="with-icon"
                      data-variant="secondary"
                      disabled={sending === item.id}
                      onClick={() => send(item.id, onLater)}
                    >
                      <Clock size={14} aria-hidden />
                      {t.inboxLater}
                    </Button>
                  )}
                  <Button className="with-icon" disabled={sending === item.id} onClick={() => send(item.id, onDone)}>
                    <Check size={14} aria-hidden />
                    {t.inboxDone}
                  </Button>
                </div>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
