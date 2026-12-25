// Encrypted local storage. Every record is sealed with AES-256-GCM; the key is
// protected by Windows (see key.ts) and never leaves this computer.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

export type QueueStatus = 'pending' | 'sent' | 'rejected';
export interface Row<T> { id: string; at: string; status: QueueStatus; error: string | null; owner: string; body: T }
type Queue = 'sales' | 'clock';

export class Store {
  private db: DatabaseSync;
  private key: Buffer;

  constructor(file: string, key: Buffer) {
    if (key.length !== 32) throw new Error('Bad storage key');
    this.key = key;
    this.db = new DatabaseSync(file);
    // FULL: a sale is on the disk before the customer sees "paid", even if the power goes
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS sales (id TEXT PRIMARY KEY, at TEXT NOT NULL, status TEXT NOT NULL, error TEXT, owner TEXT NOT NULL, body BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS clock (id TEXT PRIMARY KEY, at TEXT NOT NULL, status TEXT NOT NULL, error TEXT, owner TEXT NOT NULL, body BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS sales_status ON sales(status, at);
      CREATE INDEX IF NOT EXISTS clock_status ON clock(status, at);`);
  }

  private seal(label: string, value: unknown): Uint8Array {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv).setAAD(Buffer.from(label));
    const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
    return new Uint8Array(Buffer.concat([iv, c.getAuthTag(), data]));
  }

  private open<T>(label: string, blob: Uint8Array): T {
    const b = Buffer.from(blob);
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12)).setAAD(Buffer.from(label)).setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  }

  get<T>(k: string): T | null {
    const r = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: Uint8Array } | undefined;
    return r ? this.open<T>(`kv:${k}`, r.v) : null;
  }

  set(k: string, v: unknown) {
    if (v === null || v === undefined) this.db.prepare('DELETE FROM kv WHERE k = ?').run(k);
    else this.db.prepare('INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, this.seal(`kv:${k}`, v));
  }

  add(q: Queue, row: { id: string; at: string; owner: string; body: unknown; status?: QueueStatus }) {
    this.db.prepare(`INSERT INTO ${q}(id, at, status, owner, body) VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
      .run(row.id, row.at, row.status ?? 'pending', row.owner, this.seal(`${q}:${row.id}`, row.body));
  }

  private read<T>(q: Queue, r: any): Row<T> {
    return { id: r.id, at: r.at, status: r.status, error: r.error, owner: r.owner, body: this.open<T>(`${q}:${r.id}`, r.body) };
  }

  find<T>(q: Queue, id: string): Row<T> | null {
    const r = this.db.prepare(`SELECT * FROM ${q} WHERE id = ?`).get(id);
    return r ? this.read<T>(q, r) : null;
  }

  pending<T>(q: Queue, owner: string, limit: number, skip: string[] = []): Row<T>[] {
    const rows = this.db.prepare(`SELECT * FROM ${q} WHERE status = 'pending' AND owner = ? ORDER BY at, rowid LIMIT ?`).all(owner, limit + skip.length);
    return rows.map((r) => this.read<T>(q, r)).filter((r) => !skip.includes(r.id)).slice(0, limit);
  }

  between<T>(q: Queue, owner: string, from: string, to: string): Row<T>[] {
    return this.db.prepare(`SELECT * FROM ${q} WHERE owner = ? AND at >= ? AND at < ? ORDER BY at DESC`).all(owner, from, to).map((r) => this.read<T>(q, r));
  }

  mark(q: Queue, id: string, status: QueueStatus, error: string | null = null) {
    this.db.prepare(`UPDATE ${q} SET status = ?, error = ? WHERE id = ?`).run(status, error, id);
  }

  /** pending = will be sent. problems = refused, or taken for a store this till no longer belongs to. */
  counts(owner: string): { pending: number; problems: number } {
    const n = (sql: string, ...a: string[]) => (this.db.prepare(sql).get(...a) as { n: number }).n;
    return {
      pending: n("SELECT (SELECT count(*) FROM sales WHERE status='pending' AND owner=?) + (SELECT count(*) FROM clock WHERE status='pending' AND owner=?) AS n", owner, owner),
      problems: n("SELECT count(*) AS n FROM sales WHERE status='rejected' OR (status='pending' AND owner<>?)", owner),
    };
  }

  problems<T>(owner: string): Row<T>[] {
    return this.db.prepare("SELECT * FROM sales WHERE status='rejected' OR (status='pending' AND owner<>?) ORDER BY at").all(owner).map((r) => this.read<T>('sales', r));
  }

  /** Only records head office already has are ever removed. */
  prune(before: string) {
    this.db.prepare("DELETE FROM sales WHERE status = 'sent' AND at < ?").run(before);
    this.db.prepare("DELETE FROM clock WHERE status = 'sent' AND at < ?").run(before);
  }

  close() { this.db.close(); }
}
