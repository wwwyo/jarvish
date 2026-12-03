// A question Jarvis waits on: a permission (allow or not) or Claude's own multiple-choice question. Answered
// by a click here, or by words (typed below, or spoken to the voice). Whichever comes first closes it. The kind
// shows as a mark, not a sentence, and so does the voice: a microphone says it can be answered by speaking, with
// the words to say in its tooltip.
import { Button } from '@ui-sdk/react/button';
import { Check, Ear, Mic, ShieldQuestion, Sparkles, X } from 'lucide-react';
import { useState } from 'react';

import type { OpenAsk } from './conversation.ts';
import { useMessages } from './i18n/index.ts';

export function AskCard({ ask, onAnswer }: { ask: OpenAsk; onAnswer: (choice: string) => Promise<boolean> }) {
  const t = useMessages();
  const [sending, setSending] = useState(false);
  const pick = async (choice: string) => {
    setSending(true);
    try {
      await onAnswer(choice);
    } finally {
      setSending(false);
    }
  };
  const permission = ask.kind === 'permission';
  const Kind = permission ? ShieldQuestion : Sparkles;
  const hint = permission ? t.askPermissionHint : t.askQuestionHint;
  return (
    <section className={`ask ask-${ask.kind}`} aria-label={t.askLabel}>
      <div className="ask-head">
        <span className="ask-kind" role="img" aria-label={permission ? t.askPermission : t.askQuestion}>
          <Kind size={16} aria-hidden />
        </span>
        <p className="ask-question">{ask.question}</p>
        <span className="ask-voice" role="img" aria-label={hint} title={hint}>
          <Mic size={13} aria-hidden />
        </span>
      </div>
      {/* Jarvis's sentence above is its own words; this is what will really run, to compare against it. */}
      {ask.detail ? <pre className="ask-detail">{ask.detail}</pre> : null}
      <div className="ask-options">
        {ask.options.map((option, index) =>
          permission && (option.id === 'allow' || option.id === 'deny') ? (
            <Button
              key={option.id}
              disabled={sending}
              className="with-icon"
              data-variant={option.id === 'deny' ? 'secondary' : undefined}
              onClick={() => pick(option.id)}
            >
              {option.id === 'allow' ? <Check size={14} aria-hidden /> : <X size={14} aria-hidden />}
              {option.id === 'allow' ? t.allowOption : t.denyOption}
            </Button>
          ) : (
            <Button
              key={option.id}
              disabled={sending}
              className="with-icon ask-choice"
              data-variant={permission ? 'secondary' : undefined}
              onClick={() => pick(option.id)}
            >
              {permission ? null : <span className="ask-number">{index + 1}</span>}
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
