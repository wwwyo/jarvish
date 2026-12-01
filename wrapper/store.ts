// Everything the wrapper keeps lives in one SQLite file in its data folder: conversations, the events
// clients replay from an offset, and the idempotency keys of messages already taken.
import { DatabaseSync } from 'node:sqlite';
import type { JarvisEvent, StoredEvent } from './events.ts';

export interface ConversationRow {
  id: string;
  harness: string;
  /** The harness's own id for this conversation (Claude Code's session id), so a restart resumes it. */
  harnessSession: string | null;
  createdAt: string;
}

export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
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
    `);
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

  setHarnessSession(id: string, harnessSession: string): void {
    this.#db.prepare('UPDATE conversations SET harness_session = ? WHERE id = ?').run(harnessSession, id);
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

  /** Events after `afterSeq`, oldest first. */
  events(conversationId: string, afterSeq: number): StoredEvent[] {
    const rows = this.#db
      .prepare('SELECT seq, at, data FROM events WHERE conversation_id = ? AND seq > ? ORDER BY seq')
      .all(conversationId, afterSeq) as { seq: number; at: string; data: string }[];
    return rows.map((row) => ({ ...(JSON.parse(row.data) as JarvisEvent), seq: Number(row.seq), at: row.at }));
  }

  close(): void {
    this.#db.close();
  }
}
