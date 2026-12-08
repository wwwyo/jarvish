import { Button } from '@ui-sdk/react/button';
import { CalendarClock, Check, Clock, ListTodo, type LucideIcon, MessagesSquare, TimerOff } from 'lucide-react';
import { useState } from 'react';

import { type InboxItem, type InboxKind, isLater } from '../src/inbox.ts';
import { textPieces } from '../src/links.ts';
import { BESIDE_CARD_ID, pastTime } from './action-stack.ts';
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

function kindLine(t: Messages, item: InboxItem): string {
  return `${t[KIND_LABELS[item.kind]] as string}${item.folded > 0 ? ` · ${t.inboxFolded(item.folded)}` : ''}`;
}

export function InboxItems({
  items,
  picked,
  onPick,
}: {
  items: readonly InboxItem[];
  picked: string | null;
  onPick: (id: string) => void;
}) {
  const t = useMessages();
  if (items.length === 0) return null;
  const now = new Date();
  return (
    <ul className="inbox-items" aria-label={t.inboxLabel}>
      {items.map((item) => {
        const Kind = KIND_ICONS[item.kind];
        const shown = picked === item.id;
        const later = isLater(item, now.getTime());
        return (
          <li
            key={item.id}
            className="inbox-item"
            data-kind={item.kind}
            data-shown={shown ? '' : undefined}
            data-later={later ? '' : undefined}
          >
            <button
              type="button"
              className="inbox-item-pick"
              aria-expanded={shown}
              aria-controls={shown ? BESIDE_CARD_ID : undefined}
              onClick={() => onPick(item.id)}
            >
              <span className="past-action-kind" aria-hidden>
                <Kind size={14} />
              </span>
              <span className="inbox-item-text">
                <span className="inbox-item-title">{item.title}</span>
                <span className="inbox-item-meta">{kindLine(t, item)}</span>
              </span>
              <time className="inbox-item-at" dateTime={item.at}>
                {later && item.laterUntil ? t.inboxLaterUntil(pastTime(item.laterUntil, now)) : pastTime(item.at, now)}
              </time>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function InboxCard({
  item,
  onDone,
  onLater,
}: {
  item: InboxItem;
  onDone: (id: string) => Promise<boolean>;
  onLater: (id: string) => Promise<boolean>;
}) {
  const t = useMessages();
  const [sending, setSending] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const Kind = KIND_ICONS[item.kind];
  const later = isLater(item, Date.now());
  const send = async (act: (id: string) => Promise<boolean>) => {
    setSending(true);
    const sent = await act(item.id).catch(() => false);
    setSending(false);
    setUnsent(!sent);
  };
  return (
    <section className="action inbox-card" data-kind={item.kind} aria-label={t.inboxLabel}>
      <p className="action-work">{kindLine(t, item)}</p>
      <div className="action-head">
        <span className="action-kind" aria-hidden>
          <Kind size={16} />
        </span>
        <p className="action-question">{item.title}</p>
      </div>
      {item.body ? (
        <p className="inbox-item-body">
          <LinkedText pieces={textPieces(item.body)} />
        </p>
      ) : null}
      <div className="action-options">
        {later ? null : (
          <Button className="with-icon" data-variant="secondary" disabled={sending} onClick={() => send(onLater)}>
            <Clock size={14} aria-hidden />
            {t.inboxLater}
          </Button>
        )}
        <Button className="with-icon" disabled={sending} onClick={() => send(onDone)}>
          <Check size={14} aria-hidden />
          {t.inboxDone}
        </Button>
      </div>
      {unsent ? <p className="settings-note-failed">{t.answerNotSent}</p> : null}
    </section>
  );
}
