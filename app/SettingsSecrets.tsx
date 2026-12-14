import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { ChevronRight, KeyRound, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import type { SettingsView } from '../wrapper/events.ts';
import { LabeledField } from './form-parts.tsx';
import { useMessages } from './i18n/index.ts';
import { SECRET_NAME } from './settings-form.ts';
import { failureOf, SubPage, Twice, ValueInput } from './SettingsConnectors.tsx';
import { WaveLoading } from './WaveLoading.tsx';
import type { SettingsChange, SettingsClient } from './wrapper.ts';

type Page = { kind: 'list' } | { kind: 'add' } | { kind: 'secret'; name: string };

export function SecretsSection({ client, shown }: { client: SettingsClient; shown: number }) {
  const t = useMessages();
  const [page, setPage] = useState<Page>({ kind: 'list' });
  const [secrets, setSecrets] = useState<SettingsView['secrets'] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSecrets((await client.read()).secrets);
    } catch (error) {
      console.warn('[jarvis] settings:', error);
      setNote(t.settingsUnreadable);
    }
  }, [client, t]);

  useEffect(() => {
    void shown;
    void load();
  }, [load, shown]);

  const change = useCallback(
    async (made: Promise<SettingsChange>) => {
      try {
        const failure = failureOf(await made, t);
        setNote(failure);
        if (failure === null) await load();
        return failure === null;
      } catch (error) {
        console.warn('[jarvis] settings:', error);
        setNote(t.failed);
        return false;
      }
    },
    [load, t],
  );

  const list = () => {
    setPage({ kind: 'list' });
    setNote(null);
  };

  return (
    <>
      {note ? (
        <p className="settings-note settings-note-failed" role="status">
          {note}
        </p>
      ) : null}
      {!secrets ? (
        <WaveLoading label={t.loading} />
      ) : page.kind === 'add' ? (
        <SubPage back={t.secretsTitle} onBack={list} title={t.addSecret}>
          <SecretForm
            submit={t.add}
            onSave={async (name, value) => {
              const done = await change(client.setSecret(name, value));
              if (done) list();
              return done;
            }}
          />
        </SubPage>
      ) : page.kind === 'secret' ? (
        <SubPage back={t.secretsTitle} onBack={list} title={page.name}>
          <SecretForm
            key={page.name}
            name={page.name}
            submit={t.save}
            onSave={(name, value) => change(client.setSecret(name, value))}
          />
          <div className="sub-page-foot">
            <Twice
              label={t.remove}
              again={t.removeAgain}
              onPress={async () => {
                if (await change(client.removeSecret(page.name))) list();
              }}
            />
          </div>
        </SubPage>
      ) : (
        <>
          <p className="settings-sub">{t.secretsLead}</p>
          {secrets.length === 0 ? (
            <p className="settings-empty">{t.secretsNone}</p>
          ) : (
            <ul className="grouped">
              {secrets.map(({ name }) => (
                <li key={name}>
                  <button
                    type="button"
                    className="grouped-row grouped-link"
                    aria-label={t.secretOpen(name)}
                    onClick={() => {
                      setNote(null);
                      setPage({ kind: 'secret', name });
                    }}
                  >
                    <span className="grouped-mark" aria-hidden>
                      <KeyRound size={15} />
                    </span>
                    <span className="grouped-text">
                      <strong className="secret-name">{name}</strong>
                    </span>
                    <ChevronRight size={15} className="grouped-chevron" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="plugin-actions">
            <Button
              type="button"
              className="with-icon"
              onClick={() => {
                setNote(null);
                setPage({ kind: 'add' });
              }}
            >
              <Plus size={14} aria-hidden />
              {t.addSecret}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

function SecretForm({
  name: kept,
  submit,
  onSave,
}: {
  name?: string;
  submit: string;
  onSave: (name: string, value: string) => Promise<boolean>;
}) {
  const t = useMessages();
  const [name, setName] = useState(kept ?? '');
  const [value, setValue] = useState('');
  const typed = name.trim();
  const ready = SECRET_NAME.test(typed) && value !== '';
  return (
    <form
      className="settings-form grouped-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (ready && (await onSave(typed, value))) setValue('');
      }}
    >
      <LabeledField label={t.name}>
        <Input
          value={name}
          onValueChange={setName}
          placeholder="TOKEN"
          disabled={kept !== undefined}
          autoComplete="off"
          spellCheck={false}
        />
      </LabeledField>
      <LabeledField label={t.secretValue}>
        <ValueInput
          value={value}
          onChange={setValue}
          placeholder={kept ? t.keptValue : ''}
          label={t.secretValueOf(typed || t.secretsTitle)}
        />
      </LabeledField>
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid" disabled={!ready}>
          {submit}
        </Button>
      </div>
    </form>
  );
}
