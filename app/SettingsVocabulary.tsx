// The speech vocabulary in the settings window's speech recognition tab: the names and words speech recognition
// should get right, each with the other ways it comes out (readings, other spellings, mishearings), as Jarvis keeps
// them when asked (wrapper/vocabulary.ts). A word typed again with new readings replaces the old ones. Each click is
// kept at once; the voice reads the list again within moments.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Plus, SpellCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { changeVocabulary, type Connection, readVocabulary, type VocabularyWord } from './wrapper.ts';

/** The longest word or reading the wrapper keeps. */
const MAX_WORD = 40;

/** The readings as typed: split at commas (、 too), each kept once. */
export function readingsOf(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,、，]+/u)
        .map((each) => each.trim())
        .filter((each) => each !== ''),
    ),
  ];
}

export function VocabularyGroup({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [words, setWords] = useState<VocabularyWord[] | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [word, setWord] = useState('');
  const [readings, setReadings] = useState('');

  useEffect(() => {
    void shown;
    readVocabulary(connection).then((found) => setWords(found ?? 'failed'));
  }, [connection, shown]);

  if (words === null) return null;
  if (words === 'failed') return <p className="error">{t.vocabularyUnreadable}</p>;

  const change = async (what: Parameters<typeof changeVocabulary>[1]): Promise<boolean> => {
    setSaving(true);
    const kept = await changeVocabulary(connection, what);
    setSaving(false);
    setFailed(kept === null);
    if (kept) setWords(kept);
    return kept !== null;
  };
  const add = async () => {
    const typed = word.trim();
    if (saving || !typed) return;
    if (await change({ put: { word: typed, readings: readingsOf(readings) } })) {
      setWord('');
      setReadings('');
    }
  };
  const onEnter = (event: { key: string }) => {
    if (event.key === 'Enter') void add();
  };

  return (
    <section className="command-group vocabulary" aria-label={t.vocabularyTitle}>
      <h3 className="with-icon">
        <SpellCheck size={14} aria-hidden />
        {t.vocabularyTitle}
      </h3>
      <ul className="grouped">
        {words.map((each) => (
          <li key={each.word} className="grouped-row">
            <span className="list-row-text">{each.word}</span>
            <span className="vocabulary-readings">{each.readings.join('・')}</span>
            <Button
              type="button"
              className="icon-button"
              aria-label={t.commandsRemove(each.word)}
              title={t.commandsRemove(each.word)}
              disabled={saving}
              onClick={() => void change({ remove: each.word })}
            >
              <X size={14} aria-hidden />
            </Button>
          </li>
        ))}
        <li className="grouped-row command-add vocabulary-add">
          <Input
            value={word}
            maxLength={MAX_WORD}
            placeholder={t.vocabularyWord}
            aria-label={t.vocabularyWord}
            onChange={(event) => setWord(event.currentTarget.value)}
            onKeyDown={onEnter}
          />
          <Input
            value={readings}
            placeholder={t.vocabularyReadings}
            aria-label={t.vocabularyReadings}
            onChange={(event) => setReadings(event.currentTarget.value)}
            onKeyDown={onEnter}
          />
          <Button
            type="button"
            className="icon-button"
            aria-label={t.vocabularyAdd}
            title={t.vocabularyAdd}
            disabled={saving || word.trim() === ''}
            onClick={() => void add()}
          >
            <Plus size={14} aria-hidden />
          </Button>
        </li>
      </ul>
      {failed ? (
        <p className="error" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
    </section>
  );
}
