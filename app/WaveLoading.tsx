// What a window shows while what it holds is made: the notch's five bars, rising one after another, in place of a
// word. A window is shown the moment it is asked for (src-tauri/src/views.rs), and this fills it until its content
// comes. The pages beside the panel start with the same bars in their HTML, so they show before the script runs.
import type { CSSProperties } from 'react';

const BARS = [0, 1, 2, 3, 4];

/** The wave, with `label` for screen readers; `small` fits it in a row's mark (a voice's sample being made). */
export function WaveLoading({ label, small = false }: { label: string; small?: boolean }) {
  // Small, it sits inside a row's inline mark, so it is a span there.
  const Wave = small ? 'span' : 'div';
  return (
    <Wave className={small ? 'wave-loading wave-loading-small' : 'wave-loading'} role="status" aria-label={label}>
      {BARS.map((index) => (
        <span key={index} style={{ '--index': index } as CSSProperties} />
      ))}
    </Wave>
  );
}
