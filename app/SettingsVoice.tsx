import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Progress, ProgressIndicator, ProgressTrack, ProgressValue } from '@ui-sdk/react/progress';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Check, Download, type LucideIcon, Target, TextCursorInput, Zap } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { LANGUAGES } from '../src/language.ts';
import { keepDictationOn, readDictationOn } from './dictation.ts';
import { SelectField } from './form-parts.tsx';
import { type Messages, useLanguage, useMessages } from './i18n/index.ts';
import { keepSpeed, nearestSpeed, readSpeed, speedLabel, SPEEDS } from './speech-speed.ts';
import {
  cancelDownload,
  downloadModel,
  engineFor,
  type EngineModel,
  forLanguage,
  listVoices,
  picks,
  pickVoice,
  readVoiceSettings,
  removeModel,
  sampleVoice,
  type SpeakingEngine,
  type SpeakingVoice,
  type VoiceModel,
  type VoicePicks,
  type VoiceSettings,
} from './voice-choices.ts';
import { WaveLoading } from './WaveLoading.tsx';

const DOWNLOAD_POLL_MS = 1_000;
const MB = 1_000_000;

function languageName(code: string): string {
  return (LANGUAGES as Record<string, string>)[code] ?? code;
}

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
  }, [load]);

  const downloading =
    (settings?.models.some((m) => m.downloaded !== null) ||
      settings?.engines.some((e) => e.model?.downloaded != null)) ??
    false;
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

  const pick = (choice: VoicePicks) => settings && change(() => pickVoice(picks(settings, choice)));
  return { t, language, settings, failed, change, pick };
}

function Failed({ text }: { text: string | null }) {
  return text ? (
    <p className="settings-note settings-note-failed" role="status">
      {text}
    </p>
  ) : null;
}

export function HearingSection() {
  const { t, language, settings, failed, change, pick } = useVoiceSettings();
  if (!settings) return <Failed text={failed} />;
  return (
    <>
      <DictationField t={t} />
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

export function SpeakingSection() {
  const { t, language, settings, failed, change, pick } = useVoiceSettings();
  if (!settings) return <Failed text={failed} />;
  const engine = engineFor(settings, language);
  return (
    <>
      <SpeedField t={t} />
      {engine ? (
        <Speaking
          settings={settings}
          engine={engine}
          language={language}
          t={t}
          onPick={pick}
          onModel={(act, id) =>
            change(() =>
              act === 'download'
                ? downloadModel(id)
                : act === 'cancel'
                  ? cancelDownload(id)
                  : removeModel(id, language),
            )
          }
        />
      ) : null}
      <Failed text={failed} />
    </>
  );
}

function DictationField({ t }: { t: Messages }) {
  const [on, setOn] = useState(readDictationOn);
  return (
    <>
      <Field className="form-field form-toggle">
        <Switch
          checked={on}
          onCheckedChange={(next) => {
            if (keepDictationOn(next)) setOn(next);
          }}
        >
          <SwitchThumb />
        </Switch>
        <FieldLabel>
          <TextCursorInput size={14} aria-hidden />
          {t.dictationOn}
        </FieldLabel>
      </Field>
      <p className="settings-note">{t.dictationNote}</p>
    </>
  );
}

function SpeedField({ t }: { t: Messages }) {
  const [speed, setSpeed] = useState(readSpeed);
  return (
    <SelectField
      label={t.speechSpeed}
      value={String(speed)}
      choices={SPEEDS.map((choice) => ({
        value: String(choice),
        label: choice === 1 ? `${speedLabel(choice)} (${t.speechSpeedNormal})` : speedLabel(choice),
      }))}
      onPick={(picked) => {
        const next = nearestSpeed(Number(picked));
        if (keepSpeed(next)) setSpeed(next);
      }}
    />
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

function EngineCard({
  engine,
  chosen,
  t,
  onAct,
}: {
  engine: SpeakingEngine;
  chosen: boolean;
  t: Messages;
  onAct: (act: ModelAct) => void;
}) {
  const model = engine.model;
  return (
    <ChoiceCard
      id={engine.id}
      name={engine.name}
      sub={model ? t.modelSize(model.downloadMb) : t.modelBuiltIn}
      chosen={chosen}
      ready={model?.installed ?? true}
      t={t}
    >
      {model ? (
        <>
          <span className="settings-sub">{model.license}</span>
          <ModelDownload model={model} chosen={chosen} t={t} onAct={onAct} />
        </>
      ) : null}
    </ChoiceCard>
  );
}

function ChoiceCard({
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
  model: EngineModel;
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

function Speaking({
  settings,
  engine,
  language,
  t,
  onPick,
  onModel,
}: {
  settings: VoiceSettings;
  engine: SpeakingEngine;
  language: string;
  t: Messages;
  onPick: (choice: VoicePicks) => void;
  onModel: (act: ModelAct, id: string) => void;
}) {
  const waiting = engine.model !== null && !engine.model.installed;
  const [voices, setVoices] = useState<SpeakingVoice[] | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [sampleFailed, setSampleFailed] = useState(false);
  const [sampling, setSampling] = useState<string | null>(null);
  const playing = useRef<HTMLAudioElement | null>(null);
  const asked = useRef(0);
  const sampleNext = useRef(false);

  const loadVoices = useCallback(async () => {
    setVoices(null);
    setUnreachable(false);
    if (waiting) return;
    try {
      setVoices(await listVoices(engine.id));
    } catch {
      setUnreachable(true);
    }
  }, [engine.id, waiting]);

  useEffect(() => {
    void loadVoices();
  }, [loadVoices]);

  useEffect(() => () => playing.current?.pause(), []);

  const ofLanguage = voices?.filter((v) => v.language === language) ?? [];
  const voice = ofLanguage.find((v) => v.id === settings.voice) ?? ofLanguage[0];

  const listen = useCallback(
    async (id: string) => {
      const mine = ++asked.current;
      setSampleFailed(false);
      setSampling(id);
      playing.current?.pause();
      try {
        const wav = await sampleVoice(engine.id, id, t.speakingSample);
        if (asked.current !== mine) return;
        const url = URL.createObjectURL(wav);
        const audio = new Audio(url);
        audio.onended = () => URL.revokeObjectURL(url);
        playing.current = audio;
        await audio.play();
      } catch {
        if (asked.current === mine) setSampleFailed(true);
      } finally {
        if (asked.current === mine) setSampling(null);
      }
    },
    [engine.id, t.speakingSample],
  );

  const voiceId = voice?.id;
  useEffect(() => {
    if (!sampleNext.current || !voices || !voiceId) return;
    sampleNext.current = false;
    void listen(voiceId);
  }, [voices, voiceId, listen]);

  return (
    <>
      <div className="voice-field">
        <span className="voice-field-label">{t.speakingEngine}</span>
        <RadioGroup
          className="settings-list"
          aria-label={t.speakingEngine}
          value={engine.id}
          onValueChange={(picked) => {
            if (!picked || picked === engine.id) return;
            sampleNext.current = true;
            onPick({ engine: picked, voice: undefined });
          }}
        >
          {forLanguage(settings.engines, language).map((e) => (
            <EngineCard
              key={e.id}
              engine={e}
              chosen={e.id === engine.id}
              t={t}
              onAct={(act) => onModel(act, e.model!.id)}
            />
          ))}
        </RadioGroup>
      </div>
      {waiting ? null : unreachable ? (
        <div className="settings-row">
          <span className="settings-note settings-note-failed">{t.speakingUnreachable(engine.name)}</span>
          <Button type="button" onClick={() => void loadVoices()}>
            {t.speakingTryAgain}
          </Button>
        </div>
      ) : voices && ofLanguage.length === 0 ? (
        <p className="settings-note">{t.speakingNoVoices(engine.name, languageName(language))}</p>
      ) : voices && voice ? (
        <div className="voice-field">
          <span className="voice-field-label">{t.speakingVoice}</span>
          <div className="row-list voice-list" role="radiogroup" aria-label={t.speakingVoice}>
            {ofLanguage.map((v) => {
              const chosen = v.id === voice.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  role="radio"
                  aria-checked={chosen}
                  className="list-row voice-row"
                  data-picked={chosen ? '' : undefined}
                  onClick={() => {
                    if (!chosen) onPick({ voice: v.id });
                    void listen(v.id);
                  }}
                >
                  <span className="list-row-text">
                    <strong>{v.name}</strong>
                  </span>
                  <span className="list-row-check">
                    {sampling === v.id ? (
                      <WaveLoading label={t.speakingSampleLoading} small />
                    ) : chosen ? (
                      <Check size={16} strokeWidth={2.5} aria-hidden />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          {sampleFailed ? <span className="settings-note settings-note-failed">{t.speakingSampleFailed}</span> : null}
        </div>
      ) : null}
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
