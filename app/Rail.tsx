import { listen } from '@tauri-apps/api/event';
import { ChartColumn, PanelsTopLeft, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { EVENTS } from '../src/desktop.ts';
import { useMessages } from './i18n/index.ts';
import {
  closedHeight,
  LISTED_CHANGES,
  matching,
  RAIL_CLOSED_WIDTH,
  RAIL_OPEN_WIDTH,
  type RailRow,
  railRows,
} from './rail.ts';
import { useConversation } from './use-conversation.ts';
import { viewWidth } from './use-fit.ts';
import { focusRail, hideRail, openView, placeRail, releaseRail } from './wrapper.ts';

const REFRESH_MS = 120;
const RETRIES = 5;
const RETRY_MS = 1000;
const OPEN_MAX_HEIGHT = 720;
const SCREEN_MARGIN = 8;

export function Rail() {
  const t = useMessages();
  const [rows, setRows] = useState<RailRow[]>([]);
  const [pointer, setPointer] = useState(false);
  const [hover, setHover] = useState(false);
  const [query, setQuery] = useState('');
  const typing = useRef(false);
  const box = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);

  const refreshWith = useCallback(function refresh(client: { listedWindows(): Promise<unknown> }, attempt = 0) {
    if (timer.current) clearTimeout(timer.current);
    const wait = attempt === 0 ? REFRESH_MS : RETRY_MS * 2 ** (attempt - 1);
    timer.current = setTimeout(() => {
      const request = ++latest.current;
      void client
        .listedWindows()
        .then((listed) => {
          if (request === latest.current) setRows(railRows(listed));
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
    document.title = t.railLabel;
  }, [t]);

  useEffect(() => {
    const stop = listen<boolean>(EVENTS.railPointer, (event) => setPointer(event.payload === true));
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  const opened = rows.length > 0 && (pointer || hover);

  useEffect(() => {
    if (opened) return;
    setQuery('');
    if (typing.current) {
      typing.current = false;
      void releaseRail().catch(() => undefined);
    }
  }, [opened]);

  const shown = rows.length > 0;
  const key = opened ? 'open' : `closed-${closedHeight(rows)}`;
  useLayoutEffect(() => {
    if (!shown) {
      void hideRail().catch(() => undefined);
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
      void placeRail(Math.ceil(size.width), Math.ceil(size.height)).catch(() => undefined);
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

  const pick = (row: RailRow) => {
    typing.current = false;
    void openView(row.window, row.title, viewWidth(row.kind === 'visual')).catch(() => undefined);
    if (!row.open) void client?.openWindow(row.window).catch(() => false);
  };

  const remove = (row: RailRow) => {
    void client
      ?.deleteWindow(row.window)
      .then(() => setRows((now) => now.filter((it) => it.window !== row.window)))
      .catch(() => undefined);
  };

  const takeKeys = () => {
    if (typing.current) return;
    typing.current = true;
    void focusRail().catch(() => undefined);
  };

  return (
    <main
      ref={box}
      className="rail"
      data-open={opened || undefined}
      aria-label={t.railLabel}
      style={
        opened
          ? { width: RAIL_OPEN_WIDTH, maxHeight: Math.min(OPEN_MAX_HEIGHT, window.screen.availHeight - SCREEN_MARGIN) }
          : { width: RAIL_CLOSED_WIDTH, height: closedHeight(rows) }
      }
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {opened ? (
        <>
          <label className="rail-search">
            <Search size={16} aria-hidden />
            <input
              aria-label={t.railSearch}
              placeholder={t.railSearch}
              value={query}
              onPointerDown={takeKeys}
              onFocus={takeKeys}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <ul className="rail-rows">
            {matching(rows, query).map((row) => (
              <li key={row.window} className="rail-row">
                <button type="button" className="rail-pick" onClick={() => pick(row)}>
                  <span className="rail-icon" aria-hidden>
                    {row.kind === 'visual' ? <ChartColumn size={14} /> : <PanelsTopLeft size={14} />}
                  </span>
                  <span className="rail-title">{row.title}</span>
                  {row.open ? <span className="rail-open" aria-hidden /> : null}
                </button>
                <button
                  type="button"
                  className="rail-delete"
                  aria-label={t.railDelete}
                  title={t.railDelete}
                  onClick={() => remove(row)}
                >
                  <Trash2 size={15} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="rail-dots" aria-hidden>
          {rows
            .filter((row) => row.open)
            .map((row) => (
              <span key={row.window} className="rail-dot" />
            ))}
        </div>
      )}
    </main>
  );
}
