import { Input } from '@ui-sdk/react/input';
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { daysAgo, factsMatching } from './memory-contents.ts';
import {
  type Connection,
  type FactKind,
  type MemoryFact,
  readMemoryFacts,
  readMemoryNote,
  readSession,
  readSessionDays,
  type SessionLine,
} from './wrapper.ts';

const TABS = ['note', 'facts', 'sessions'] as const;
type Tab = (typeof TABS)[number];
const KINDS: FactKind[] = ['semantic', 'episodic', 'procedural'];
const ALL = 'all';

type Read<T> = T | null | 'failed';

function useRead<T>(read: () => Promise<T | null>, again: string): Read<T> {
  const [found, setFound] = useState<Read<T>>(null);
  useEffect(() => {
    void again;
    let current = true;
    void read().then((value) => {
      if (current) setFound(value ?? 'failed');
    });
    return () => {
      current = false;
    };
  }, [read, again]);
  return found;
}

function Waiting({ found }: { found: null | 'failed' }) {
  const t = useMessages();
  return <p className="settings-empty">{found === null ? t.settingsConnecting : t.memoryUnreadable}</p>;
}

function Bar({ value, label }: { value: number; label: string }) {
  return (
    <span className="memory-bar" role="img" aria-label={label}>
      <span style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
    </span>
  );
}

export function MemoryContents({ connection, again }: { connection: Connection; again: string }) {
  const t = useMessages();
  const [tab, setTab] = useState<Tab>('note');
  return (
    <Tabs
      className="connector-tabs memory-contents"
      value={tab}
      onValueChange={(next) => {
        const found = TABS.find((each) => each === next);
        if (found) setTab(found);
      }}
    >
      <TabsList aria-label={t.memoryContents}>
        <TabsTab value="note">{t.memoryNoteTab}</TabsTab>
        <TabsTab value="facts">{t.memoryFactsTab}</TabsTab>
        <TabsTab value="sessions">{t.memorySessionsTab}</TabsTab>
      </TabsList>
      <TabsPanel value="note" className="connector-panel">
        {tab === 'note' ? <Note connection={connection} again={again} /> : null}
      </TabsPanel>
      <TabsPanel value="facts" className="connector-panel">
        {tab === 'facts' ? <Facts connection={connection} again={again} /> : null}
      </TabsPanel>
      <TabsPanel value="sessions" className="connector-panel">
        {tab === 'sessions' ? <Sessions connection={connection} again={again} /> : null}
      </TabsPanel>
    </Tabs>
  );
}

function Note({ connection, again }: { connection: Connection; again: string }) {
  const t = useMessages();
  const note = useRead(
    useCallback(() => readMemoryNote(connection), [connection]),
    again,
  );
  if (note === null || note === 'failed') return <Waiting found={note} />;
  const length = t.memoryNoteLength(note.length, note.max);
  return (
    <>
      <div className="memory-note-head">
        <span>{t.memoryNoteLabel}</span>
        <span className="memory-note-length">{length}</span>
        <Bar value={note.length / note.max} label={length} />
      </div>
      {note.text.trim() ? (
        <pre className="memory-note">{note.text}</pre>
      ) : (
        <p className="settings-empty">{t.memoryNoteEmpty}</p>
      )}
    </>
  );
}

function Facts({ connection, again }: { connection: Connection; again: string }) {
  const t = useMessages();
  const facts = useRead(
    useCallback(() => readMemoryFacts(connection), [connection]),
    again,
  );
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<FactKind | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (facts === null || facts === 'failed') return <Waiting found={facts} />;
  if (facts.length === 0) return <p className="settings-empty">{t.memoryNoFacts}</p>;
  const shown = factsMatching(facts, query, kind);
  return (
    <>
      <div className="memory-facts-filter">
        <label className="memory-search">
          <Search size={14} aria-hidden />
          <Input
            value={query}
            placeholder={t.memorySearch}
            aria-label={t.memorySearch}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <SegmentedControl
          className="tool-level-control"
          aria-label={t.memoryKinds}
          value={kind ?? ALL}
          onValueChange={(value) => setKind(KINDS.find((each) => each === value) ?? null)}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value={ALL}>{t.memoryKind(null)}</SegmentedControlItem>
          {KINDS.map((each) => (
            <SegmentedControlItem key={each} value={each}>
              {t.memoryKind(each)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      {shown.length === 0 ? (
        <p className="settings-empty">{t.memoryNoMatch}</p>
      ) : (
        <ul className="memory-list">
          {shown.map((fact) => (
            <FactRow
              key={fact.name}
              fact={fact}
              open={open === fact.name}
              onToggle={() => setOpen(open === fact.name ? null : fact.name)}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function FactRow({ fact, open, onToggle }: { fact: MemoryFact; open: boolean; onToggle: () => void }) {
  const t = useMessages();
  const ago = daysAgo(fact.lastUsed, new Date());
  return (
    <li className="memory-fact">
      <button type="button" className="memory-fact-head" aria-expanded={open} onClick={onToggle}>
        <span className="memory-fact-text">{fact.text}</span>
        <span className="memory-kind">{t.memoryKind(fact.kind)}</span>
        <Bar value={fact.strength} label={t.memoryStrength(fact.strength)} />
        <span className="memory-used">{ago === null ? '' : t.memoryUsed(ago)}</span>
      </button>
      {open ? (
        <div className="memory-said">
          <span className="memory-said-label">{t.memorySaid}</span>
          {fact.said.map((said, index) =>
            'document' in said ? (
              <p key={index} className="memory-said-line">
                <span className="memory-said-at">{said.document}</span>
              </p>
            ) : (
              <p key={index} className="memory-said-line">
                <span className="memory-said-at">{t.memoryAt(said.at)}</span>
                <span>{said.text}</span>
              </p>
            ),
          )}
        </div>
      ) : null}
    </li>
  );
}

function Sessions({ connection, again }: { connection: Connection; again: string }) {
  const t = useMessages();
  const days = useRead(
    useCallback(() => readSessionDays(connection), [connection]),
    again,
  );
  const [picked, setPicked] = useState<string | null>(null);
  if (days === null || days === 'failed') return <Waiting found={days} />;
  if (days.length === 0) return <p className="settings-empty">{t.memoryNoSessions}</p>;
  const day = picked !== null && days.includes(picked) ? picked : (days[0] as string);
  return (
    <div className="memory-sessions">
      <ul className="memory-days" aria-label={t.memoryDays}>
        {days.map((each) => (
          <li key={each}>
            <button type="button" aria-pressed={each === day} onClick={() => setPicked(each)}>
              {t.memoryDay(each)}
            </button>
          </li>
        ))}
      </ul>
      <Session connection={connection} day={day} again={again} />
    </div>
  );
}

function Session({ connection, day, again }: { connection: Connection; day: string; again: string }) {
  const t = useMessages();
  const lines = useRead(
    useCallback(() => readSession(connection, day), [connection, day]),
    again,
  );
  if (lines === null || lines === 'failed') return <Waiting found={lines} />;
  return (
    <ol className="memory-lines" aria-label={t.memoryDay(day)}>
      {lines.map((line: SessionLine, index) => (
        <li key={index} data-speaker={line.speaker}>
          <span className="memory-line-at">{t.memoryTime(line.at)}</span>
          <span className="memory-line-who">{t.memorySpeaker(line.speaker)}</span>
          <span className="memory-line-text">{line.text}</span>
        </li>
      ))}
    </ol>
  );
}
