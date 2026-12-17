/**
 * In-memory D1 over `node:sqlite` for tests that need the real store on a real
 * SQLite engine without Miniflare.
 *
 * The adapter is shaped like the binding the mission code consumes: prepared
 * statements, batch and exec. The parts an in-memory engine cannot honour —
 * sessions and the deprecated dump() — throw a named error instead of
 * pretending to work.
 */
import { DatabaseSync } from 'node:sqlite';

/** D1's `?NNN` placeholders are bound by index; plain `?` by position. */
function placeholders(sql: string): { sql: string; order: (position: number) => number } {
  const order: number[] = [];
  const rewritten = sql.replace(/\?(\d+)/g, (_, index: string) => {
    order.push(Number(index) - 1);
    return '?';
  });
  return {
    sql: rewritten,
    // 1-based placeholder position -> 0-based index into the bound values.
    order: (position) => (order.length === 0 ? position - 1 : order[position - 1]!),
  };
}

function meta(changes: number, duration: number): D1Meta & Record<string, unknown> {
  // node:sqlite reports the changed-row count only; the counters D1 adds for a
  // network database (rows read, size, last row id) are reported as 0.
  return { duration, size_after: 0, rows_read: 0, rows_written: changes, last_row_id: 0, changed_db: changes > 0, changes };
}

class SqliteStatement implements D1PreparedStatement {
  private params: unknown[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly query: { sql: string; order: (position: number) => number },
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.params = values;
    return this;
  }

  private bound(): unknown[] {
    if (this.params.length === 0) return [];
    return this.params.map((_, index) => this.params[this.query.order(index + 1)]!);
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const row = this.db.prepare(this.query.sql).get(...(this.bound() as never[]));
    if (row === undefined) return null;
    return (colName === undefined ? row : (row as Record<string, unknown>)[colName]) as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const started = Date.now();
    const result = this.db.prepare(this.query.sql).run(...(this.bound() as never[]));
    return { success: true, meta: meta(Number(result.changes), Date.now() - started), results: [] };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const started = Date.now();
    const results = this.db.prepare(this.query.sql).all(...(this.bound() as never[])) as T[];
    return { success: true, meta: meta(0, Date.now() - started), results };
  }

  raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw(): Promise<never> {
    throw new Error('d1-memory: raw() is not implemented; no mission-store path uses it');
  }
}

class SqliteDatabase implements D1Database {
  constructor(private readonly db: DatabaseSync) {}

  prepare(query: string): D1PreparedStatement {
    return new SqliteStatement(this.db, placeholders(query));
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    for (const statement of statements) results.push(await statement.run<T>());
    return results;
  }

  async exec(query: string): Promise<D1ExecResult> {
    const started = Date.now();
    this.db.exec(query);
    return { count: 0, duration: Date.now() - started };
  }

  withSession(): D1DatabaseSession {
    throw new Error('d1-memory: sessions are not implemented in the in-memory fixture');
  }

  async dump(): Promise<ArrayBuffer> {
    throw new Error('d1-memory: dump() is not implemented in the in-memory fixture');
  }
}

/** A fresh in-memory D1 with `migrations` applied, in order. */
export function createMemoryDb(migrations: readonly string[]): D1Database {
  const db = new DatabaseSync(':memory:');
  for (const sql of migrations) db.exec(sql);
  return new SqliteDatabase(db);
}
