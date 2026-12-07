import { PanelsTopLeft, Search, SquareKanban, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Edge } from './Edge.tsx';
import { useMessages } from './i18n/index.ts';
import { LIST_WIDTH, LISTED_CHANGES, matches, matching, type SpaceRow, spaceRows } from './spaces.ts';
import { useConversation } from './use-conversation.ts';
import { SPACE_WIDTH } from './use-fit.ts';
import { focusEdge, openBoardPage, openSpace, readBoard, releaseEdge } from './wrapper.ts';

const REFRESH_MS = 120;
const RETRIES = 5;
const RETRY_MS = 1000;
const BOARD_READ_MS = 30_000;

export function Spaces() {
  const t = useMessages();
  const [rows, setRows] = useState<SpaceRow[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [boardOn, setBoardOn] = useState(false);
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

  const { client, connection } = useConversation({
    onEvent(event, it) {
      if (LISTED_CHANGES.has(event.type)) refreshWith(it);
    },
  });

  useEffect(() => {
    if (client) refreshWith(client);
  }, [client, refreshWith]);

  const [boardRead, setBoardRead] = useState(0);
  useEffect(() => {
    if (!connection) return;
    let current = true;
    void readBoard(connection).then((board) => {
      if (current && board) setBoardOn(board.on);
    });
    const again = setTimeout(() => setBoardRead((it) => it + 1), BOARD_READ_MS);
    return () => {
      current = false;
      clearTimeout(again);
    };
  }, [connection, open, boardRead]);

  useEffect(() => {
    document.title = t.spacesLabel;
  }, [t]);

  const shown = rows.length > 0 || boardOn;
  const opened = shown && open;

  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  useEffect(() => {
    if (opened) return;
    setQuery('');
  }, [opened]);

  useEffect(() => {
    if (!opened) return;
    void focusEdge()
      .then(() => search.current?.focus())
      .catch(() => undefined);
  }, [opened]);

  const close = (giveBack: boolean) => {
    setOpen(false);
    if (giveBack) void releaseEdge().catch(() => undefined);
  };

  const pick = (row: SpaceRow) => {
    close(false);
    void openSpace(row.space, row.title, SPACE_WIDTH).catch(() => undefined);
    if (!row.open) void client?.openSpace(row.space).catch(() => false);
  };

  const pickBoard = () => {
    close(false);
    if (!connection) return;
    void openBoardPage(connection, t.spacesBoard).then((opened) => {
      if (!opened) setBoardRead((it) => it + 1);
    });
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
      label={t.spacesLabel}
      openLabel={t.spacesOpen}
      closeLabel={t.spacesClose}
      dots={rows.filter((row) => row.open).map((row) => row.space)}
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
          {boardOn && matches(t.spacesBoard, query) ? (
            <li className="spaces-row">
              <button type="button" className="spaces-pick" onClick={pickBoard}>
                <span className="spaces-icon" aria-hidden>
                  <SquareKanban size={14} />
                </span>
                <span className="spaces-title">{t.spacesBoard}</span>
              </button>
            </li>
          ) : null}
          {matching(rows, query).map((row) => (
            <li key={row.space} className="spaces-row">
              <button type="button" className="spaces-pick" onClick={() => pick(row)}>
                <span className="spaces-icon" aria-hidden>
                  <PanelsTopLeft size={14} />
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
    </Edge>
  );
}
