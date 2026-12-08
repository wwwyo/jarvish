import type { LucideIcon } from 'lucide-react';

import { useMessages, type Word } from './i18n/index.ts';

export function Toggle({
  name,
  icon: Icon,
  pressed,
  onPress,
  className,
}: {
  name: Word;
  icon: LucideIcon;
  pressed: boolean;
  onPress: () => void;
  className?: string;
}) {
  const t = useMessages();
  return (
    <button
      type="button"
      className={className}
      aria-pressed={pressed}
      aria-label={t[name]}
      title={t[name]}
      onClick={onPress}
    >
      <Icon size={14} aria-hidden />
    </button>
  );
}
