import { type HeldKey, MAX_HELD_KEYS } from '@meow/shared/dictation-key.ts';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Progress, ProgressIndicator, ProgressTrack, ProgressValue } from '@ui-sdk/react/progress';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Download, Keyboard, type LucideIcon, Target, TextCursorInput, Zap } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { type Messages, useLanguage, useMessages } from './i18n/index.ts';
import { KeyRecorder } from './key-recorder.ts';
import { onSettingsChanged, writeAppSetting } from './settings.ts';
import {
  cancelDownload,
  downloadModel,
  forLanguage,
  readVoiceSettings,
  removeModel,
  type VoiceModel,
  type VoicePicks,
  type VoiceSettings,
} from './voice-choices.ts';
import { type Connection, readSettings, saveSetting } from './wrapper.ts';

const DOWNLOAD_POLL_MS = 1_000;
const MB = 1_000_000;

function why(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function useVoiceSettings() {
  const t = useMessages();
  const language = useLanguage();
  const [settings, setSettings] = useState<VoiceSettings | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSettings(await readVoiceSettings(language));
    } catch {
      setFailed(t.voiceLoadFailed);
    }
  }, [t, language]);

  useEffect(() => {
    void load();
    return onSettingsChanged(() => void load());
  }, [load]);

  const downloading = settings?.models.some((m) => m.downloaded !== null) ?? false;
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => void load(), DOWNLOAD_POLL_MS);
    return () => clearInterval(timer);
  }, [downloading, load]);

  const change = async (run: () => Promise<void>) => {
    setFailed(null);
    try {
      await run();
    } catch (error) {
      setFailed(t.voiceChangeFailed(why(error)));
    }
    await load();
  };

  const pick = ({ model }: VoicePicks) =>
    change(async () => {
      if (model) await writeAppSetting('transcription_model', model, language);
    });
  return { t, language, settings, failed, change, pick };
}

function Failed({ text }: { text: string | null }) {
  return text ? (
    <p className="settings-note settings-note-failed" role="status">
      {text}
    </p>
  ) : null;
}

export function HearingSection({ connection, shown }: { connection: Connection; shown: number }) {
  const { t, language, settings, failed, change, pick } = useVoiceSettings();
  if (!settings) return <Failed text={failed} />;
  return (
    <>
      <DictationField t={t} connection={connection} shown={shown} />
      <RadioGroup
        className="settings-list"
        aria-label={t.transcription}
        value={settings.model}
        onValueChange={(model) => {
          if (model && model !== settings.model) void pick({ model });
        }}
      >
        {forLanguage(settings.models, language).map((model) => (
          <ModelCard
            key={model.id}
            model={model}
            chosen={model.id === settings.model}
            t={t}
            onDownload={() => change(() => downloadModel(model.id))}
            onCancel={() => change(() => cancelDownload(model.id))}
            onRemove={() => change(() => removeModel(model.id, language))}
          />
        ))}
      </RadioGroup>
      {settings.models.some((m) => m.id === settings.model && !m.installed) ? (
        <p className="settings-note">{t.modelChosenMissing}</p>
      ) : null}
      <Failed text={failed} />
    </>
  );
}

function DictationField({ t, connection, shown }: { t: Messages; connection: Connection; shown: number }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    const read = () => void readSettings(connection).then((settings) => setOn(settings?.dictation ?? null));
    read();
    return onSettingsChanged(read);
  }, [connection, shown]);

  return (
    <>
      <Field className="form-field form-toggle">
        <Switch
          checked={on === true}
          disabled={on === null}
          onCheckedChange={async (next) => {
            const saved = await saveSetting(connection, 'dictation', next);
            if (saved && 'value' in saved) {
              setOn(saved.value);
              setFailed(null);
            } else setFailed(saved?.error ?? t.setupNotKept);
          }}
        >
          <SwitchThumb />
        </Switch>
        <FieldLabel>
          <TextCursorInput size={14} aria-hidden />
          {t.dictationOn}
        </FieldLabel>
      </Field>
      <DictationKeyField t={t} connection={connection} shown={shown} />
      <p className="settings-note">{t.dictationNote}</p>
      <Failed text={failed} />
    </>
  );
}

function DictationKeyField({ t, connection, shown }: { t: Messages; connection: Connection; shown: number }) {
  const [keys, setKeys] = useState<HeldKey[] | null>(null);
  const [recording, setRecording] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    const read = () => void readSettings(connection).then((settings) => setKeys(settings?.dictation_key ?? null));
    read();
    return onSettingsChanged(read);
  }, [connection, shown]);

  useEffect(() => {
    if (!recording) return;
    const recorder = new KeyRecorder();
    const settle = async (recorded: ReturnType<KeyRecorder['down']>) => {
      if (recorded === null) return;
      setRecording(false);
      if (recorded === 'cancel') return setFailed(null);
      if (recorded === 'notModifier') return setFailed(t.dictationKeyNotModifier);
      if (recorded === 'tooMany') return setFailed(t.dictationKeyTooMany(MAX_HELD_KEYS));
      const saved = await saveSetting(connection, 'dictation_key', recorded.keys);
      if (saved && 'value' in saved) {
        setKeys(saved.value);
        setFailed(null);
      } else setFailed(saved?.error ?? t.setupNotKept);
    };
    const down = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      void settle(recorder.down(event.code));
    };
    const up = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      void settle(recorder.up(event.code));
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, [recording, connection, t]);

  return (
    <>
      <Field className="form-field">
        <FieldLabel>
          <Keyboard size={14} aria-hidden />
          {t.dictationKey}
        </FieldLabel>
        <div className="dictation-key">
          <span aria-live="polite">
            {recording ? t.dictationKeyRecording : keys ? keys.map((key) => t.heldKey(key)).join(' + ') : ''}
          </span>
          <Button
            type="button"
            disabled={keys === null}
            aria-pressed={recording}
            onClick={(event) => {
              event.currentTarget.blur();
              setFailed(null);
              setRecording((now) => !now);
            }}
          >
            {t.dictationKeyChange}
          </Button>
        </div>
      </Field>
      <Failed text={failed} />
    </>
  );
}

type ModelAct = 'download' | 'cancel' | 'remove';

function ModelCard({
  model,
  chosen,
  t,
  onDownload,
  onCancel,
  onRemove,
}: {
  model: VoiceModel;
  chosen: boolean;
  t: Messages;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  return (
    <ChoiceCard
      id={model.id}
      name={model.name}
      sub={model.system ? t.modelBuiltIn : t.modelSize(model.diskMb)}
      chosen={chosen}
      ready={model.installed}
      t={t}
    >
      <span className="model-scores" role="img" aria-label={t.modelStars(model.accuracy, model.speed)}>
        <Score icon={Target} value={model.accuracy} />
        <Score icon={Zap} value={model.speed} />
      </span>
      {model.system ? (
        model.unavailable ? (
          <span className="settings-note settings-note-failed">{t.modelUnavailable(model.unavailable)}</span>
        ) : null
      ) : (
        <ModelDownload
          model={model}
          chosen={chosen}
          t={t}
          onAct={(act) => (act === 'download' ? onDownload() : act === 'cancel' ? onCancel() : onRemove())}
        />
      )}
    </ChoiceCard>
  );
}

export function ChoiceCard({
  id,
  name,
  sub,
  chosen,
  ready,
  t,
  children,
}: {
  id: string;
  name: string;
  sub: string;
  chosen: boolean;
  ready: boolean;
  t: Messages;
  children?: ReactNode;
}) {
  return (
    <div className="settings-card model-card" data-chosen={chosen ? '' : undefined}>
      <label className="settings-row">
        <span className="settings-inline">
          <Radio value={id} disabled={!ready} aria-label={t.modelChoose(name)}>
            <RadioIndicator />
          </Radio>
          <strong>{name}</strong>
        </span>
        <span className="settings-sub">{sub}</span>
      </label>
      {children}
    </div>
  );
}

function ModelDownload({
  model,
  chosen,
  t,
  onAct,
}: {
  model: VoiceModel;
  chosen: boolean;
  t: Messages;
  onAct: (act: ModelAct) => void;
}) {
  return (
    <>
      {model.downloaded !== null ? (
        <div className="settings-row">
          <Progress
            className="model-download"
            max={model.downloadMb}
            value={Math.round(model.downloaded / MB)}
            format={(mb) => `${mb} / ${model.downloadMb} MB`}
            aria-label={t.modelDownloading(Math.round(model.downloaded / MB), model.downloadMb)}
          >
            <ProgressValue />
            <ProgressTrack>
              <ProgressIndicator />
            </ProgressTrack>
          </Progress>
          <Button type="button" onClick={() => onAct('cancel')}>
            {t.modelCancel}
          </Button>
        </div>
      ) : model.installed ? (
        chosen ? null : (
          <div className="settings-row">
            <span />
            <Button type="button" onClick={() => onAct('remove')}>
              {t.modelRemove}
            </Button>
          </div>
        )
      ) : (
        <div className="settings-row">
          <span />
          <Button type="button" className="with-icon" onClick={() => onAct('download')}>
            <Download size={14} aria-hidden />
            {t.modelDownload}
          </Button>
        </div>
      )}
      {model.error ? <span className="settings-note settings-note-failed">{t.modelFailed(model.error)}</span> : null}
    </>
  );
}

function Score({ icon: Icon, value }: { icon: LucideIcon; value: number }) {
  return (
    <span className="score" aria-hidden>
      <Icon size={12} />
      {[1, 2, 3, 4, 5].map((dot) => (
        <i key={dot} data-on={dot <= value ? '' : undefined} />
      ))}
    </span>
  );
}
