// The settings window's transcription and voice tabs: the speech recognition model (with its download), and the
// engine and voice Jarvis speaks with (a speech.cpp engine with the download of its model). The menus come from the hearing and speaking crates through the app's native side
// (app/voice-choices.ts), which keeps the choices in the data folder. Both follow the language the owner picked
// in the general section: only the models, engines and voices that know it show. Models and engines are picked
// from the same cards, each with its download.
import { Button } from '@ui-sdk/react/button';
import { Progress, ProgressIndicator, ProgressTrack, ProgressValue } from '@ui-sdk/react/progress';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Check, Download, type LucideIcon, Target, Zap } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { LANGUAGES } from '../src/language.ts';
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

/** How often the section reads the settings again while a model downloads. */
const DOWNLOAD_POLL_MS = 1_000;
const MB = 1_000_000;

/** A language code as the owner reads it: its own name when Jarvis offers it, else the code. */
function languageName(code: string): string {
  return (LANGUAGES as Record<string, string>)[code] ?? code;
}

function why(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The voice settings, read now, again while a model downloads, and after each change. */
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

  // A download is followed by reading the settings again until it ends.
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

/** The transcription tab: the speech recognition model, with its download. */
export function HearingSection() {
  const { t, language, settings, failed, change, pick } = useVoiceSettings();
  if (!settings) return <Failed text={failed} />;
  return (
    <>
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

/** The voice tab: the engine and voice Jarvis speaks with. */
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

/** How fast Jarvis reads aloud, picked as a video player's playback speed is (speech-speed.ts). */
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
        // The field shows only a speed the panel will read: a pick that cannot be kept leaves it as it was.
        const next = nearestSpeed(Number(picked));
        if (keepSpeed(next)) setSpeed(next);
      }}
    />
  );
}

type ModelAct = 'download' | 'cancel' | 'remove';

/** A transcription model to pick: its scores and its download. */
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

/** A speaking engine to pick: macOS's own, or a speech.cpp engine with the download of its model. */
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

/** One card of a radio group: the radio, the name and a short line on the right, then what the card adds. */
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
  /** Can be picked: downloaded, or nothing to download. */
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

/** A model's download: start it, follow it, or remove what was downloaded (never the chosen one's). */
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
  // A speech.cpp engine has no voices to list or play until its model is downloaded.
  const waiting = engine.model !== null && !engine.model.installed;
  const [voices, setVoices] = useState<SpeakingVoice[] | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [sampleFailed, setSampleFailed] = useState(false);
  // The voice whose sample is being made, shown by the wave in its row until it plays.
  const [sampling, setSampling] = useState<string | null>(null);
  const playing = useRef<HTMLAudioElement | null>(null);
  // Each sample asked for gets the next number; only the newest one plays.
  const asked = useRef(0);
  // Another engine was picked: its voice reads a sample once its voices are listed.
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

  // Stops a sample still playing when the section goes away.
  useEffect(() => () => playing.current?.pause(), []);

  const ofLanguage = voices?.filter((v) => v.language === language) ?? [];
  // The chosen voice when it speaks the language, else the first that does (as the voice engine picks it). The
  // engine lists the language's usual voice first (Kyoko in Japanese for macOS), so that is the one shown.
  const voice = ofLanguage.find((v) => v.id === settings.voice) ?? ofLanguage[0];

  // Picking a voice (or another engine) reads a sample with it at once, so the owner hears what they picked. A
  // speech.cpp engine loads its model first, which can take a while: the row shows the wave until it plays.
  const listen = async (id: string) => {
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
      // A sample dropped for a newer one is not a failure.
      if (asked.current === mine) setSampleFailed(true);
    } finally {
      if (asked.current === mine) setSampling(null);
    }
  };

  useEffect(() => {
    if (!sampleNext.current || !voices || !voice) return;
    sampleNext.current = false;
    void listen(voice.id);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Read once the new engine's voices are listed.
  }, [voices, voice?.id]);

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
          {/* One voice a row, the chosen one ticked; picking a row reads a sample with that voice. */}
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

/** A score out of five as five dots, with its mark (accuracy, speed). */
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
