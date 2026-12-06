import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Building2, Radio, SquareKanban } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';

import { LabeledField } from './form-parts.tsx';
import { useMessages } from './i18n/index.ts';
import { type BoardChange, type BoardView, type Connection, readBoard, saveBoard } from './wrapper.ts';

const POLL_MS = 3_000;

export function BoardSection({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [view, setView] = useState<BoardView | 'failed' | null>(null);
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    let stopped = false;
    const read = () =>
      readBoard(connection).then((read) => {
        if (!stopped) setView((before) => read ?? (before === null ? 'failed' : before));
      });
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [connection, shown]);

  if (view === null) return null;
  if (view === 'failed') return <p className="error">{t.boardUnreadable}</p>;

  const change = async (next: BoardChange) => {
    const kept = await saveBoard(connection, next);
    setRefused(kept === null);
    if (kept) setView(kept);
  };

  return (
    <>
      <Field className="form-field form-toggle">
        <Switch checked={view.on} onCheckedChange={(on) => void change({ on })}>
          <SwitchThumb />
        </Switch>
        <FieldLabel>
          <SquareKanban size={14} aria-hidden />
          {t.boardOn}
        </FieldLabel>
      </Field>
      <Field className="form-field form-toggle">
        <FieldLabel>
          <Radio size={14} aria-hidden />
          {t.boardState(view.state)}
        </FieldLabel>
        {view.handle ? <code>@{view.handle}</code> : null}
      </Field>
      <OptionalText
        label={
          <>
            <Building2 size={14} aria-hidden />
            {t.boardTeam}
          </>
        }
        value={view.team}
        placeholder={view.linkedTeam ?? ''}
        max={100}
        onKeep={(team) => void change({ team })}
      />
      <OptionalText
        label={
          <>
            <SquareKanban size={14} aria-hidden />
            {t.boardName}
          </>
        }
        value={view.name}
        placeholder={t.boardNameDefault}
        max={64}
        onKeep={(name) => void change({ name })}
      />
      {refused ? <p className="settings-note-failed">{t.setupNotKept}</p> : null}
    </>
  );
}

function OptionalText({
  label,
  value,
  placeholder,
  max,
  onKeep,
}: {
  label: ReactNode;
  value: string | null;
  placeholder: string;
  max: number;
  onKeep: (next: string | null) => void;
}) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  const keep = () => {
    const next = text.trim() || null;
    if (next !== value) onKeep(next);
  };
  return (
    <LabeledField label={label}>
      <Input
        value={text}
        placeholder={placeholder}
        maxLength={max}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={keep}
        onKeyDown={(event) => {
          if (event.key === 'Enter') keep();
        }}
      />
    </LabeledField>
  );
}
