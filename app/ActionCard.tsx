import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { Check, CheckCheck, Ear, Eye, EyeOff, ShieldQuestion, Sparkles, X } from 'lucide-react';
import { useState } from 'react';

import { DENY, formValues } from '../wrapper/answers.ts';
import type { ActionField } from '../wrapper/events.ts';
import { BESIDE_CARD_ID } from './action-stack.ts';
import type { OpenAction } from './conversation.ts';
import { useMessages } from './i18n/index.ts';

export function ActionCard({
  action,
  work,
  onAnswer,
  onTyping,
}: {
  action: OpenAction;
  work?: string;
  onAnswer: (choice: string, values?: Record<string, string>) => Promise<boolean>;
  onTyping?: () => void;
}) {
  const t = useMessages();
  const [sending, setSending] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = action.fields ?? [];
  const sends = (choice: string) => fields.length > 0 && choice !== DENY;
  const ready =
    fields.length === 0 ||
    formValues(action, action.options.find((option) => sends(option.id))?.id ?? DENY, values) !== null;
  const pick = async (choice: string) => {
    setSending(true);
    setUnsent(false);
    try {
      if (!sends(choice)) await onAnswer(choice);
      else if (await onAnswer(choice, values)) setValues({});
    } catch {
      setUnsent(true);
    } finally {
      setSending(false);
    }
  };
  const permission = action.kind === 'permission';
  const Kind = permission ? ShieldQuestion : Sparkles;
  return (
    <section className={`action action-${action.kind}`} aria-label={t.actionLabel}>
      {work ? <p className="action-work">{work}</p> : null}
      <div className="action-head">
        <span className="action-kind" role="img" aria-label={permission ? t.actionPermission : t.actionQuestion}>
          <Kind size={16} aria-hidden />
        </span>
        <p className="action-question">{action.question}</p>
      </div>
      {action.detail ? <pre className="action-detail">{action.detail}</pre> : null}
      {fields.length > 0 ? (
        <form
          className="action-fields"
          onPointerDownCapture={onTyping}
          onFocusCapture={onTyping}
          onSubmit={(event) => {
            event.preventDefault();
            const send = action.options.find((option) => sends(option.id));
            if (send && ready && !sending) void pick(send.id);
          }}
        >
          {fields.map((field) => (
            <ActionFieldInput
              key={field.id}
              field={field}
              value={values[field.id] ?? ''}
              disabled={sending}
              onChange={(value) => setValues((before) => ({ ...before, [field.id]: value }))}
            />
          ))}
          <button type="submit" hidden aria-hidden tabIndex={-1} />
        </form>
      ) : null}
      <div className="action-options">
        {action.options.map((option) =>
          permission && (option.id === 'allow' || option.id === 'always' || option.id === 'deny') ? (
            <Button
              key={option.id}
              disabled={sending || (sends(option.id) && !ready)}
              className="with-icon"
              data-variant={option.id === 'allow' ? undefined : 'secondary'}
              onClick={() => pick(option.id)}
            >
              {option.id === 'allow' ? (
                <Check size={14} aria-hidden />
              ) : option.id === 'always' ? (
                <CheckCheck size={14} aria-hidden />
              ) : (
                <X size={14} aria-hidden />
              )}
              {option.id === 'allow' ? t.allowOption : option.id === 'always' ? t.alwaysOption : t.denyOption}
            </Button>
          ) : (
            <Button
              key={option.id}
              disabled={sending || (sends(option.id) && !ready)}
              className="with-icon action-choice"
              data-variant={permission || (fields.length > 0 && option.id === DENY) ? 'secondary' : undefined}
              onClick={() => pick(option.id)}
            >
              {option.label}
            </Button>
          ),
        )}
      </div>
      {unsent ? (
        <p className="action-hint action-unsent" role="alert">
          {t.answerNotSent}
        </p>
      ) : null}
      {action.retry ? (
        <p className="action-hint with-icon">
          <Ear size={13} aria-hidden />
          {t.retried(action.retry.heard, action.retry.message)}
        </p>
      ) : null}
    </section>
  );
}

export function ActionRows({
  actions,
  works,
  picked,
  onPick,
}: {
  actions: readonly OpenAction[];
  works: (action: OpenAction) => string | undefined;
  picked: string | null;
  onPick: (actionId: string) => void;
}) {
  const t = useMessages();
  if (actions.length === 0) return null;
  return (
    <ul className="inbox-items action-rows" aria-label={t.actionsAsking}>
      {actions.map((action) => {
        const permission = action.kind === 'permission';
        const Kind = permission ? ShieldQuestion : Sparkles;
        const shown = picked === action.actionId;
        return (
          <li key={action.actionId} className="inbox-item" data-shown={shown ? '' : undefined}>
            <button
              type="button"
              className="inbox-item-pick"
              aria-expanded={shown}
              aria-controls={shown ? BESIDE_CARD_ID : undefined}
              onClick={() => onPick(action.actionId)}
            >
              <span className="past-action-kind" aria-hidden>
                <Kind size={14} />
              </span>
              <span className="inbox-item-text">
                <span className="inbox-item-title">{action.question}</span>
                <span className="inbox-item-meta">
                  {works(action) ?? (permission ? t.actionPermission : t.actionQuestion)}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function ActionFieldInput({
  field,
  value,
  disabled,
  onChange,
}: {
  field: ActionField;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const t = useMessages();
  return (
    <Field className="action-field" name={field.id}>
      <FieldLabel>{field.label}</FieldLabel>
      {field.type === 'secret' ? (
        <PasswordInput value={value} onValueChange={onChange} disabled={disabled} autoComplete="off">
          <PasswordInputControl spellCheck={false} />
          <PasswordInputToggle aria-label={t.showValue}>
            {(state) => (state.visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />)}
          </PasswordInputToggle>
        </PasswordInput>
      ) : field.type === 'choice' ? (
        <div className="action-field-choices" role="radiogroup" aria-label={field.label}>
          {(field.choices ?? []).map((choice) => (
            <Button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={value === choice.id}
              disabled={disabled}
              data-variant={value === choice.id ? undefined : 'secondary'}
              onClick={() => onChange(value === choice.id && !field.required ? '' : choice.id)}
            >
              {choice.label}
            </Button>
          ))}
        </div>
      ) : (
        <Input
          value={value}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          inputMode={field.type === 'number' ? 'decimal' : undefined}
          onValueChange={onChange}
        />
      )}
      {field.hint ? <FieldDescription>{field.hint}</FieldDescription> : null}
    </Field>
  );
}
