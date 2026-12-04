// The settings window's transcription and voice tabs: the speech recognition model (with its download), and the
// engine and voice Jarvis speaks with (Style-Bert-VITS2's voices downloaded here too, each with its licence). The menus come from the hearing and speaking crates through the app's native side
// (app/voice-choices.ts), which keeps the choices in the data folder. Both follow the language the owner picked
// in the general section: a model or engine that does not know it cannot be chosen, and only its voices show.
import { Button } from '@ui-sdk/react/button';
import { Progress, ProgressIndicator, ProgressTrack, ProgressValue } from '@ui-sdk/react/progress';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Check, Download, type LucideIcon, Target, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { LANGUAGES } from '../src/language.ts';
import { SelectField } from './form-parts.tsx';
import { type Messages, useLanguage, useMessages } from './i18n/index.ts';
import { keepSpeed, nearestSpeed, readSpeed, speedLabel, SPEEDS } from './speech-speed.ts';
import {
  cancelDownload,
  downloading as isDownloading,
  downloadModel,
  type DownloadVoice,
  knows,
  listVoices,
  picks,
  pickVoice,
  readingVoice,
  readVoiceSettings,
  removeModel,
  sampleVoice,
  type SpeakingEngine,
  type SpeakingVoice,
  type VoiceModel,
  type VoicePicks,
  type VoiceSettings,
} from './voice-choices.ts';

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
      setSettings(await readVoiceSettings());
    } catch {
      setFailed(t.voiceLoadFailed);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  // A download is followed by reading the settings again until it ends.
  const downloading = settings ? isDownloading(settings) : false;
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
        {settings.models.map((model) => (
          <ModelCard
            key={model.id}
            model={model}
            chosen={model.id === settings.model}
            language={language}
            t={t}
            onDownload={() => change(() => downloadModel(model.id))}
            onCancel={() => change(() => cancelDownload(model.id))}
            onRemove={() => change(() => removeModel(model.id))}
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
  // The chosen engine when it speaks the language, else the default (as the voice engine picks it).
  const engine =
    settings.engines.find((e) => e.id === settings.engine && knows(e.languages, language)) ?? settings.engines[0];
  return (
    <>
      <SpeedField t={t} />
      {engine ? (
        <Speaking settings={settings} engine={engine} language={language} t={t} onPick={pick} onChange={change} />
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

function ModelCard({
  model,
  chosen,
  language,
  t,
  onDownload,
  onCancel,
  onRemove,
}: {
  model: VoiceModel;
  chosen: boolean;
  language: string;
  t: Messages;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const fits = knows(model.languages, language);
  return (
    <div className="settings-card model-card" data-chosen={chosen ? '' : undefined}>
      <label className="settings-row">
        <span className="settings-inline">
          <Radio value={model.id} disabled={!model.installed || !fits} aria-label={t.modelChoose(model.name)}>
            <RadioIndicator />
          </Radio>
          <strong>{model.name}</strong>
        </span>
        <span className="settings-sub">{model.system ? t.modelBuiltIn : t.modelSize(model.diskMb)}</span>
      </label>
      <span className="model-scores" role="img" aria-label={t.modelStars(model.accuracy, model.speed)}>
        <Score icon={Target} value={model.accuracy} />
        <Score icon={Zap} value={model.speed} />
      </span>
      {fits ? null : <span className="settings-sub">{t.modelNotForLanguage(languageName(language))}</span>}
      {model.system ? (
        <span className={model.unavailable ? 'settings-note settings-note-failed' : 'settings-sub'}>
          {model.unavailable ? t.modelUnavailable(model.unavailable) : t.modelBuiltInNote}
        </span>
      ) : model.downloaded !== null ? (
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
          <Button type="button" onClick={onCancel}>
            {t.modelCancel}
          </Button>
        </div>
      ) : model.installed ? (
        chosen ? null : (
          <div className="settings-row">
            <span />
            <Button type="button" onClick={onRemove}>
              {t.modelRemove}
            </Button>
          </div>
        )
      ) : (
        <div className="settings-row">
          <span className="settings-sub">{t.modelSize(model.downloadMb)}</span>
          <Button type="button" className="with-icon" onClick={onDownload} disabled={!fits}>
            <Download size={14} aria-hidden />
            {t.modelDownload}
          </Button>
        </div>
      )}
      {model.error ? <span className="settings-note settings-note-failed">{t.modelFailed(model.error)}</span> : null}
    </div>
  );
}

/** Picking a voice reads a sample with it at once, so the owner hears what they picked. */
function useSample(engine: string, t: Messages) {
  const [sampleFailed, setSampleFailed] = useState(false);
  const playing = useRef<HTMLAudioElement | null>(null);

  // Stops a sample still playing when the section goes away.
  useEffect(() => () => playing.current?.pause(), []);

  const listen = async (id: string) => {
    setSampleFailed(false);
    try {
      const wav = await sampleVoice(engine, id, t.speakingSample);
      playing.current?.pause();
      const url = URL.createObjectURL(wav);
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      playing.current = audio;
      await audio.play();
    } catch {
      setSampleFailed(true);
    }
  };
  return { listen, sampleFailed };
}

function Speaking({
  settings,
  engine,
  language,
  t,
  onPick,
  onChange,
}: {
  settings: VoiceSettings;
  engine: SpeakingEngine;
  language: string;
  t: Messages;
  onPick: (choice: VoicePicks) => void;
  onChange: (run: () => Promise<void>) => Promise<void>;
}) {
  return (
    <>
      <SelectField
        label={t.speakingEngine}
        value={engine.id}
        choices={settings.engines.map((e) => ({
          value: e.id,
          label: e.languages ? t.speakingEngineOnly(e.name, e.languages.map(languageName).join(', ')) : e.name,
          disabled: !knows(e.languages, language),
        }))}
        onPick={(picked) => onPick({ engine: picked, voice: undefined })}
        description={engine.localApp ? t.speakingLocalApp(engine.name) : undefined}
      />
      {engine.downloadsVoices ? (
        <DownloadVoices key={engine.id} settings={settings} engine={engine} t={t} onPick={onPick} onChange={onChange} />
      ) : (
        <EngineVoices key={engine.id} settings={settings} engine={engine} language={language} t={t} onPick={onPick} />
      )}
    </>
  );
}

/** The voices an engine has (macOS's, or a running AivisSpeech or VOICEVOX's), a row each. */
function EngineVoices({
  settings,
  engine,
  language,
  t,
  onPick,
}: {
  settings: VoiceSettings;
  engine: SpeakingEngine;
  language: string;
  t: Messages;
  onPick: (choice: VoicePicks) => void;
}) {
  const [voices, setVoices] = useState<SpeakingVoice[] | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const { listen, sampleFailed } = useSample(engine.id, t);

  const loadVoices = useCallback(async () => {
    setVoices(null);
    setUnreachable(false);
    try {
      setVoices(await listVoices(engine.id));
    } catch {
      setUnreachable(true);
    }
  }, [engine.id]);

  useEffect(() => {
    void loadVoices();
  }, [loadVoices]);

  const ofLanguage = voices?.filter((v) => v.language === language) ?? [];
  // The chosen voice when it speaks the language, else the first that does (as the voice engine picks it). The
  // engine lists the language's usual voice first (Kyoko in Japanese for macOS), so that is the one shown.
  const voice = ofLanguage.find((v) => v.id === settings.voice) ?? ofLanguage[0];

  return (
    <>
      {unreachable ? (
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
                  <span className="list-row-check" aria-hidden>
                    {chosen ? <Check size={16} strokeWidth={2.5} /> : null}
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

/** Style-Bert-VITS2's voices: each downloaded here, with its licence, and picked once it is. */
function DownloadVoices({
  settings,
  engine,
  t,
  onPick,
  onChange,
}: {
  settings: VoiceSettings;
  engine: SpeakingEngine;
  t: Messages;
  onPick: (choice: VoicePicks) => void;
  onChange: (run: () => Promise<void>) => Promise<void>;
}) {
  const { listen, sampleFailed } = useSample(engine.id, t);
  const reading = readingVoice(settings);
  return (
    <div className="voice-field">
      <span className="voice-field-label">{t.speakingVoice}</span>
      <RadioGroup
        className="settings-list"
        aria-label={t.speakingVoice}
        value={reading?.id ?? ''}
        onValueChange={(id) => {
          if (!id) return;
          if (id !== reading?.id) onPick({ voice: id });
          void listen(id);
        }}
      >
        {settings.downloadVoices.map((voice) => (
          <DownloadVoiceCard
            key={voice.id}
            voice={voice}
            chosen={voice.id === reading?.id}
            t={t}
            onDownload={() => onChange(() => downloadModel(voice.id))}
            onCancel={() => onChange(() => cancelDownload(voice.id))}
            onRemove={() => onChange(() => removeModel(voice.id))}
          />
        ))}
      </RadioGroup>
      {reading ? null : <p className="settings-note">{t.speakingVoiceDownloadFirst}</p>}
      {sampleFailed ? <span className="settings-note settings-note-failed">{t.speakingSampleFailed}</span> : null}
    </div>
  );
}

function DownloadVoiceCard({
  voice,
  chosen,
  t,
  onDownload,
  onCancel,
  onRemove,
}: {
  voice: DownloadVoice;
  chosen: boolean;
  t: Messages;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const totalMb = Math.ceil((voice.total ?? voice.downloadMb * MB) / MB);
  return (
    <div className="settings-card model-card" data-chosen={chosen ? '' : undefined}>
      <label className="settings-row">
        <span className="settings-inline">
          <Radio value={voice.id} disabled={!voice.installed} aria-label={t.modelChoose(voice.name)}>
            <RadioIndicator />
          </Radio>
          <strong>{voice.name}</strong>
        </span>
      </label>
      <span className="settings-sub">{voice.license}</span>
      {voice.downloaded !== null ? (
        <div className="settings-row">
          <Progress
            className="model-download"
            max={totalMb}
            value={Math.round(voice.downloaded / MB)}
            format={(mb) => `${mb} / ${totalMb} MB`}
            aria-label={t.modelDownloading(Math.round(voice.downloaded / MB), totalMb)}
          >
            <ProgressValue />
            <ProgressTrack>
              <ProgressIndicator />
            </ProgressTrack>
          </Progress>
          <Button type="button" onClick={onCancel}>
            {t.modelCancel}
          </Button>
        </div>
      ) : voice.installed ? (
        chosen ? null : (
          <div className="settings-row">
            <span />
            <Button type="button" onClick={onRemove}>
              {t.modelRemove}
            </Button>
          </div>
        )
      ) : (
        <div className="settings-row">
          <span className="settings-sub">{t.modelSize(voice.downloadMb)}</span>
          <Button type="button" className="with-icon" onClick={onDownload}>
            <Download size={14} aria-hidden />
            {t.modelDownload}
          </Button>
        </div>
      )}
      {voice.error ? <span className="settings-note settings-note-failed">{t.modelFailed(voice.error)}</span> : null}
    </div>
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
