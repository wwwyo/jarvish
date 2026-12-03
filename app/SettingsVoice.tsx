// The settings window's voice section: the speech recognition model (with its download) and the engine and
// voice Jarvis speaks with. The menus come from the hearing and speaking crates through the app's native side
// (app/voice-choices.ts), which keeps the choices in the data folder. Both follow the language the owner picked
// in the general section: a model or engine that does not know it cannot be chosen, and only its voices show.
import { Button } from '@ui-sdk/react/button';
import { Download, Ear, type LucideIcon, Target, Volume2, Zap } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { LANGUAGES } from '../src/language.ts';
import { type Messages, useLanguage, useMessages } from './i18n/index.ts';
import {
  cancelDownload,
  downloadModel,
  knows,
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

export function VoiceSection() {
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

  const pick = (choice: VoicePicks) => settings && change(() => pickVoice(picks(settings, choice)));

  if (!settings) {
    return failed ? <p className="settings-note settings-note-failed">{failed}</p> : null;
  }
  // The chosen engine when it speaks the language, else the default (as the voice engine picks it).
  const engine =
    settings.engines.find((e) => e.id === settings.engine && knows(e.languages, language)) ?? settings.engines[0];

  return (
    <>
      <section className="settings-group" aria-labelledby="voice-transcription">
        <h3 id="voice-transcription" className="with-icon">
          <Ear size={15} aria-hidden />
          {t.transcription}
        </h3>
        <ul className="settings-list">
          {settings.models.map((model) => (
            <ModelCard
              key={model.id}
              model={model}
              chosen={model.id === settings.model}
              language={language}
              t={t}
              onChoose={() => pick({ model: model.id })}
              onDownload={() => change(() => downloadModel(model.id))}
              onCancel={() => change(() => cancelDownload(model.id))}
              onRemove={() => change(() => removeModel(model.id))}
            />
          ))}
        </ul>
        {settings.models.some((m) => m.id === settings.model && !m.installed) ? (
          <p className="settings-note">{t.modelChosenMissing}</p>
        ) : null}
      </section>
      <section className="settings-group" aria-labelledby="voice-speaking">
        <h3 id="voice-speaking" className="with-icon">
          <Volume2 size={15} aria-hidden />
          {t.speaking}
        </h3>
        {engine ? <Speaking settings={settings} engine={engine} language={language} t={t} onPick={pick} /> : null}
      </section>
      {failed ? (
        <p className="settings-note settings-note-failed" role="status">
          {failed}
        </p>
      ) : null}
    </>
  );
}

function ModelCard({
  model,
  chosen,
  language,
  t,
  onChoose,
  onDownload,
  onCancel,
  onRemove,
}: {
  model: VoiceModel;
  chosen: boolean;
  language: string;
  t: Messages;
  onChoose: () => void;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const fits = knows(model.languages, language);
  return (
    <li className="settings-card">
      <label className="settings-row">
        <span className="settings-inline">
          <input
            type="radio"
            name="voice-model"
            checked={chosen}
            disabled={!model.installed || !fits}
            onChange={onChoose}
            aria-label={t.modelChoose(model.name)}
          />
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
          <span className="model-download" role="status">
            <progress max={model.downloadMb} value={Math.round(model.downloaded / MB)} />
            <span className="visually-hidden">
              {t.modelDownloading(Math.round(model.downloaded / MB), model.downloadMb)}
            </span>
            <span aria-hidden>
              {Math.round(model.downloaded / MB)} / {model.downloadMb} MB
            </span>
          </span>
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
    </li>
  );
}

function Speaking({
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
  const engineId = useId();
  const voiceId = useId();
  const [voices, setVoices] = useState<SpeakingVoice[] | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [sampleFailed, setSampleFailed] = useState(false);
  const playing = useRef<HTMLAudioElement | null>(null);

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

  // Stops a sample still playing when the section goes away.
  useEffect(() => () => playing.current?.pause(), []);

  const ofLanguage = voices?.filter((v) => v.language === language) ?? [];
  // The chosen voice when it speaks the language, else the first that does (as the voice engine picks it). The
  // engine lists the language's usual voice first (Kyoko in Japanese for macOS), so that is the one shown.
  const voice = ofLanguage.find((v) => v.id === settings.voice) ?? ofLanguage[0];

  const listen = async () => {
    if (!voice) return;
    setSampleFailed(false);
    try {
      const wav = await sampleVoice(engine.id, voice.id, t.speakingSample);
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

  return (
    <>
      <div className="settings-field">
        <label htmlFor={engineId}>{t.speakingEngine}</label>
        <select
          id={engineId}
          value={engine.id}
          onChange={(event) => onPick({ engine: event.currentTarget.value, voice: undefined })}
        >
          {settings.engines.map((e) => (
            <option key={e.id} value={e.id} disabled={!knows(e.languages, language)}>
              {e.languages ? t.speakingEngineOnly(e.name, e.languages.map(languageName).join(', ')) : e.name}
            </option>
          ))}
        </select>
        {engine.localApp ? <span className="settings-sub">{t.speakingLocalApp(engine.name)}</span> : null}
      </div>
      {unreachable ? (
        <div className="settings-row">
          <span className="settings-note settings-note-failed">{t.speakingUnreachable(engine.name)}</span>
          <Button type="button" onClick={() => void loadVoices()}>
            {t.speakingTryAgain}
          </Button>
        </div>
      ) : voices && ofLanguage.length === 0 ? (
        <p className="settings-note">{t.speakingNoVoices(engine.name, languageName(language))}</p>
      ) : voices ? (
        <div className="settings-field">
          <label htmlFor={voiceId}>{t.speakingVoice}</label>
          <div className="settings-inline">
            <select id={voiceId} value={voice?.id} onChange={(event) => onPick({ voice: event.currentTarget.value })}>
              {ofLanguage.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <Button type="button" onClick={() => void listen()}>
              {t.speakingListen}
            </Button>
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
