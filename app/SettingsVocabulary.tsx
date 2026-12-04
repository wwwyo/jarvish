// The speech vocabulary, in the settings window's own tab (the speech recognition tab only picks the model): the
// names and words speech recognition should get right, each with the other ways it comes out (readings, other
// spellings, mishearings), as Jarvis keeps them when asked (wrapper/vocabulary.ts). It is a table like the voice
// commands: a row for each word, its readings side by side as chips added and removed one by one, and a last row for
// a new word. Each click is kept at once; the voice reads the list again within moments.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { ChipCell, PhraseRow, PhraseTable } from './PhraseTable.tsx';
import { changeVocabulary, type Connection, readVocabulary, type VocabularyWord } from './wrapper.ts';

/** The longest word or reading the wrapper keeps. */
const MAX_WORD = 40;
/** The most readings the wrapper keeps for a word. */
const MAX_READINGS = 20;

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

export function VocabularySection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [words, setWords] = useState<VocabularyWord[] | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [word, setWord] = useState('');
  const [readings, setReadings] = useState('');
  /** The word whose readings were too many or too long when added to its row. */
  const [rowTooMuch, setRowTooMuch] = useState<string | null>(null);

  // Counts the changes kept, so a read that started before one does not bring back what it changed.
  const changes = useRef(0);
  const reread = () => {
    const at = changes.current;
    void readVocabulary(connection).then((found) => {
      if (changes.current === at) setWords(found ?? 'failed');
    });
  };
  useEffect(() => {
    void shown;
    reread();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reread reads the connection of this render
  }, [connection, shown]);

  if (words === null) return null;
  if (words === 'failed') return <p className="error">{t.vocabularyUnreadable}</p>;

  const change = async (what: Parameters<typeof changeVocabulary>[1]): Promise<boolean> => {
    setSaving(true);
    const kept = await changeVocabulary(connection, what);
    setSaving(false);
    setFailed(kept === null);
    if (kept) {
      changes.current += 1;
      setWords(kept);
      // Any change kept clears the note about a row's readings being too many or too long.
      setRowTooMuch(null);
    } else reread(); // the list may have changed elsewhere (a word already gone)
    return kept !== null;
  };
  const typedReadings = readingsOf(readings);
  const tooMuch = typedReadings.length > MAX_READINGS || typedReadings.some((each) => each.length > MAX_WORD);
  const add = async () => {
    const typed = word.trim();
    if (saving || !typed || tooMuch) return;
    if (await change({ put: { word: typed, readings: readingsOf(readings) } })) {
      setWord('');
      setReadings('');
    }
  };
  const onEnter = (event: { key: string; nativeEvent: { isComposing: boolean } }) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) void add();
  };

  const keepReadings = (entry: VocabularyWord, readings: string[]) => change({ put: { word: entry.word, readings } });
  const addReadings = async (entry: VocabularyWord, typed: string[]): Promise<boolean> => {
    const next = [...new Set([...entry.readings, ...typed])];
    const over = next.length > MAX_READINGS || typed.some((each) => each.length > MAX_WORD);
    setRowTooMuch(over ? entry.word : null);
    return over ? false : keepReadings(entry, next);
  };

  return (
    <div className="commands vocabulary">
      <PhraseTable label={t.vocabularyTitle} head={t.vocabularyWord} phrases={t.vocabularyReadingsColumn}>
        {words.map((each) => (
          <PhraseRow
            key={each.word}
            head={
              <span className="phrase-head phrase-head-word">
                <strong>{each.word}</strong>
                <Button
                  type="button"
                  className="chip-remove"
                  aria-label={t.commandsRemove(each.word)}
                  title={t.commandsRemove(each.word)}
                  disabled={saving}
                  onClick={() => void change({ remove: each.word })}
                >
                  <X size={11} aria-hidden />
                </Button>
              </span>
            }
          >
            <ChipCell
              chips={each.readings.map((reading) => ({ text: reading }))}
              placeholder={t.vocabularyAddReading}
              addLabel={t.vocabularyAddReadingTo(each.word)}
              removeLabel={t.commandsRemove}
              disabled={saving}
              split={readingsOf}
              onAdd={(typed) => addReadings(each, typed)}
              onRemove={(reading) =>
                void keepReadings(
                  each,
                  each.readings.filter((other) => other !== reading),
                )
              }
            />
          </PhraseRow>
        ))}
        <tr className="phrase-new">
          <th scope="row">
            <Input
              value={word}
              maxLength={MAX_WORD}
              placeholder={t.vocabularyNewWord}
              aria-label={t.vocabularyWord}
              disabled={saving}
              onChange={(event) => setWord(event.currentTarget.value)}
              onKeyDown={onEnter}
            />
          </th>
          <td>
            <span className="chip-add chip-add-wide">
              <Input
                value={readings}
                placeholder={t.vocabularyReadings}
                aria-label={t.vocabularyReadings}
                disabled={saving}
                onChange={(event) => setReadings(event.currentTarget.value)}
                onKeyDown={onEnter}
              />
              <Button
                type="button"
                className="chip-add-button"
                aria-label={t.vocabularyAdd}
                title={t.vocabularyAdd}
                disabled={saving || word.trim() === '' || tooMuch}
                onClick={() => void add()}
              >
                <Plus size={13} aria-hidden />
              </Button>
            </span>
          </td>
        </tr>
      </PhraseTable>
      {tooMuch || rowTooMuch !== null ? (
        <p className="error" role="status">
          {t.vocabularyTooMuch(MAX_READINGS, MAX_WORD)}
        </p>
      ) : null}
      {failed ? (
        <p className="error" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
    </div>
  );
}
