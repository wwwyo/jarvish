// The wave the notch's card shows while there is nothing yet to show (Jarvis is listening), in place of a sentence.
import { Ear } from 'lucide-react';
import type { CSSProperties } from 'react';

const WAVE = [0.3, 0.55, 0.8, 1, 0.8, 0.55, 0.3, 0.55, 0.8, 0.55, 0.3];

/** A slow wave in place of "talk to me, I'm listening". `label` is the sentence for screen readers. */
export function Listening({ label }: { label: string }) {
  return (
    <div className="listening" role="img" aria-label={label}>
      <Ear size={16} aria-hidden className="listening-ear" />
      <span className="listening-wave" aria-hidden>
        {WAVE.map((weight, index) => (
          <span
            // A fixed row of bars.
            key={index}
            style={{ '--weight': weight, '--index': index } as CSSProperties}
          />
        ))}
      </span>
    </div>
  );
}
