import type { D1DatabaseLike, D1StatementLike } from '../../src/durable/adapters/d1/adapter.js';

interface Entry {
  sql: string;
  params: unknown[];
}

interface BatchResult {
  success: boolean;
  results: Record<string, unknown>[];
  meta: Record<string, unknown>;
}

/** D1 statement proxy; records the SQL and bound values. */
export class HttpStatement implements D1StatementLike {
  constructor(
    readonly db: HttpD1Database,
    readonly sql: string,
    readonly params: readonly unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1StatementLike {
    return new HttpStatement(this.db, this.sql, values);
  }

  async all<T = Record<string, unknown>>(): Promise<{ success: boolean; results: T[] }> {
    const response = await this.db.exec('/all', [{ sql: this.sql, params: [...this.params] }]);
    const result = response.result as { success?: boolean; results?: T[] } | undefined;
    return { success: result?.success ?? true, results: result?.results ?? [] };
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const response = await this.db.exec('/first', [{ sql: this.sql, params: [...this.params] }]);
    return (response.row as T | null) ?? null;
  }
}

/**
 * A D1-shaped database that forwards every call to the local `wrangler dev`
 * worker over HTTP. It is the bridge between the L2 adapter and real D1.
 */
export class HttpD1Database implements D1DatabaseLike {
  readonly url: string;
  maxParameters = 0;
  batchCalls = 0;

  constructor(url: string) {
    this.url = url;
  }

  prepare(sql: string): D1StatementLike {
    return new HttpStatement(this, sql);
  }

  async batch(statements: D1StatementLike[]): Promise<BatchResult[]> {
    this.batchCalls += 1;
    const entries = statements.map((statement) => {
      const http = statement as HttpStatement;
      this.maxParameters = Math.max(this.maxParameters, http.params.length);
      return { sql: http.sql, params: [...http.params] } satisfies Entry;
    });
    const response = await this.exec('/batch', entries);
    return (response.results as BatchResult[]) ?? [];
  }

  async exec(path: string, statements: Entry[]): Promise<Record<string, unknown>> {
    const response = await fetch(`${this.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ statements }),
    });
    const text = await response.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`D1 executor returned non-JSON (${response.status}): ${text.slice(0, 200)}`);
    }
    if (!response.ok) {
      throw new Error(`D1 executor failed: ${String(parsed.error ?? response.status)}`);
    }
    return parsed;
  }
}
