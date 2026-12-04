// The assistant's name and how the owner calls it (wrapper/assistant.ts). The name is what the windows call the
// assistant and what it calls itself; the calling is how the owner says it aloud, which the voice is told to hear
// right.
import { Input } from '@ui-sdk/react/input';
import { type ReactNode, useEffect, useState } from 'react';

import { LabeledField } from './form-parts.tsx';
import { changeAssistant, useMessages } from './i18n/index.ts';
import { type AssistantView, type Connection, readAssistant } from './wrapper.ts';

/** The longest name the wrapper keeps. */
const MAX_NAME = 30;

/** Reads the assistant from the wrapper, again each time `shown` changes. */
export function useAssistant(connection: Connection, shown = 0) {
  const [view, setView] = useState<AssistantView | null | 'failed'>(null);
  useEffect(() => {
    void shown;
    let stopped = false;
    readAssistant(connection).then((found) => {
      if (!stopped) setView(found ?? 'failed');
    });
    return () => {
      stopped = true;
    };
  }, [connection, shown]);
  return [view, setView] as const;
}

/**
 * A text field kept when the owner leaves it or presses Return, so nothing half typed is kept while they type.
 * Empty goes back to what was kept.
 */
export function KeptText({
  label,
  description,
  value,
  max,
  onKeep,
}: {
  label: ReactNode;
  description?: ReactNode;
  value: string;
  max: number;
  onKeep: (next: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const keep = () => {
    const next = text.trim();
    if (!next) setText(value);
    else if (next !== value) onKeep(next);
  };
  return (
    <LabeledField label={label} description={description}>
      <Input
        value={text}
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

/** The name and the calling, on one card in the settings window's general section. */
export function AssistantFields({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [view, setView] = useAssistant(connection, shown);
  const [failed, setFailed] = useState(false);
  if (view === null) return null;
  if (view === 'failed') return <p className="error">{t.assistantUnreadable}</p>;
  const keep = async (change: { name: string } | { calling: string }) => {
    const kept = await changeAssistant(connection, change);
    setFailed(kept === null);
    if (kept) setView(kept);
  };
  return (
    <div className="grouped-form assistant-card">
      <KeptText label={t.assistantName} value={view.name} max={MAX_NAME} onKeep={(name) => void keep({ name })} />
      <KeptText
        label={t.assistantCalling}
        description={failed ? <span className="settings-note-failed">{t.setupNotKept}</span> : undefined}
        value={view.calling}
        max={MAX_NAME}
        onKeep={(calling) => void keep({ calling })}
      />
    </div>
  );
}
