import { listen } from '@tauri-apps/api/event';
import { ChartColumn, PanelsTopLeft, Search, Trash2 } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { EVENTS } from '../src/desktop.ts';
import { useMessages } from './i18n/index.ts';
import { LIST_WIDTH, LISTED_CHANGES, matching, type SpaceRow, spaceRows, TAB_WIDTH, tabHeight } from './spaces.ts';
import { closesOnKey } from './type-box.ts';
import { useConversation } from './use-conversation.ts';
import { spaceWidth } from './use-fit.ts';
import { useLinger } from './use-linger.ts';
import { focusSpaces, hideSpaces, openSpace, placeSpaces, releaseSpaces } from './wrapper.ts';

const REFRESH_MS = 120;
const RETRIES = 5;
const RETRY_MS = 1000;
const OPEN_MAX_HEIGHT = 720;
const SCREEN_MARGIN = 8;
const FOLD_MS = 220;

export function Spaces() {
  const t = useMessages();
  const [rows, setRows] = useState<SpaceRow[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);

  const refreshWith = useCallback(function refresh(client: { listedSpaces(): Promise<unknown> }, attempt = 0) {
    if (timer.current) clearTimeout(timer.current);
    const wait = attempt === 0 ? REFRESH_MS : RETRY_MS * 2 ** (attempt - 1);
    timer.current = setTimeout(() => {
      const request = ++latest.current;
      void client
        .listedSpaces()
        .then((listed) => {
          if (request === latest.current) setRows(spaceRows(listed));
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
    onEvent(event, it) {
      if (LISTED_CHANGES.has(event.type)) refreshWith(it);
    },
  });

  useEffect(() => {
    if (client) refreshWith(client);
  }, [client, refreshWith]);

  useEffect(() => {
    document.title = t.spacesLabel;
  }, [t]);

  const shown = rows.length > 0;
  const opened = shown && open;
  const unfolded = useLinger(opened, FOLD_MS);

  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  useEffect(() => {
    if (opened) return;
    setQuery('');
  }, [opened]);

  useEffect(() => {
    if (!opened) return;
    void focusSpaces()
      .then(() => search.current?.focus())
      .catch(() => undefined);
  }, [opened]);

  const close = (giveBack: boolean) => {
    setOpen(false);
    if (giveBack) void releaseSpaces().catch(() => undefined);
  };

  const closeElsewhere = useRef<() => void>(() => undefined);
  closeElsewhere.current = () => {
    if (open) setOpen(false);
  };
  useEffect(() => {
    const stop = listen(EVENTS.elsewhere, () => closeElsewhere.current());
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  const key = unfolded ? 'open' : `closed-${tabHeight(rows)}`;
  useLayoutEffect(() => {
    if (!shown) {
      void hideSpaces().catch(() => undefined);
      return;
    }
    const element = box.current;
    if (!element) return;
    let placed = '';
    const place = () => {
      const size = element.getBoundingClientRect();
      const next = `${Math.ceil(size.width)}x${Math.ceil(size.height)}`;
      if (next === placed) return;
      placed = next;
      void placeSpaces(Math.ceil(size.width), Math.ceil(size.height)).catch(() => undefined);
    };
    const watch = new ResizeObserver(place);
    watch.observe(element);
    place();
    const moved = listen(EVENTS.displayMoved, () => {
      placed = '';
      place();
    });
    return () => {
      watch.disconnect();
      void moved.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [shown, key]);

  if (!shown) return null;

  const pick = (row: SpaceRow) => {
    close(false);
    void openSpace(row.space, row.title, spaceWidth(row.kind === 'visual')).catch(() => undefined);
    if (!row.open) void client?.openSpace(row.space).catch(() => false);
  };

  const remove = (row: SpaceRow) => {
    void client
      ?.deleteSpace(row.space)
      .then(() => setRows((now) => now.filter((it) => it.space !== row.space)))
      .catch(() => undefined);
  };

  const dots = (
    <span className="spaces-dots" aria-hidden>
      {rows
        .filter((row) => row.open)
        .map((row) => (
          <span key={row.space} className="spaces-dot" />
        ))}
    </span>
  );

  return (
    <div
      ref={box}
      className="spaces-frame"
      data-closed={open ? undefined : ''}
      style={
        {
          '--tab-width': `${TAB_WIDTH}px`,
          '--tab-height': `${tabHeight(rows)}px`,
          '--list-width': `${LIST_WIDTH}px`,
          '--list-height': `${Math.min(OPEN_MAX_HEIGHT, window.screen.availHeight - SCREEN_MARGIN)}px`,
        } as CSSProperties
      }
      onClick={open ? undefined : () => setOpen(true)}
    >
      <span className="spaces-ear" data-side="top" aria-hidden />
      <main
        className="spaces"
        aria-label={t.spacesLabel}
        data-open={unfolded ? '' : undefined}
        data-closing={unfolded && !opened ? '' : undefined}
        onKeyDown={(event) => {
          if (!closesOnKey(event.key, event.nativeEvent.isComposing || event.keyCode === 229)) return;
          event.preventDefault();
          close(true);
        }}
      >
        <button
          type="button"
          className="spaces-toggle"
          aria-expanded={open}
          aria-label={open ? t.spacesClose : t.spacesOpen}
          onClick={(event) => {
            if (!open) return;
            event.stopPropagation();
            close(true);
          }}
        >
          {dots}
        </button>
        {unfolded ? (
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
                      {row.kind === 'visual' ? <ChartColumn size={14} /> : <PanelsTopLeft size={14} />}
                    </span>
                    <span className="spaces-title">{row.title}</span>
                    {row.open ? <span className="spaces-open" aria-hidden /> : null}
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
        ) : null}
      </main>
      <span className="spaces-ear" data-side="bottom" aria-hidden />
    </div>
  );
}
