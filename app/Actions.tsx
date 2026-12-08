import { Pin } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { EdgeCard } from '../src/edge-card.ts';
import { type InboxItem, inboxOrder, isLater, nextBack } from '../src/inbox.ts';
import type { PastAction } from '../wrapper/events.ts';
import {
  actionStack,
  afterAnswered,
  BESIDE_CARD_ID,
  besideCard,
  freshIds,
  pickCard,
  stillOpen,
} from './action-stack.ts';
import { ActionCard, ActionRows } from './ActionCard.tsx';
import { chime } from './chime.ts';
import { Edge } from './Edge.tsx';
import { useMessages } from './i18n/index.ts';
import { closes, keepPinned, readPinned } from './inbox-pin.ts';
import { InboxCard, InboxItems } from './InboxItems.tsx';
import { PastActions, PastCard } from './PastActions.tsx';
import { useConversation } from './use-conversation.ts';
import { focusEdge, InboxClient, releaseEdge, showCard } from './wrapper.ts';

const SETTLE_MS = 150;
const LIST_WIDTH = 400;
const PAST_EVENTS = new Set(['action-closed', 'cleared']);
const PAST_REFRESH_MS = 120;
const INBOX_REREAD_MS = 60_000;

export function Actions() {
  const t = useMessages();
  const [past, setPast] = useState<PastAction[]>([]);
  const asked = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readPast = useCallback((it: { pastActions(): Promise<PastAction[]> }) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const request = ++asked.current;
      void it
        .pastActions()
        .then((actions) => {
          if (request === asked.current) setPast(actions);
        })
        .catch(() => undefined);
    }, PAST_REFRESH_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const [items, setItems] = useState<InboxItem[]>([]);
  const [inboxChanged, setInboxChanged] = useState(0);
  const { client, connection, state } = useConversation({
    onEvent(event, it) {
      if (PAST_EVENTS.has(event.type)) readPast(it);
    },
    onLive(event) {
      if (event.type === 'inbox') setInboxChanged((count) => count + 1);
    },
  });
  const inbox = useMemo(() => (connection ? new InboxClient(connection) : null), [connection]);
  useEffect(() => {
    let current = true;
    void inbox
      ?.items()
      .then((read) => {
        if (current) setItems(read);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [inbox, inboxChanged]);
  useEffect(() => {
    const timer = setInterval(() => setInboxChanged((count) => count + 1), INBOX_REREAD_MS);
    return () => clearInterval(timer);
  }, []);
  const [woken, setWoken] = useState(0);
  const back = nextBack(items, Date.now());
  useEffect(() => {
    if (back === null) return;
    const timer = setTimeout(() => setWoken((count) => count + 1), back - Date.now() + 50);
    return () => clearTimeout(timer);
  }, [back, woken]);
  const [shownIds, setShownIds] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(readPinned);
  const [picked, setPicked] = useState<EdgeCard | null>(null);
  const keys = useRef(false);

  useEffect(() => {
    if (client) readPast(client);
  }, [client, readPast]);

  const takeKeys = () => {
    if (keys.current) return;
    keys.current = true;
    void focusEdge().catch(() => undefined);
  };
  const giveKeysBack = () => {
    if (!keys.current) return;
    keys.current = false;
    void releaseEdge().catch(() => undefined);
  };

  useEffect(() => {
    document.title = t.actionsLabel;
  }, [t]);

  const openKey = state.actions.map((action) => action.actionId).join(' ');
  const openIds = useMemo(() => (openKey ? openKey.split(' ') : []), [openKey]);
  useEffect(() => {
    setShownIds((shown) => {
      const kept = stillOpen(shown, openIds);
      return kept.size === shown.size ? shown : kept;
    });
    if (openIds.length === 0) return;
    const timer = setTimeout(() => {
      setShownIds((shown) => {
        const fresh = freshIds(shown, openIds);
        return fresh.length === 0 ? shown : new Set([...shown, ...fresh]);
      });
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [openIds]);

  const heard = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const newest = freshIds(heard.current, [...shownIds]).at(-1);
    if (newest !== undefined) {
      chime();
      setOpen(true);
      setPicked({ kind: 'action', id: newest });
    }
    heard.current = shownIds;
  }, [shownIds]);

  const stack = actionStack(state.actions, shownIds);
  const waiting = stack.length > 0;
  const now = Date.now();
  const queued = inboxOrder(items, now);
  const shown = waiting || queued.length > 0 || past.length > 0;

  const waitingKey = stack.map((action) => action.actionId).join(' ');
  useEffect(() => {
    setPicked((now) => afterAnswered(now, waitingKey ? waitingKey.split(' ') : []));
  }, [waitingKey]);
  useEffect(() => {
    if (!open) setPicked(null);
  }, [open]);
  const card =
    shown && open
      ? besideCard(picked, {
          action: stack.map((action) => action.actionId),
          inbox: queued.map((item) => item.id),
          past: past.map((action) => action.actionId),
        })
      : null;
  useEffect(() => {
    void showCard(card).catch(() => undefined);
    if (card?.kind === 'inbox') void client?.seen(card.id).catch(() => undefined);
  }, [card, client]);
  const pick = (next: EdgeCard) => setPicked((now) => pickCard(now, next));
  const workOf = (action: { workId?: string }) => (action.workId ? state.works.get(action.workId)?.title : undefined);
  const besideAction = card?.kind === 'action' ? stack.find((action) => action.actionId === card.id) : undefined;
  const besideItem = card?.kind === 'inbox' ? queued.find((item) => item.id === card.id) : undefined;
  const besidePast = card?.kind === 'past' ? past.find((action) => action.actionId === card.id) : undefined;
  const beside =
    client && besideAction ? (
      <ActionCard
        key={besideAction.actionId}
        action={besideAction}
        work={workOf(besideAction)}
        onAnswer={(choice, values) => client.answer(besideAction.actionId, choice, values)}
        onTyping={takeKeys}
      />
    ) : inbox && besideItem ? (
      <InboxCard
        key={besideItem.id}
        item={besideItem}
        onDone={(id) => inbox.done(id)}
        onLater={(id) => inbox.later(id)}
      />
    ) : besidePast ? (
      <PastCard key={besidePast.actionId} action={besidePast} />
    ) : null;

  const waited = useRef(false);
  useEffect(() => {
    const answered = waited.current && !waiting;
    waited.current = waiting;
    if (waiting || (!answered && shown)) return;
    if (closes(shown ? 'answered' : 'emptied', pinned)) setOpen(false);
    giveKeysBack();
  }, [waiting, shown, pinned]);

  const close = (giveBack: boolean) => {
    if (closes(giveBack ? 'asked' : 'elsewhere', pinned)) setOpen(false);
    if (giveBack) giveKeysBack();
    else keys.current = false;
  };

  const pin = () => {
    const next = !pinned;
    setPinned(next);
    keepPinned(next);
  };

  return (
    <Edge
      side="right"
      label={t.actionsLabel}
      openLabel={t.actionsOpen}
      closeLabel={t.actionsClose}
      dots={[
        ...stack.map((action) => action.actionId),
        ...queued.filter((item) => !isLater(item, now)).map((item) => item.id),
      ]}
      listWidth={LIST_WIDTH}
      shown={shown}
      open={open}
      onOpen={() => {
        setOpen(true);
        takeKeys();
      }}
      onClose={close}
      beside={
        beside ? (
          <div id={BESIDE_CARD_ID} className="actions-card actions-beside">
            {beside}
          </div>
        ) : null
      }
      onBesideClose={() => setPicked(null)}
    >
      <div className="actions-card">
        <div className="actions-head">
          <button
            type="button"
            className="actions-pin"
            aria-pressed={pinned}
            aria-label={pinned ? t.actionsUnpin : t.actionsPin}
            title={pinned ? t.actionsUnpin : t.actionsPin}
            onClick={pin}
          >
            <Pin size={14} aria-hidden />
          </button>
        </div>
        <ActionRows
          actions={stack}
          works={workOf}
          picked={card?.kind === 'action' ? card.id : null}
          onPick={(id) => pick({ kind: 'action', id })}
        />
        <InboxItems
          items={queued}
          picked={card?.kind === 'inbox' ? card.id : null}
          onPick={(id) => pick({ kind: 'inbox', id })}
        />
        <PastActions
          actions={past}
          picked={card?.kind === 'past' ? card.id : null}
          onPick={(id) => pick({ kind: 'past', id })}
        />
      </div>
    </Edge>
  );
}
