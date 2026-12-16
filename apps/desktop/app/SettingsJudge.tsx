import { COMMAND_MODEL_IDS, COMMAND_MODELS, type CommandModel } from '@meow/shared/command-model.ts';
import { Button } from '@ui-sdk/react/button';
import { RadioGroup } from '@ui-sdk/react/radio';
import { KeyRound } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { type Messages, useMessages } from './i18n/index.ts';
import { failureOf, Twice, ValueInput } from './settings-parts.tsx';
import { onSettingsChanged } from './settings.ts';
import { ChoiceCard } from './SettingsVoice.tsx';
import type { Connection, SettingsChange, SettingsClient } from './wrapper.ts';
import { readSettings, saveSetting } from './wrapper.ts';

interface Judge {
  model: CommandModel;
  keys: ReadonlySet<string>;
}

export function JudgeSection({
  connection,
  client,
  shown,
}: {
  connection: Connection;
  client: SettingsClient;
  shown: number;
}) {
  const t = useMessages();
  const [judge, setJudge] = useState<Judge | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [settings, view] = await Promise.all([readSettings(connection), client.read()]);
      setJudge({
        model: settings?.command_model ?? COMMAND_MODEL_IDS[0],
        keys: new Set(view.secrets.map((secret) => secret.name)),
      });
    } catch (error) {
      console.warn('[jarvis] settings:', error);
      setNote(t.settingsUnreadable);
    }
  }, [client, connection, t]);

  useEffect(() => {
    void shown;
    void load();
    return onSettingsChanged(() => void load());
  }, [load, shown]);

  const change = async (made: Promise<SettingsChange>) => {
    try {
      const failure = failureOf(await made, t);
      setNote(failure);
      await load();
      return failure === null;
    } catch (error) {
      console.warn('[jarvis] settings:', error);
      setNote(t.failed);
      return false;
    }
  };

  const pick = async (model: CommandModel) => {
    const saved = await saveSetting(connection, 'command_model', model);
    setNote(saved && 'value' in saved ? null : (saved?.error ?? t.setupNotKept));
    await load();
  };

  if (!judge) return <Note text={note} />;
  return (
    <>
      <p className="settings-sub">{t.judgeLead}</p>
      <RadioGroup
        className="settings-list"
        aria-label={t.judgeModels}
        value={judge.model}
        onValueChange={(model) => {
          const picked = COMMAND_MODEL_IDS.find((id) => id === model);
          if (picked && picked !== judge.model) void pick(picked);
        }}
      >
        {COMMAND_MODEL_IDS.map((id) => (
          <ChoiceCard
            key={id}
            id={id}
            name={COMMAND_MODELS[id].name}
            sub={COMMAND_MODELS[id].maker}
            chosen={id === judge.model}
            ready
            t={t}
          >
            <KeyField
              name={COMMAND_MODELS[id].key}
              kept={judge.keys.has(COMMAND_MODELS[id].key)}
              t={t}
              onSave={(value) => change(client.setSecret(COMMAND_MODELS[id].key, value))}
              onRemove={() => change(client.removeSecret(COMMAND_MODELS[id].key))}
            />
          </ChoiceCard>
        ))}
      </RadioGroup>
      <Note text={note} />
    </>
  );
}

function KeyField({
  name,
  kept,
  t,
  onSave,
  onRemove,
}: {
  name: string;
  kept: boolean;
  t: Messages;
  onSave: (value: string) => Promise<boolean>;
  onRemove: () => Promise<boolean>;
}) {
  const [value, setValue] = useState('');
  return (
    <form
      className="judge-key"
      onSubmit={async (event) => {
        event.preventDefault();
        if (value !== '' && (await onSave(value))) setValue('');
      }}
    >
      <span className={kept ? 'settings-sub' : 'settings-sub settings-warning'}>
        <KeyRound size={12} aria-hidden />
        {kept ? t.judgeKeyKept(name) : t.judgeKeyMissing(name)}
      </span>
      <div className="settings-row">
        <ValueInput
          value={value}
          onChange={setValue}
          placeholder={kept ? t.keptValue : t.judgeKeyPlaceholder}
          label={t.secretValueOf(name)}
        />
        <Button type="submit" disabled={value === ''}>
          {t.save}
        </Button>
        {kept ? <Twice label={t.remove} again={t.removeAgain} onPress={onRemove} /> : null}
      </div>
    </form>
  );
}

function Note({ text }: { text: string | null }) {
  return text ? (
    <p className="settings-note settings-note-failed" role="status">
      {text}
    </p>
  ) : null;
}
