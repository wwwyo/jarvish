// A question Jarvis waits on: a permission (allow or not) or Claude's own multiple-choice question. Answered
// by a click here, or by words (typed below, or spoken to the voice). Whichever comes first closes it.
import { Button } from '@ui-sdk/react/button';
import { useState } from 'react';
import type { OpenAsk } from './conversation.ts';

export function AskCard({ ask, onAnswer }: { ask: OpenAsk; onAnswer: (choice: string) => Promise<boolean> }) {
  const [sending, setSending] = useState(false);
  const pick = async (choice: string) => {
    setSending(true);
    try {
      await onAnswer(choice);
    } finally {
      setSending(false);
    }
  };
  return (
    <section className={`ask ask-${ask.kind}`} aria-label="Jarvis からの質問">
      <p className="ask-label">{ask.kind === 'permission' ? '許可を求めています' : '質問があります'}</p>
      <p className="ask-question">{ask.question}</p>
      {/* Jarvis's sentence above is its own words; this is what will really run, to compare against it. */}
      {ask.detail ? <pre className="ask-detail">{ask.detail}</pre> : null}
      <div className="ask-options">
        {ask.options.map((option, index) => (
          <Button
            key={option.id}
            disabled={sending}
            data-variant={ask.kind === 'permission' && option.id === 'deny' ? 'secondary' : undefined}
            onClick={() => pick(option.id)}
          >
            {ask.kind === 'question' ? `${index + 1}. ${option.label}` : option.label}
          </Button>
        ))}
      </div>
      <p className="ask-hint">
        {ask.retry
          ? `「${ask.retry.heard}」: ${ask.retry.message}`
          : ask.kind === 'permission'
            ? '声でも「許可」か「やめて」で答えられます。'
            : '声でも番号か選択肢の言葉で答えられます。'}
      </p>
    </section>
  );
}
