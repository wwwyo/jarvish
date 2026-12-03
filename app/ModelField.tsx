// The model Jarvis thinks with, for the panel's conversation: a menu in the first-run steps' agent step and in the
// settings window's Agent tab. The notch shows how full the context is, not the model; the model is picked here.
// A pick is used from the next message on (the wrapper restarts the harness with it).
import { Cpu } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { SelectField } from './form-parts.tsx';
import type { Messages } from './i18n/index.ts';
import { CONVERSATION } from './use-conversation.ts';
import { type Connection, type Models, WrapperClient } from './wrapper.ts';

/**
 * The menu's value for the model the harness picks itself. Not a model id: ids have no parentheses, and an empty
 * value would read as no pick to the menu.
 */
const DEFAULT_MODEL = '(default)';

export function ModelField({
  connection,
  t,
  label,
  shown = 0,
}: {
  connection: Connection;
  t: Messages;
  label: string;
  /** Changes each time the settings window is shown, so the list is read again. */
  shown?: number;
}) {
  const client = useMemo(() => new WrapperClient(connection, CONVERSATION), [connection]);
  const [models, setModels] = useState<Models | 'failed' | null>(null);
  const [notKept, setNotKept] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // `shown` only makes the list read again.
    void shown;
    client.models().then(setModels, () => setModels('failed'));
  }, [client, shown]);

  // While a pick waits for the next message, read again now and then, so 「次の発言から」 goes once it is used.
  const pending = models !== null && models !== 'failed' && models.pending;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      client.models().then(setModels, () => undefined);
    }, 5_000);
    return () => clearInterval(timer);
  }, [client, pending]);

  if (models === null || models === 'failed' || models.choices.length === 0) return null;
  return (
    <SelectField
      label={
        <>
          <Cpu size={14} aria-hidden />
          {label}
        </>
      }
      value={models.selected ?? DEFAULT_MODEL}
      disabled={saving}
      choices={[
        { value: DEFAULT_MODEL, label: models.defaultLabel },
        ...models.choices.map((choice) => ({ value: choice.id, label: choice.label })),
      ]}
      onPick={async (value) => {
        const picked = value === DEFAULT_MODEL ? null : value;
        // One pick at a time, so an earlier answer never shows over a later pick.
        setSaving(true);
        const kept = await client.setModel(picked).catch(() => false);
        setNotKept(!kept);
        if (kept) setModels(await client.models().catch(() => models));
        setSaving(false);
      }}
      description={
        notKept ? <span className="error">{t.setupNotKept}</span> : models.pending ? t.fromNextMessage : undefined
      }
    />
  );
}
