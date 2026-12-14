import { Button } from '@ui-sdk/react/button';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { ChevronLeft, Eye, EyeOff } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';

import { type Messages, useMessages } from './i18n/index.ts';
import type { SettingsChange } from './wrapper.ts';

export function failureOf(answer: SettingsChange, t: Messages): string | null {
  if ('message' in answer) return null;
  return 'error' in answer ? answer.error : t.changeFailed(answer.status);
}

export function SubPage({
  back,
  onBack,
  title,
  children,
}: {
  back: string;
  onBack: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="sub-page">
      <div className="sub-page-head">
        <button type="button" className="link sub-page-back" aria-label={back} title={back} onClick={onBack}>
          <ChevronLeft size={17} aria-hidden />
        </button>
        <h3 className="sub-page-title">{title}</h3>
      </div>
      {children}
    </div>
  );
}

export function ValueInput({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  const t = useMessages();
  return (
    <PasswordInput value={value} onValueChange={onChange} autoComplete="off">
      <PasswordInputControl placeholder={placeholder} aria-label={label} />
      <PasswordInputToggle aria-label={t.showValue}>
        {(state) => (state.visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />)}
      </PasswordInputToggle>
    </PasswordInput>
  );
}

export function Twice({
  label,
  again,
  onPress,
  disabled = false,
}: {
  label: string;
  again: string;
  onPress: () => unknown;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4_000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      type="button"
      data-variant={armed ? undefined : 'secondary'}
      data-armed={armed ? '' : undefined}
      disabled={disabled}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        void onPress();
      }}
    >
      {armed ? again : label}
    </Button>
  );
}
