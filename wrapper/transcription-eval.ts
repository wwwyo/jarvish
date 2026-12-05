// Debug mode's measure of how well speech recognition hears the owner (src/transcription-eval.ts says how it is
// scored). The wrapper collects the sentences, keeps the sets and scores the runs; the app records the owner reading
// them and runs the models over the recordings (src-tauri/src/eval.rs). Everything is in eval/ in the data folder,
// owner-only, and stays on the Mac:
//   eval/<set>/set.json         the sentences, the language and where they came from
//   eval/<set>/NNN.wav          the owner reading sentence NNN (from 000), 16 kHz mono
//   eval/<set>/runs/<run>.json  what each model heard, with the vocabulary and without, and how long it took
// The sentences are what the owner said lately: their words to Jarvis (conversations in the store), or the prompts
// they typed to Claude Code (history.jsonl in its config folder, which the owner's own Claude Code writes). Only
// plain sentences are kept: no code, paths, links or pastes. The settings window's debug section drives it
// (GET/POST /debug/eval/...), and debug_transcription tells Jarvis the scores, numbers only.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Hono } from 'hono';
import { z } from 'zod';

import {
  byCharacters,
  EVAL_SOURCES,
  type EvalRun,
  type EvalSet,
  type EvalSource,
  type ScoredResult,
  scoreRun,
  units,
} from '../src/transcription-eval.ts';
import type { DebugSettings } from './debug.ts';

/** How many sentences a set has unless the owner asks for another number, and the most it may have. */
export const DEFAULT_COUNT = 20;
export const MAX_COUNT = 100;
/** How many of the owner's latest messages or prompts are looked through for sentences. */
const LOOK_BACK = 2_000;
/** A set's or a run's id: the time it was made, safe as a folder name (eval.rs checks the same). */
const ID = /^[0-9A-Za-z-]{1,64}$/;

/** Where the sentences come from. */
export interface SentenceSources {
  /** The owner's latest words to Jarvis, newest first (Store.ownerWords). */
  jarvis: (limit: number) => string[];
  /** Claude Code's prompt history (history.jsonl in CLAUDE_CONFIG_DIR, or ~/.claude). */
  claudeHistory: string;
}

/** Claude Code's prompt history, where the owner's Claude Code keeps it. */
export function claudeHistoryFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'history.jsonl');
}

/** The prompts typed to Claude Code, newest first: the `display` of each line of history.jsonl. */
export function claudePrompts(file: string, limit: number): string[] {
  let body: string;
  try {
    body = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const prompts: string[] = [];
  const lines = body.split('\n');
  for (let i = lines.length - 1; i >= 0 && prompts.length < limit; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      const entry = JSON.parse(line) as { display?: unknown };
      if (typeof entry.display === 'string') prompts.push(entry.display);
    } catch {
      // A line cut short or not JSON: left out.
    }
  }
  return prompts;
}

const KANA = /[ぁ-ゖァ-ヺ]/u;
const HAN = /\p{Script=Han}/u;
/** What marks a line as code, a command, a path, a link or a paste rather than something said. */
const NOT_SAID = /https?:\/\/|www\.|[`{}<>[\]|\\$#@=_~^*]|\w\/\w|^\s*[/!:]|\.(ts|tsx|rs|md|json|js|py|sh)\b/iu;

/** One message cut into sentences: at 。！？!?, a full stop before a space, and line breaks, each keeping its mark. */
export function sentencesOf(text: string): string[] {
  return (text.replace(/\.\s+/gu, '.\n').match(/[^。！？!?\n]+[。！？!?]*/gu) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Whether a sentence is plain talk in `language`, of a length worth reading aloud. */
export function speakable(sentence: string, language: string): boolean {
  if (NOT_SAID.test(sentence)) return false;
  const count = units(sentence, language).length;
  if (byCharacters(language)) {
    if (language === 'ja' && !KANA.test(sentence)) return false;
    const latin = (sentence.match(/[A-Za-z]/gu) ?? []).length;
    return count >= 6 && count <= 60 && latin <= count / 2;
  }
  if (KANA.test(sentence) || HAN.test(sentence)) return false;
  return count >= 4 && count <= 30;
}

/** Up to `count` sentences from messages given newest first: plain, in the language, each once, newest first. */
export function pickSentences(messages: readonly string[], language: string, count: number): string[] {
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    for (const sentence of sentencesOf(message)) {
      if (!speakable(sentence, language)) continue;
      const key = units(sentence, language).join(' ');
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(sentence);
      if (picked.length >= count) return picked;
    }
  }
  return picked;
}

/** A set as listed: how many sentences and how many are read. */
export interface SetSummary {
  id: string;
  source: EvalSource;
  language: string;
  createdAt: string;
  count: number;
  recorded: number;
}

/** A set with its recordings and its runs, newest run first, scored. */
export interface SetView {
  set: EvalSet;
  recorded: number[];
  runs: { id: string; at: string; results: ScoredResult[] }[];
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

const setShape = z.object({
  id: z.string().regex(ID),
  language: z.string().min(1).max(10),
  source: z.enum(EVAL_SOURCES),
  createdAt: z.string(),
  sentences: z.array(z.string()).max(MAX_COUNT),
});

const itemShape = z.union([
  z.object({ index: z.number().int().min(0), text: z.string(), ms: z.number().min(0) }),
  z.object({ index: z.number().int().min(0), error: z.string() }),
]);
const runShape = z.object({
  id: z.string().regex(ID),
  at: z.string(),
  hint: z.string(),
  results: z.array(
    z.object({ model: z.string(), name: z.string(), vocabulary: z.boolean(), items: z.array(itemShape) }),
  ),
});

/** A new id from the time: 2026-12-05T04-05-12-345Z. */
export function newId(now = new Date()): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

const wav = (index: number) => `${String(index).padStart(3, '0')}.wav`;

/** The sets in eval/ in the data folder. */
export class EvalFolder {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'eval');
  }

  /** The sets, newest first. */
  sets(): SetSummary[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((id) => ID.test(id))
      .flatMap((id) => {
        const set = this.set(id);
        if (!set) return [];
        const { sentences, ...rest } = set;
        return [{ ...rest, count: sentences.length, recorded: this.recorded(set).length }];
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  set(id: string): EvalSet | null {
    if (!ID.test(id)) return null;
    const parsed = setShape.safeParse(readJson(join(this.dir, id, 'set.json')));
    return parsed.success && parsed.data.id === id ? parsed.data : null;
  }

  /** Which sentences the owner has read. */
  recorded(set: EvalSet): number[] {
    return set.sentences.flatMap((_, index) => (existsSync(join(this.dir, set.id, wav(index))) ? [index] : []));
  }

  /** The set's runs, newest first; one that cannot be read is left out. */
  runs(set: EvalSet): EvalRun[] {
    const dir = join(this.dir, set.id, 'runs');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => {
        const parsed = runShape.safeParse(readJson(join(dir, name)));
        return parsed.success ? [parsed.data] : [];
      })
      .sort((a, b) => b.at.localeCompare(a.at));
  }

  view(id: string): SetView | null {
    const set = this.set(id);
    if (!set) return null;
    return {
      set,
      recorded: this.recorded(set),
      runs: this.runs(set).map((run) => ({ id: run.id, at: run.at, results: scoreRun(set, run) })),
    };
  }

  /** Keeps a new set. */
  /** Keeps a new set, under another id if a set already has its id, and answers it as kept. */
  make(set: EvalSet): EvalSet {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (let attempt = 0; ; attempt++) {
      const id = attempt === 0 ? set.id : `${set.id}-${attempt}`;
      try {
        mkdirSync(join(this.dir, id), { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }
      const kept = { ...set, id };
      writeFileSync(join(this.dir, id, 'set.json'), `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
      return kept;
    }
  }
}

/** Collects a new set of the owner's latest sentences from `source`, or null when it holds none. */
export function collectSet(
  sources: SentenceSources,
  source: EvalSource,
  language: string,
  count: number,
  now = new Date(),
): EvalSet | null {
  const messages = source === 'jarvis' ? sources.jarvis(LOOK_BACK) : claudePrompts(sources.claudeHistory, LOOK_BACK);
  const sentences = pickSentences(messages, language, count);
  if (sentences.length === 0) return null;
  return { id: newId(now), language, source, createdAt: now.toISOString(), sentences };
}

const makeBody = z
  .object({ source: z.enum(EVAL_SOURCES), count: z.number().int().min(1).max(MAX_COUNT).optional() })
  .strict();

/**
 * The settings window's routes, under /debug/eval (app.ts checks the token first). Only while debug mode is on:
 * GET /sets lists the sets, POST /sets collects a new one in the owner's language, GET /sets/:id is one with its
 * scored runs.
 */
export function evalRoutes(options: {
  settings: DebugSettings;
  folder: EvalFolder;
  sources: SentenceSources;
  language: () => string;
}): Hono {
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (!options.settings.on()) return c.json({ error: 'debug mode is off' }, 409);
    await next();
  });
  app.get('/sets', (c) => c.json({ sets: options.folder.sets() }));
  app.post('/sets', async (c) => {
    const body = makeBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad set' }, 400);
    const set = collectSet(options.sources, body.data.source, options.language(), body.data.count ?? DEFAULT_COUNT);
    if (!set) return c.json({ error: 'no sentences' }, 404);
    const kept = options.folder.make(set);
    return c.json(options.folder.view(kept.id), 201);
  });
  app.get('/sets/:id', (c) => {
    const view = options.folder.view(c.req.param('id'));
    return view ? c.json(view) : c.json({ error: 'no such set' }, 404);
  });
  return app;
}

const percent = (rate: number | null) => (rate === null ? 'none' : `${(rate * 100).toFixed(1)} %`);

/** A run's scores as Jarvis is told them: numbers only, never the sentences or what was heard. */
export function scoresText(set: EvalSet, run: { at: string; results: ScoredResult[] }, recorded: number): string {
  const unit = byCharacters(set.language) ? 'CER' : 'WER';
  const lines = run.results.map(
    (r) =>
      `- ${r.name} (${r.model}), ${r.vocabulary ? 'with' : 'without'} the vocabulary: ${unit} ${percent(r.rate)} over ${r.items.length} sentences${r.failed ? `, ${r.failed} not transcribed` : ''}${r.ms === null ? '' : `, ${Math.round(r.ms)} ms each`}`,
  );
  return [
    `Set ${set.id} (${set.language}, from ${set.source === 'jarvis' ? "the user's words to Jarvis" : "the user's Claude Code prompts"}): ${set.sentences.length} sentences, ${recorded} read aloud. Run ${run.at}, best first:`,
    ...lines,
  ].join('\n');
}

/** debug_transcription: the latest run's scores, for Jarvis to talk over with the owner. */
export function registerTranscriptionTool(server: McpServer, folder: EvalFolder): void {
  server.registerTool(
    'debug_transcription',
    {
      title: 'Read how well speech recognition hears the user',
      description:
        "Reads the scores of the user's transcription test: in the settings window's Debug section the user reads aloud sentences they said to Claude lately, and each speech recognition model transcribes the recordings, with their vocabulary and without. Answers the error rate of each (CER for Japanese, WER otherwise; lower is better), the sentences counted and the mean time per sentence, for the latest run of the latest set or of the set named. Numbers only: the sentences stay on the Mac. Use it when the user asks how accurate transcription is or which model hears them best.",
      inputSchema: { set: z.string().regex(ID).optional().describe('A set id; the latest set when left out.') },
    },
    ({ set: id }) => {
      const sets = folder.sets();
      const chosen = id ?? sets[0]?.id;
      const view = chosen ? folder.view(chosen) : null;
      if (!view) {
        return {
          content: [
            {
              type: 'text' as const,
              text: id
                ? `There is no set ${id}.`
                : "There is no test yet. The user starts one in the settings window's Debug section.",
            },
          ],
          isError: !!id,
        };
      }
      const run = view.runs[0];
      const others = sets.length > 1 ? `\nOther sets: ${sets.map((s) => s.id).join(', ')}.` : '';
      const text = run
        ? scoresText(view.set, run, view.recorded.length) + others
        : `Set ${view.set.id} has ${view.recorded.length} of ${view.set.sentences.length} sentences read aloud and no run yet. The user runs the models in the settings window.${others}`;
      return { content: [{ type: 'text' as const, text }] };
    },
  );
}
