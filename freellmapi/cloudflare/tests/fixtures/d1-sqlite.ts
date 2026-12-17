/**
 * A D1-shaped adapter over a real SQLite engine (`node:sqlite`).
 *
 * The mesh writes real SQL: uniqueness, `ON CONFLICT DO NOTHING`, leases and
 * retry updates. Testing it against a recording double would prove nothing, so
 * tests run against an actual database with the same statement surface D1
 * exposes (`prepare().bind().run()/all()/first()`, `meta.changes`).
 */
import { DatabaseSync } from 'node:sqlite';

export interface D1Meta {
  changes: number;
  last_row_id?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

interface BoundStatement {
  bind(...values: unknown[]): BoundStatement;
  run(): Promise<D1Result>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
}

class SqliteStatement implements BoundStatement {
  #params: unknown[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]): BoundStatement {
    const next = new SqliteStatement(this.db, this.sql);
    next.#params = values.map((value) => (value === undefined ? null : value));
    return next;
  }

  async run(): Promise<D1Result> {
    const statement = this.db.prepare(this.sql);
    const info = statement.run(...(this.#params as never[]));
    return { results: [], success: true, meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) } };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const rows = this.db.prepare(this.sql).all(...(this.#params as never[]));
    return { results: rows as T[], success: true, meta: { changes: 0 } };
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...(this.#params as never[])) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (column) return (row[column] ?? null) as T;
    return row as T;
  }
}

export class SqliteD1 {
  readonly db: DatabaseSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
  }

  prepare(sql: string): BoundStatement {
    return new SqliteStatement(this.db, sql);
  }

  async batch<T = Record<string, unknown>>(statements: BoundStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    for (const statement of statements) results.push((await statement.all()) as D1Result<T>);
    return results;
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    this.db.exec(sql);
    return { count: 1, duration: 0 };
  }

  close(): void {
    this.db.close();
  }
}
