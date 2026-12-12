import { listen } from '@tauri-apps/api/event';
import { PanelsTopLeft, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { EVENTS } from '../src/desktop.ts';
import { Edge } from './Edge.tsx';
import { useMessages } from './i18n/index.ts';
import { LIST_WIDTH, matching, type SpaceRow, spaceRows } from './spaces.ts';
import { useConversation } from './use-conversation.ts';
import { SPACE_WIDTH } from './use-fit.ts';
import { focusEdge, openSpace, releaseEdge, spaceOpen } from './wrapper.ts';

const REFRESH_MS = 120;
const RETRIES = 5;
const RETRY_MS = 1000;

export function Spaces() {
  const t = useMessages();
  const [rows, setRows] = useState<SpaceRow[]>([]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);

  const refreshWith = useCallback(function refresh(client: { spaces(): Promise<unknown> }, attempt = 0) {
    if (timer.current) clearTimeout(timer.current);
    const wait = attempt === 0 ? REFRESH_MS : RETRY_MS * 2 ** (attempt - 1);
    timer.current = setTimeout(() => {
      const request = ++latest.current;
      void client
        .spaces()
        .then(async (listed) => {
          const next = spaceRows(listed);
          const open = await openOf(next);
          if (request !== latest.current) return;
          setRows(next);
          setOpened(open);
        })
        .catch(() => {
          if (request === latest.current && attempt < RETRIES) refresh(client, attempt + 1);
        });
    }, wait);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const { client } = useConversation({
    onLive(event, it) {
      if (event.type === 'space-changed') refreshWith(it);
    },
  });

  useEffect(() => {
    if (client) refreshWith(client);
  }, [client, refreshWith]);

  useEffect(() => {
    const stop = listen<string>(EVENTS.spaceClosed, (event) => {
      if (typeof event.payload !== 'string') return;
      const closed = event.payload;
      setOpened((now) => new Set([...now].filter((space) => space !== closed)));
    });
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  useEffect(() => {
    document.title = t.spacesLabel;
  }, [t]);

  const shown = rows.length > 0;
  const listOpen = shown && open;

  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  useEffect(() => {
    if (listOpen) return;
    setQuery('');
  }, [listOpen]);

  useEffect(() => {
    if (!listOpen) return;
    void focusEdge()
      .then(() => search.current?.focus())
      .catch(() => undefined);
  }, [listOpen]);

  const close = (giveBack: boolean) => {
    setOpen(false);
    if (giveBack) void releaseEdge().catch(() => undefined);
  };

  const pick = (row: SpaceRow) => {
    close(false);
    void openSpace(row.space, row.title, SPACE_WIDTH)
      .then(() => setOpened((now) => new Set([...now, row.space])))
      .catch(() => undefined);
  };

  const remove = (row: SpaceRow) => {
    void client
      ?.deleteSpace(row.space)
      .then(() => setRows((now) => now.filter((it) => it.space !== row.space)))
      .catch(() => undefined);
  };

  return (
    <Edge
      side="left"
      name="spacesLabel"
      dots={rows.filter((row) => opened.has(row.space)).map((row) => row.space)}
      listWidth={LIST_WIDTH}
      shown={shown}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={close}
    >
      <div className="spaces-card">
        <label className="spaces-search">
          <Search size={16} aria-hidden />
          <input
            ref={search}
            aria-label={t.spacesSearch}
            placeholder={t.spacesSearch}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <ul className="spaces-rows">
          {matching(rows, query).map((row) => (
            <li key={row.space} className="spaces-row">
              <button type="button" className="spaces-pick" onClick={() => pick(row)}>
                <span className="spaces-icon" aria-hidden>
                  <PanelsTopLeft size={14} />
                </span>
                <span className="spaces-title">{row.title}</span>
                {opened.has(row.space) ? <span className="spaces-open" aria-hidden /> : null}
              </button>
              <button
                type="button"
                className="spaces-delete"
                aria-label={t.spacesDelete}
                title={t.spacesDelete}
                onClick={() => remove(row)}
              >
                <Trash2 size={15} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Edge>
  );
}

async function openOf(rows: readonly SpaceRow[]): Promise<ReadonlySet<string>> {
  const open = await Promise.all(rows.map((row) => spaceOpen(row.space).catch(() => false)));
  return new Set(rows.filter((_, index) => open[index]).map((row) => row.space));
}
