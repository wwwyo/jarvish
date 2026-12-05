import type { CSSProperties } from 'react';

const BARS = [0, 1, 2, 3, 4];

export function WaveLoading({ label, small = false }: { label: string; small?: boolean }) {
  const Wave = small ? 'span' : 'div';
  return (
    <Wave className={small ? 'wave-loading wave-loading-small' : 'wave-loading'} role="status" aria-label={label}>
      {BARS.map((index) => (
        <span key={index} style={{ '--index': index } as CSSProperties} />
      ))}
    </Wave>
  );
}
