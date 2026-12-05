// Everything the wrapper keeps lives in one SQLite file in its data folder: conversations, the events
// clients replay from an offset, the idempotency keys of messages already taken, the model the owner picked for
// each conversation, and the messages of harnesses
// that run inside the wrapper (Pi), so a restart picks their talk up again, and the owner's settings (the
// language Jarvis answers in, which is the Mac's language until they pick one).
import { DatabaseSync } from 'node:sqlite';

import { DEFAULT_LANGUAGE, isLanguage, type Language } from '../src/language.ts';
import type { JarvisEvent, StoredEvent } from './events.ts';
import type { Extensions, ExtensionsStore, McpServerEntry, Skill } from './extensions.ts';
import type { LanguageStore } from './language.ts';
import type { KeptVariable } from './variables.ts';
import { splitWays, type VocabularyStore, type VocabularyWord } from './vocabulary.ts';

export interface ConversationRow {
  id: string;
  harness: string;
  /** The harness's own id for this conversation (Claude Code's session id), so a restart resumes it. */
  harnessSession: string | null;
  createdAt: string;
}

export class Store implements VocabularyStore, ExtensionsStore, LanguageStore {
  readonly #db: DatabaseSync;
  readonly #defaultLanguage: Language;

  /** `defaultLanguage` is the language until the owner picks one: the Mac's (macLanguage in language.ts). */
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
        mistakes TEXT NOT NULL DEFAULT '[]',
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
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS transcripts (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.#splitVocabulary();
  }

  /**
   * A vocabulary kept before readings and mistakes were apart has no mistakes column and one list of both in
   * readings: the column is added and each word's list split once (splitWays).
   */
  #splitVocabulary(): void {
    const columns = this.#db.prepare('PRAGMA table_info(vocabulary)').all() as { name: string }[];
    if (columns.some((column) => column.name === 'mistakes')) return;
    this.#db.exec('BEGIN');
    try {
      this.#db.exec("ALTER TABLE vocabulary ADD COLUMN mistakes TEXT NOT NULL DEFAULT '[]'");
      const rows = this.#db.prepare('SELECT word, readings FROM vocabulary').all() as {
        word: string;
        readings: string;
      }[];
      const update = this.#db.prepare('UPDATE vocabulary SET readings = ?, mistakes = ? WHERE word = ?');
      for (const row of rows) {
        const { readings, mistakes } = splitWays(stringList(row.readings));
        update.run(JSON.stringify(readings), JSON.stringify(mistakes), row.word);
      }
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

  /**
   * The harness now running the conversation and its own id for it. Each harness's id is also kept on its own,
   * so switching to another harness and back resumes the first one's session.
   */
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

  /** Lets go of every harness's id for the conversation (it was cleared), so the next message starts afresh. */
  forgetHarnessSessions(id: string): void {
    this.#db.prepare('UPDATE conversations SET harness_session = NULL WHERE id = ?').run(id);
    this.#db.prepare('DELETE FROM harness_sessions WHERE conversation_id = ?').run(id);
  }

  /** This harness's own id for the conversation, or null when it has not run it. */
  harnessSessionFor(id: string, harness: string): string | null {
    const row = this.#db
      .prepare('SELECT session FROM harness_sessions WHERE conversation_id = ? AND harness = ?')
      .get(id, harness) as { session: string } | undefined;
    if (row) return row.session;
    // Conversations kept before each harness's id was kept on its own.
    const conversation = this.conversation(id);
    return conversation?.harness === harness ? conversation.harnessSession : null;
  }

  /** The language the owner picked in the settings window, or the Mac's until they pick one. */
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

  /** A setting the owner chose in the setup or the settings window (setup.ts), or null when never chosen. */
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

  /** The model the owner picked for this conversation with this harness, or null for the harness's default. */
  modelFor(id: string, harness: string): string | null {
    const row = this.#db
      .prepare('SELECT model FROM models WHERE conversation_id = ? AND harness = ?')
      .get(id, harness) as { model: string } | undefined;
    return row?.model ?? null;
  }

  /** Keeps the owner's pick of model (null goes back to the default). */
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

  /**
   * A harness's kept messages for one of its sessions, or null when none were kept. Messages that cannot be read
   * are dropped, so the conversation starts afresh instead of failing every time.
   */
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

  /** The words speech recognition should hear right, in the order they were added. */
  words(): VocabularyWord[] {
    const rows = this.#db.prepare('SELECT word, readings, mistakes FROM vocabulary ORDER BY rowid').all() as {
      word: string;
      readings: string;
      mistakes: string;
    }[];
    return rows.map((row) => ({
      word: row.word,
      readings: stringList(row.readings),
      mistakes: stringList(row.mistakes),
    }));
  }

  setWord(word: string, readings: string[], mistakes: string[]): void {
    this.#db
      .prepare(
        'INSERT INTO vocabulary (word, readings, mistakes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(word) DO UPDATE SET readings = excluded.readings, mistakes = excluded.mistakes, updated_at = excluded.updated_at',
      )
      .run(word, JSON.stringify(readings), JSON.stringify(mistakes), new Date().toISOString());
  }

  removeWord(word: string): boolean {
    return this.#db.prepare('DELETE FROM vocabulary WHERE word = ?').run(word).changes > 0;
  }

  /**
   * The MCP servers, plugins, skills and variables the owner added, each in the order it was first added; variables
   * only when there are any.
   */
  extensions(): Extensions {
    const rows = this.#db.prepare('SELECT kind, data FROM extensions ORDER BY rowid').all() as {
      kind: string;
      data: string;
    }[];
    const extensions: Extensions = { mcpServers: [], plugins: [], skills: [] };
    const variables: KeptVariable[] = [];
    for (const row of rows) {
      const data = parsed(row.data);
      if (data === null) continue;
      if (row.kind === 'mcp') extensions.mcpServers.push(data as McpServerEntry);
      else if (row.kind === 'plugin' && typeof data === 'string') extensions.plugins.push(data);
      else if (row.kind === 'skill') extensions.skills.push(data as Skill);
      else if (row.kind === 'variable') variables.push(data as KeptVariable);
    }
    return variables.length > 0 ? { ...extensions, variables } : extensions;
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

  /** A variable's name and when its value was set; the value itself is only in the Keychain (variables.ts). */
  setVariable(variable: KeptVariable): void {
    this.#setExtension('variable', variable.name, variable);
  }

  removeVariable(name: string): boolean {
    return this.#removeExtension('variable', name);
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

  /** Records a message's idempotency key. False when the key was already taken. */
  takeMessage(conversationId: string, key: string): boolean {
    const result = this.#db
      .prepare('INSERT OR IGNORE INTO taken_messages (conversation_id, key) VALUES (?, ?)')
      .run(conversationId, key);
    return result.changes > 0;
  }

  /** Frees a key whose message was never taken, so the client may send it again. */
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

  lastEvent(conversationId: string, types?: readonly JarvisEvent['type'][]): { at: string; type: string } | null {
    const only = types ? `AND json_extract(data, '$.type') IN (${types.map(() => '?').join(', ')})` : '';
    const row = this.#db
      .prepare(
        `SELECT at, json_extract(data, '$.type') AS type FROM events WHERE conversation_id = ? ${only} ORDER BY seq DESC LIMIT 1`,
      )
      .get(conversationId, ...(types ?? [])) as { at: string; type: string } | undefined;
    return row ? { at: row.at, type: row.type } : null;
  }

  /** Events after `afterSeq`, oldest first. */
  events(conversationId: string, afterSeq: number): StoredEvent[] {
    const rows = this.#db
      .prepare('SELECT seq, at, data FROM events WHERE conversation_id = ? AND seq > ? ORDER BY seq')
      .all(conversationId, afterSeq) as { seq: number; at: string; data: string }[];
    return rows.map((row) => ({ ...(JSON.parse(row.data) as JarvisEvent), seq: Number(row.seq), at: row.at }));
  }

  /** The words the owner sent Jarvis lately, by voice or typed, newest first, across conversations. */
  ownerWords(limit: number): string[] {
    const rows = this.#db
      .prepare(
        "SELECT json_extract(data, '$.text') AS text FROM events WHERE json_extract(data, '$.type') IN ('turn-start', 'turn-add') ORDER BY at DESC LIMIT ?",
      )
      .all(limit) as { text: unknown }[];
    return rows.flatMap((row) => (typeof row.text === 'string' ? [row.text] : []));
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
