import { Cpu } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { SelectField } from './form-parts.tsx';
import type { Messages } from './i18n/index.ts';
import { CONVERSATION } from './use-conversation.ts';
import { type Connection, type Models, WrapperClient } from './wrapper.ts';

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
  shown?: number;
}) {
  const client = useMemo(() => new WrapperClient(connection, CONVERSATION), [connection]);
  const [models, setModels] = useState<Models | 'failed' | null>(null);
  const [notKept, setNotKept] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void shown;
    client.models().then(setModels, () => setModels('failed'));
  }, [client, shown]);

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
