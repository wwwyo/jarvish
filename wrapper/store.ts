import { DatabaseSync } from 'node:sqlite';

import { type Effort, isEffort } from '../src/effort.ts';
import { DEFAULT_LANGUAGE, isLanguage, type Language } from '../src/language.ts';
import type { JarvisEvent, PastAction, StoredEvent } from './events.ts';
import type { Extensions, ExtensionsStore, McpServerEntry, Skill } from './extensions.ts';
import type { LanguageStore } from './language.ts';
import type { KeptSecret } from './secrets.ts';
import { isKana, MAX_WAYS, type VocabularyStore, type VocabularyWord } from './vocabulary.ts';

const MIGRATIONS: readonly string[] = [
  `UPDATE events SET data = json_set(json_remove(data, '$.window'), '$.space', json_extract(data, '$.window'))
     WHERE json_extract(data, '$.type') IN ('ui', 'visual') AND json_type(data, '$.window') IS NOT NULL;
   UPDATE events SET data = json_set(
       json_remove(data, '$.window'),
       '$.type', CASE json_extract(data, '$.type') WHEN 'window-closed' THEN 'space-closed' ELSE 'space-deleted' END,
       '$.space', json_extract(data, '$.window'))
     WHERE json_extract(data, '$.type') IN ('window-closed', 'window-deleted');`,
  `UPDATE events SET data = json_set(
       json_remove(data, '$.askId'),
       '$.type', CASE json_extract(data, '$.type') WHEN 'ask' THEN 'action' WHEN 'ask-retry' THEN 'action-retry' ELSE 'action-closed' END,
       '$.actionId', json_extract(data, '$.askId'))
     WHERE json_extract(data, '$.type') IN ('ask', 'ask-retry', 'ask-closed');`,
  `UPDATE events SET data = json_set(
       json_remove(data, '$.visualId'),
       '$.type', CASE json_extract(data, '$.type') WHEN 'visual' THEN 'frame' ELSE 'frame-closed' END,
       '$.frameId', json_extract(data, '$.visualId'))
     WHERE json_extract(data, '$.type') IN ('visual', 'visual-closed');
   UPDATE events SET data = json_set(json_remove(data, '$.visual'), '$.frame', json_extract(data, '$.visual'))
     WHERE json_extract(data, '$.type') IN ('turn-start', 'turn-add') AND json_type(data, '$.visual') IS NOT NULL;`,
  `DELETE FROM events WHERE json_extract(data, '$.type') IN ('frame', 'frame-closed', 'space-closed', 'space-deleted', 'moved');`,
  `UPDATE extensions SET kind = 'secret' WHERE kind = 'variable';
   UPDATE settings SET value = replace(value, '"kind":"variables"', '"kind":"secrets"') WHERE key = 'standing-forms';`,
];

export interface SpaceRow {
  name: string;
  updatedAt: string;
}

export interface FrameRow {
  id: string;
  space: string;
  data: string;
  updatedAt: string;
}

export interface MarkRow {
  id: string;
  space: string;
  data: string;
  unread: boolean;
}

export interface ConversationRow {
  id: string;
  harness: string;
  harnessSession: string | null;
  createdAt: string;
}

export class Store implements VocabularyStore, ExtensionsStore, LanguageStore {
  readonly #db: DatabaseSync;
  readonly #defaultLanguage: Language;

  constructor(path: string, options: { defaultLanguage?: Language } = {}) {
    this.#defaultLanguage = options.defaultLanguage ?? DEFAULT_LANGUAGE;
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        harness TEXT NOT NULL,
        harness_session TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        conversation_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (conversation_id, seq)
      );
      CREATE INDEX IF NOT EXISTS events_by_type ON events (conversation_id, json_extract(data, '$.type'));
      CREATE TABLE IF NOT EXISTS taken_messages (
        conversation_id TEXT NOT NULL,
        key TEXT NOT NULL,
        PRIMARY KEY (conversation_id, key)
      );
      CREATE TABLE IF NOT EXISTS harness_sessions (
        conversation_id TEXT NOT NULL,
        harness TEXT NOT NULL,
        session TEXT NOT NULL,
        PRIMARY KEY (conversation_id, harness)
      );
      CREATE TABLE IF NOT EXISTS vocabulary (
        word TEXT PRIMARY KEY,
        readings TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS extensions (
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, name)
      );
      CREATE TABLE IF NOT EXISTS models (
        conversation_id TEXT NOT NULL,
        harness TEXT NOT NULL,
        model TEXT NOT NULL,
        PRIMARY KEY (conversation_id, harness)
      );
      CREATE TABLE IF NOT EXISTS efforts (
        conversation_id TEXT NOT NULL,
        harness TEXT NOT NULL,
        effort TEXT NOT NULL,
        PRIMARY KEY (conversation_id, harness)
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS transcripts (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spaces (
        name TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS frames (
        id TEXT PRIMARY KEY,
        space TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS frames_by_space ON frames (space);
      CREATE TABLE IF NOT EXISTS marks (
        id TEXT PRIMARY KEY,
        space TEXT NOT NULL,
        data TEXT NOT NULL,
        unread INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS marks_by_space ON marks (space);
      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        open INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.#foldMistakes();
    this.#migrate();
  }

  #migrate(): void {
    const { user_version: version } = this.#db.prepare('PRAGMA user_version').get() as { user_version: number };
    for (const [index, step] of MIGRATIONS.entries()) {
      if (version > index) continue;
      this.#db.exec('BEGIN');
      try {
        this.#db.exec(`${step}\n PRAGMA user_version = ${index + 1};`);
        this.#db.exec('COMMIT');
      } catch (error) {
        this.#db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  #foldMistakes(): void {
    const columns = this.#db.prepare('PRAGMA table_info(vocabulary)').all() as { name: string }[];
    const mistakes = columns.some((column) => column.name === 'mistakes');
    this.#db.exec('BEGIN');
    try {
      const rows = this.#db
        .prepare(`SELECT word, readings, ${mistakes ? 'mistakes' : "'[]' AS mistakes"} FROM vocabulary`)
        .all() as { word: string; readings: string; mistakes: string }[];
      const update = this.#db.prepare('UPDATE vocabulary SET readings = ? WHERE word = ?');
      for (const row of rows) {
        const ways = [...stringList(row.readings), ...stringList(row.mistakes)];
        const readings = [...new Set(ways.filter((way) => isKana(way) && way !== row.word))].slice(0, MAX_WAYS);
        const kept = JSON.stringify(readings);
        if (kept !== row.readings) update.run(kept, row.word);
      }
      if (mistakes) this.#db.exec('ALTER TABLE vocabulary DROP COLUMN mistakes');
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  conversation(id: string): ConversationRow | null {
    const row = this.#db
      .prepare('SELECT id, harness, harness_session, created_at FROM conversations WHERE id = ?')
      .get(id) as { id: string; harness: string; harness_session: string | null; created_at: string } | undefined;
    if (!row) return null;
    return { id: row.id, harness: row.harness, harnessSession: row.harness_session, createdAt: row.created_at };
  }

  ensureConversation(id: string, harness: string): ConversationRow {
    this.#db
      .prepare('INSERT OR IGNORE INTO conversations (id, harness, created_at) VALUES (?, ?, ?)')
      .run(id, harness, new Date().toISOString());
    return this.conversation(id) as ConversationRow;
  }

  setHarnessSession(id: string, harness: string, harnessSession: string): void {
    this.#db
      .prepare('UPDATE conversations SET harness = ?, harness_session = ? WHERE id = ?')
      .run(harness, harnessSession, id);
    this.#db
      .prepare(
        'INSERT INTO harness_sessions (conversation_id, harness, session) VALUES (?, ?, ?) ON CONFLICT(conversation_id, harness) DO UPDATE SET session = excluded.session',
      )
      .run(id, harness, harnessSession);
  }

  forgetHarnessSessions(id: string): void {
    this.#db.prepare('UPDATE conversations SET harness_session = NULL WHERE id = ?').run(id);
    this.#db.prepare('DELETE FROM harness_sessions WHERE conversation_id = ?').run(id);
  }

  harnessSessionFor(id: string, harness: string): string | null {
    const row = this.#db
      .prepare('SELECT session FROM harness_sessions WHERE conversation_id = ? AND harness = ?')
      .get(id, harness) as { session: string } | undefined;
    if (row) return row.session;
    const conversation = this.conversation(id);
    return conversation?.harness === harness ? conversation.harnessSession : null;
  }

  language(): Language {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'language'").get() as
      { value: string } | undefined;
    return isLanguage(row?.value) ? row.value : this.#defaultLanguage;
  }

  setLanguage(language: Language): void {
    this.#db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('language', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(language);
  }

  setting(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.#db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  removeSetting(key: string): void {
    this.#db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  modelFor(id: string, harness: string): string | null {
    const row = this.#db
      .prepare('SELECT model FROM models WHERE conversation_id = ? AND harness = ?')
      .get(id, harness) as { model: string } | undefined;
    return row?.model ?? null;
  }

  setModel(id: string, harness: string, model: string | null): void {
    if (model === null) {
      this.#db.prepare('DELETE FROM models WHERE conversation_id = ? AND harness = ?').run(id, harness);
      return;
    }
    this.#db
      .prepare(
        'INSERT INTO models (conversation_id, harness, model) VALUES (?, ?, ?) ON CONFLICT(conversation_id, harness) DO UPDATE SET model = excluded.model',
      )
      .run(id, harness, model);
  }

  effortFor(id: string, harness: string): Effort | null {
    const row = this.#db
      .prepare('SELECT effort FROM efforts WHERE conversation_id = ? AND harness = ?')
      .get(id, harness) as { effort: string } | undefined;
    return isEffort(row?.effort) ? row.effort : null;
  }

  setEffort(id: string, harness: string, effort: Effort | null): void {
    if (effort === null) {
      this.#db.prepare('DELETE FROM efforts WHERE conversation_id = ? AND harness = ?').run(id, harness);
      return;
    }
    this.#db
      .prepare(
        'INSERT INTO efforts (conversation_id, harness, effort) VALUES (?, ?, ?) ON CONFLICT(conversation_id, harness) DO UPDATE SET effort = excluded.effort',
      )
      .run(id, harness, effort);
  }

  loadTranscript(id: string): unknown[] | null {
    const row = this.#db.prepare('SELECT data FROM transcripts WHERE id = ?').get(id) as { data: string } | undefined;
    if (!row) return null;
    try {
      const messages = JSON.parse(row.data) as unknown;
      return Array.isArray(messages) ? messages : null;
    } catch (error) {
      console.error(`[jarvis] the kept messages of ${id} could not be read; starting afresh:`, error);
      return null;
    }
  }

  saveTranscript(id: string, messages: unknown[]): void {
    this.#db
      .prepare(
        'INSERT INTO transcripts (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
      )
      .run(id, JSON.stringify(messages), new Date().toISOString());
  }

  schedules(): unknown[] {
    const rows = this.#db.prepare('SELECT data FROM schedules ORDER BY rowid').all() as { data: string }[];
    return rows.flatMap((row) => {
      const schedule = parsed(row.data);
      return schedule === null ? [] : [schedule];
    });
  }

  keepSchedule(id: string, schedule: unknown): void {
    this.#db
      .prepare(
        'INSERT INTO schedules (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
      )
      .run(id, JSON.stringify(schedule), new Date().toISOString());
  }

  removeSchedule(id: string): boolean {
    return this.#db.prepare('DELETE FROM schedules WHERE id = ?').run(id).changes > 0;
  }

  spaceRows(): SpaceRow[] {
    return this.#db
      .prepare('SELECT name, updated_at AS updatedAt FROM spaces ORDER BY updated_at DESC, rowid DESC')
      .all() as unknown as SpaceRow[];
  }

  keepSpace(name: string, updatedAt: string): void {
    this.#db
      .prepare(
        'INSERT INTO spaces (name, updated_at) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET updated_at = excluded.updated_at',
      )
      .run(name, updatedAt);
  }

  removeSpace(name: string): boolean {
    this.#db.prepare('DELETE FROM frames WHERE space = ?').run(name);
    this.#db.prepare('DELETE FROM marks WHERE space = ?').run(name);
    return this.#db.prepare('DELETE FROM spaces WHERE name = ?').run(name).changes > 0;
  }

  frameRows(space: string): FrameRow[] {
    return this.#db
      .prepare('SELECT id, space, data, updated_at AS updatedAt FROM frames WHERE space = ? ORDER BY rowid')
      .all(space) as unknown as FrameRow[];
  }

  frameRow(id: string): FrameRow | null {
    return (
      (this.#db.prepare('SELECT id, space, data, updated_at AS updatedAt FROM frames WHERE id = ?').get(id) as
        FrameRow | undefined) ?? null
    );
  }

  keepFrame(id: string, space: string, data: unknown, updatedAt: string): void {
    this.#db
      .prepare(
        'INSERT INTO frames (id, space, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
      )
      .run(id, space, JSON.stringify(data), updatedAt);
  }

  removeFrame(id: string): boolean {
    return this.#db.prepare('DELETE FROM frames WHERE id = ?').run(id).changes > 0;
  }

  markRows(space: string): MarkRow[] {
    const rows = this.#db
      .prepare('SELECT id, space, data, unread FROM marks WHERE space = ? ORDER BY rowid')
      .all(space) as { id: string; space: string; data: string; unread: number }[];
    return rows.map((row) => ({ ...row, unread: row.unread === 1 }));
  }

  markRow(id: string): MarkRow | null {
    const row = this.#db.prepare('SELECT id, space, data, unread FROM marks WHERE id = ?').get(id) as
      { id: string; space: string; data: string; unread: number } | undefined;
    return row ? { ...row, unread: row.unread === 1 } : null;
  }

  keepMark(id: string, space: string, data: unknown): void {
    this.#db
      .prepare(
        'INSERT INTO marks (id, space, data, unread) VALUES (?, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET data = excluded.data, unread = 1',
      )
      .run(id, space, JSON.stringify(data));
  }

  removeMark(id: string): boolean {
    return this.#db.prepare('DELETE FROM marks WHERE id = ?').run(id).changes > 0;
  }

  unreadMarkCount(space: string): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS count FROM marks WHERE space = ? AND unread = 1').get(space) as {
      count: number;
    };
    return row.count;
  }

  readMarks(space: string, ids: readonly string[]): void {
    const read = this.#db.prepare('UPDATE marks SET unread = 0 WHERE space = ? AND id = ?');
    for (const id of ids) read.run(space, id);
  }

  openInboxItems(): unknown[] {
    const rows = this.#db.prepare('SELECT data FROM inbox WHERE open = 1 ORDER BY rowid').all() as { data: string }[];
    return rows.flatMap((row) => {
      const item = parsed(row.data);
      return item === null ? [] : [item];
    });
  }

  keepInboxItem(id: string, item: unknown, open: boolean): void {
    this.#db
      .prepare(
        'INSERT INTO inbox (id, data, open, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, open = excluded.open, updated_at = excluded.updated_at',
      )
      .run(id, JSON.stringify(item), open ? 1 : 0, new Date().toISOString());
  }

  words(): VocabularyWord[] {
    const rows = this.#db.prepare('SELECT word, readings FROM vocabulary ORDER BY rowid').all() as {
      word: string;
      readings: string;
    }[];
    return rows.map((row) => ({ word: row.word, readings: stringList(row.readings) }));
  }

  setWord(word: string, readings: string[]): void {
    this.#db
      .prepare(
        'INSERT INTO vocabulary (word, readings, updated_at) VALUES (?, ?, ?) ON CONFLICT(word) DO UPDATE SET readings = excluded.readings, updated_at = excluded.updated_at',
      )
      .run(word, JSON.stringify(readings), new Date().toISOString());
  }

  removeWord(word: string): boolean {
    return this.#db.prepare('DELETE FROM vocabulary WHERE word = ?').run(word).changes > 0;
  }

  extensions(): Extensions {
    const rows = this.#db.prepare('SELECT kind, data FROM extensions ORDER BY rowid').all() as {
      kind: string;
      data: string;
    }[];
    const extensions: Extensions = { mcpServers: [], plugins: [], skills: [] };
    const secrets: KeptSecret[] = [];
    for (const row of rows) {
      const data = parsed(row.data);
      if (data === null) continue;
      if (row.kind === 'mcp') extensions.mcpServers.push(data as McpServerEntry);
      else if (row.kind === 'plugin' && typeof data === 'string') extensions.plugins.push(data);
      else if (row.kind === 'skill') extensions.skills.push(data as Skill);
      else if (row.kind === 'secret') secrets.push(data as KeptSecret);
    }
    return secrets.length > 0 ? { ...extensions, secrets } : extensions;
  }

  setMcpServer(entry: McpServerEntry): void {
    this.#setExtension('mcp', entry.name, entry);
  }

  removeMcpServer(name: string): boolean {
    return this.#removeExtension('mcp', name);
  }

  addPlugin(path: string): void {
    this.#setExtension('plugin', path, path);
  }

  removePlugin(path: string): boolean {
    return this.#removeExtension('plugin', path);
  }

  setSkill(skill: Skill): void {
    this.#setExtension('skill', skill.name, skill);
  }

  removeSkill(name: string): boolean {
    return this.#removeExtension('skill', name);
  }

  setSecret(secret: KeptSecret): void {
    this.#setExtension('secret', secret.name, secret);
  }

  removeSecret(name: string): boolean {
    return this.#removeExtension('secret', name);
  }

  #setExtension(kind: string, name: string, data: unknown): void {
    this.#db
      .prepare(
        'INSERT INTO extensions (kind, name, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, name) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
      )
      .run(kind, name, JSON.stringify(data), new Date().toISOString());
  }

  #removeExtension(kind: string, name: string): boolean {
    return this.#db.prepare('DELETE FROM extensions WHERE kind = ? AND name = ?').run(kind, name).changes > 0;
  }

  takeMessage(conversationId: string, key: string): boolean {
    const result = this.#db
      .prepare('INSERT OR IGNORE INTO taken_messages (conversation_id, key) VALUES (?, ?)')
      .run(conversationId, key);
    return result.changes > 0;
  }

  releaseMessage(conversationId: string, key: string): void {
    this.#db.prepare('DELETE FROM taken_messages WHERE conversation_id = ? AND key = ?').run(conversationId, key);
  }

  append(conversationId: string, event: JarvisEvent): StoredEvent {
    const at = new Date().toISOString();
    const row = this.#db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM events WHERE conversation_id = ?')
      .get(conversationId) as { next: number };
    const seq = Number(row.next);
    this.#db
      .prepare('INSERT INTO events (conversation_id, seq, at, data) VALUES (?, ?, ?, ?)')
      .run(conversationId, seq, at, JSON.stringify(event));
    return { ...event, seq, at };
  }

  appendAll(conversationId: string, events: JarvisEvent[]): StoredEvent[] {
    this.#db.exec('BEGIN');
    try {
      const stored = events.map((event) => this.append(conversationId, event));
      this.#db.exec('COMMIT');
      return stored;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  lastEvent(conversationId: string, types?: readonly JarvisEvent['type'][]): { at: string; type: string } | null {
    const only = types ? `AND json_extract(data, '$.type') IN (${types.map(() => '?').join(', ')})` : '';
    const row = this.#db
      .prepare(
        `SELECT at, json_extract(data, '$.type') AS type FROM events WHERE conversation_id = ? ${only} ORDER BY seq DESC LIMIT 1`,
      )
      .get(conversationId, ...(types ?? [])) as { at: string; type: string } | undefined;
    return row ? { at: row.at, type: row.type } : null;
  }

  events(conversationId: string, afterSeq: number): StoredEvent[] {
    const rows = this.#db
      .prepare('SELECT seq, at, data FROM events WHERE conversation_id = ? AND seq > ? ORDER BY seq')
      .all(conversationId, afterSeq) as { seq: number; at: string; data: string }[];
    return rows.map((row) => ({ ...(JSON.parse(row.data) as JarvisEvent), seq: Number(row.seq), at: row.at }));
  }

  ownerWords(limit: number): string[] {
    const rows = this.#db
      .prepare(
        "SELECT json_extract(data, '$.text') AS text FROM events WHERE json_extract(data, '$.type') IN ('turn-start', 'turn-add') AND json_extract(data, '$.work') IS NULL ORDER BY at DESC LIMIT ?",
      )
      .all(limit) as { text: unknown }[];
    return rows.flatMap((row) => (typeof row.text === 'string' ? [row.text] : []));
  }

  pastActions(conversationId: string, limit: number): PastAction[] {
    const closed = this.#db
      .prepare(
        "SELECT at, data FROM events WHERE conversation_id = ? AND json_extract(data, '$.type') = 'action-closed' ORDER BY seq DESC LIMIT ?",
      )
      .all(conversationId, limit) as { at: string; data: string }[];
    const ends = closed.flatMap((row) => {
      const event = parsed(row.data) as Extract<JarvisEvent, { type: 'action-closed' }> | null;
      return event ? [{ ...event, at: row.at }] : [];
    });
    if (ends.length === 0) return [];
    const asked = this.#db
      .prepare(
        `SELECT data FROM events WHERE conversation_id = ? AND json_extract(data, '$.type') = 'action' AND json_extract(data, '$.actionId') IN (${ends.map(() => '?').join(', ')})`,
      )
      .all(conversationId, ...ends.map((end) => end.actionId)) as { data: string }[];
    const requests = new Map(
      asked.flatMap((row) => {
        const event = parsed(row.data) as Extract<JarvisEvent, { type: 'action' }> | null;
        return event ? [[event.actionId, event] as const] : [];
      }),
    );
    return ends.flatMap((end) => {
      const request = requests.get(end.actionId);
      if (!request) return [];
      return [
        {
          actionId: end.actionId,
          kind: request.kind,
          question: request.question,
          options: request.options,
          ...(request.detail ? { detail: request.detail } : {}),
          choice: end.choice,
          by: end.by,
          at: end.at,
        },
      ];
    });
  }

  workEvents(): (StoredEvent & { conversationId: string })[] {
    const rows = this.#db
      .prepare(
        "SELECT conversation_id, seq, at, data FROM events WHERE json_extract(data, '$.type') IN ('work-start', 'work-step', 'work-resume', 'work-end', 'work-told') ORDER BY conversation_id, seq",
      )
      .all() as { conversation_id: string; seq: number; at: string; data: string }[];
    return rows.map((row) => ({
      ...(JSON.parse(row.data) as JarvisEvent),
      seq: Number(row.seq),
      at: row.at,
      conversationId: row.conversation_id,
    }));
  }

  close(): void {
    this.#db.close();
  }
}

function stringList(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}
