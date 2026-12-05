// A question Jarvis waits on: a permission (allow, always allow for an MCP tool, or not) or Claude's own multiple-choice question. Answered
// by a click here, or by saying the words on a button (the voice never asks for a number). Whichever comes first closes it. The kind
// shows as a mark, not a sentence. The voice needs no mark: Jarvis always listens, and says how to answer.
import { Button } from '@ui-sdk/react/button';
import { PasswordInput, PasswordInputControl } from '@ui-sdk/react/password-input';
import { Check, CheckCheck, Ear, KeyRound, ShieldQuestion, Sparkles, X } from 'lucide-react';
import { useState } from 'react';

import { cardSecrets } from './ask-secrets.ts';
import type { OpenAsk } from './conversation.ts';
import { useMessages } from './i18n/index.ts';

/**
 * The fields of `ask.secrets` (an MCP server's token) are typed hidden, with no way to show them, and go only with
 * the click that allows; any other answer drops them.
 */
export function AskCard({
  ask,
  onAnswer,
}: {
  ask: OpenAsk;
  onAnswer: (choice: string, secrets?: Record<string, string>) => Promise<boolean>;
}) {
  const t = useMessages();
  const [sending, setSending] = useState(false);
  const fields = ask.secrets ?? [];
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [bad, setBad] = useState<string | null>(null);
  const pick = async (choice: string) => {
    let secrets: Record<string, string> | undefined;
    if (choice === 'allow' && fields.length > 0) {
      const checked = cardSecrets(fields, typed);
      if ('bad' in checked) {
        setBad(checked.bad);
        return;
      }
      if (Object.keys(checked.values).length > 0) secrets = checked.values;
    }
    setBad(null);
    setSending(true);
    try {
      await onAnswer(choice, secrets);
    } finally {
      setTyped({});
      setSending(false);
    }
  };
  const permission = ask.kind === 'permission';
  const Kind = permission ? ShieldQuestion : Sparkles;
  return (
    <section className={`ask ask-${ask.kind}`} aria-label={t.askLabel}>
      <div className="ask-head">
        <span className="ask-kind" role="img" aria-label={permission ? t.askPermission : t.askQuestion}>
          <Kind size={16} aria-hidden />
        </span>
        <p className="ask-question">{ask.question}</p>
      </div>
      {/* Jarvis's sentence above is its own words; this is what will really run, to compare against it. */}
      {ask.detail ? <pre className="ask-detail">{ask.detail}</pre> : null}
      {fields.length > 0 ? (
        <div className="ask-secrets">
          {fields.map((field) => (
            <label key={field.name} className="ask-secret">
              <span className="ask-label">{field.label}</span>
              <span className="ask-secret-row">
                {field.prefix ? <code className="ask-secret-prefix">{field.prefix.trim()}</code> : null}
                <PasswordInput
                  value={typed[field.name] ?? ''}
                  onValueChange={(value: string) => setTyped((now) => ({ ...now, [field.name]: value }))}
                  autoComplete="off"
                  disabled={sending}
                >
                  <PasswordInputControl placeholder={field.hint ?? ''} spellCheck={false} />
                </PasswordInput>
              </span>
            </label>
          ))}
          <p className="ask-hint with-icon">
            <KeyRound size={13} aria-hidden />
            {bad ? t.askSecretBad(bad) : t.askSecretsKept}
          </p>
        </div>
      ) : null}
      <div className="ask-options">
        {ask.options.map((option) =>
          permission && (option.id === 'allow' || option.id === 'always' || option.id === 'deny') ? (
            <Button
              key={option.id}
              disabled={sending}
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
              disabled={sending}
              className="with-icon ask-choice"
              data-variant={permission ? 'secondary' : undefined}
              onClick={() => pick(option.id)}
            >
              {option.label}
            </Button>
          ),
        )}
      </div>
      {ask.retry ? (
        <p className="ask-hint with-icon">
          <Ear size={13} aria-hidden />
          {t.retried(ask.retry.heard, ask.retry.message)}
        </p>
      ) : null}
    </section>
  );
}
