// The settings window's voice section: the speech recognition model (with its download) and the voice Jarvis
// speaks with. Only the frame for now: the choices are filled in once the voice engine offers them.
import { useMessages } from './i18n/index.ts';

export function VoiceSection() {
  const t = useMessages();
  return (
    <>
      <section className="settings-group" aria-labelledby="voice-transcription">
        <h3 id="voice-transcription">{t.transcription}</h3>
        <p className="settings-sub">{t.transcriptionAbout}</p>
      </section>
      <section className="settings-group" aria-labelledby="voice-speaking">
        <h3 id="voice-speaking">{t.speaking}</h3>
        <p className="settings-sub">{t.speakingAbout}</p>
      </section>
      <p className="settings-empty">{t.voiceSoon}</p>
    </>
  );
}
