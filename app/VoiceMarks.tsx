// Marks that say something about the voice without a sentence: the wave the notch's card shows while there is
// nothing yet to show (Jarvis is listening), and the voice's notes as an icon with a word or two, the whole
// sentence kept for the tooltip and screen readers.
import { CloudOff, Ear, Headphones, type LucideIcon, MicOff, Unplug, VolumeOff } from 'lucide-react';
import type { CSSProperties } from 'react';
import { type Messages, useMessages } from './i18n/index.ts';
import type { VoiceNote } from './use-voice.ts';

const WAVE = [0.3, 0.55, 0.8, 1, 0.8, 0.55, 0.3, 0.55, 0.8, 0.55, 0.3];

/** A slow wave in place of "talk to me, I'm listening". `label` is the sentence for screen readers. */
export function Listening({ label }: { label: string }) {
  return (
    <div className="listening" role="img" aria-label={label} title={label}>
      <Ear size={16} aria-hidden className="listening-ear" />
      <span className="listening-wave" aria-hidden>
        {WAVE.map((weight, index) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of bars
            key={index}
            style={{ '--weight': weight, '--index': index } as CSSProperties}
          />
        ))}
      </span>
    </div>
  );
}

const NOTES: Record<VoiceNote, { icon: LucideIcon; short: keyof Messages }> = {
  voiceCut: { icon: Unplug, short: 'voiceCutShort' },
  noEchoCancelling: { icon: Headphones, short: 'noEchoCancellingShort' },
  micNotAllowed: { icon: MicOff, short: 'micNotAllowedShort' },
  voiceNotJoined: { icon: Unplug, short: 'voiceNotJoinedShort' },
  voiceDownloadFailed: { icon: CloudOff, short: 'voiceDownloadFailedShort' },
  voiceUnsupported: { icon: VolumeOff, short: 'voiceUnsupportedShort' },
};

export function VoiceNoteLine({ note }: { note: VoiceNote }) {
  const t = useMessages();
  const { icon: Icon, short } = NOTES[note];
  const full = t[note] as string;
  return (
    <p className="voice-note" role="status" title={full}>
      <Icon size={13} aria-hidden />
      <span aria-hidden>{t[short] as string}</span>
      <span className="visually-hidden">{full}</span>
    </p>
  );
}
