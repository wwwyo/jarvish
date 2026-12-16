import { Cpu, Gauge } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { SelectField } from './form-parts.tsx';
import type { Messages } from './i18n/index.ts';
import { CONVERSATION } from './use-conversation.ts';
import { type Connection, type Models, WrapperClient } from './wrapper.ts';

const DEFAULT_MODEL = '(default)';
const DEFAULT_EFFORT = '(default)';

export function ModelField({
  connection,
  t,
  label,
  shown = 0,
  withEffort = false,
}: {
  connection: Connection;
  t: Messages;
  label: string;
  shown?: number;
  withEffort?: boolean;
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
  const keep = async (save: Promise<boolean>) => {
    setSaving(true);
    const kept = await save.catch(() => false);
    setNotKept(!kept);
    if (kept) setModels(await client.models().catch(() => models));
    setSaving(false);
  };
  const description = notKept ? (
    <span className="error">{t.setupNotKept}</span>
  ) : models.pending ? (
    t.fromNextMessage
  ) : undefined;
  const showEffort = withEffort && models.efforts.length > 0;
  return (
    <>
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
        onPick={(value) => void keep(client.setModel(value === DEFAULT_MODEL ? null : value))}
        description={showEffort ? undefined : description}
      />
      {showEffort && (
        <SelectField
          label={
            <>
              <Gauge size={14} aria-hidden />
              {t.effort}
            </>
          }
          value={models.effort ?? DEFAULT_EFFORT}
          disabled={saving}
          choices={[
            { value: DEFAULT_EFFORT, label: t.effortDefault },
            ...models.efforts.map((effort) => ({ value: effort, label: t.effortLevel(effort) })),
          ]}
          onPick={(value) => {
            const effort = models.efforts.find((level) => level === value) ?? null;
            void keep(client.setEffort(effort));
          }}
          description={description}
        />
      )}
    </>
  );
}
