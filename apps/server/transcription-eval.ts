import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { EVAL_FILES } from '@navie/shared/desktop.ts';
import {
  byCharacters,
  EVAL_SOURCES,
  type EvalRun,
  type EvalSet,
  type EvalSource,
  type ScoredResult,
  scoreRun,
  units,
} from '@navie/shared/transcription-eval.ts';
import { Hono } from 'hono';
import { z } from 'zod';

import type { DebugSettings } from './debug.ts';

export const DEFAULT_COUNT = 20;
export const MAX_COUNT = 100;
const LOOK_BACK = 2_000;
const ID = new RegExp(`^[0-9A-Za-z-]{1,${EVAL_FILES.idMax}}$`);

export interface SentenceSources {
  jarvis: (limit: number) => string[];
  claudeHistory: string;
}

export function claudeHistoryFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'history.jsonl');
}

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
    } catch {}
  }
  return prompts;
}

const KANA = /[ぁ-ゖァ-ヺ]/u;
const HAN = /\p{Script=Han}/u;
const NOT_SAID = /https?:\/\/|www\.|[`{}<>[\]|\\$#@=_~^*]|\w\/\w|^\s*[/!:]|\.(ts|tsx|rs|md|json|js|py|sh)\b/iu;

export function sentencesOf(text: string): string[] {
  return (text.replace(/\.\s+/gu, '.\n').match(/[^。！？!?\n]+[。！？!?]*/gu) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
}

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

export interface SetSummary {
  id: string;
  source: EvalSource;
  language: string;
  createdAt: string;
  count: number;
  recorded: number;
}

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

export function newId(now = new Date()): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

const wav = (index: number) => `${String(index).padStart(3, '0')}.wav`;

export class EvalFolder {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, EVAL_FILES.folder);
  }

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
    const parsed = setShape.safeParse(readJson(join(this.dir, id, EVAL_FILES.set)));
    return parsed.success && parsed.data.id === id ? parsed.data : null;
  }

  recorded(set: EvalSet): number[] {
    return set.sentences.flatMap((_, index) => (existsSync(join(this.dir, set.id, wav(index))) ? [index] : []));
  }

  runs(set: EvalSet): EvalRun[] {
    const dir = join(this.dir, set.id, EVAL_FILES.runs);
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
      writeFileSync(join(this.dir, id, EVAL_FILES.set), `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
      return kept;
    }
  }
}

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

export function scoresText(set: EvalSet, run: { at: string; results: ScoredResult[] }, recorded: number): string {
  const unit = byCharacters(set.language) ? 'CER' : 'WER';
  const lines = run.results.map(
    (r) =>
      `- ${r.name} (${r.model}), ${r.vocabulary ? 'with' : 'without'} the vocabulary: ${unit} ${percent(r.rate)} over ${r.items.length} sentences${r.failed ? `, ${r.failed} not transcribed` : ''}${r.ms === null ? '' : `, ${Math.round(r.ms)} ms each`}`,
  );
  return [
    `Set ${set.id} (${set.language}, from ${set.source === 'jarvis' ? "the user's words to Navie" : "the user's Claude Code prompts"}): ${set.sentences.length} sentences, ${recorded} read aloud. Run ${run.at}, best first:`,
    ...lines,
  ].join('\n');
}

export function registerTranscriptionTool(server: McpServer, folder: EvalFolder): void {
  server.registerTool(
    'debug_transcription',
    {
      title: 'Read how well speech recognition hears the user',
      description: "Reads the scores of the user's transcription test.",
      inputSchema: { set: z.string().regex(ID).optional().describe('The latest when left out') },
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
