import type { MemoryId } from '../ids.js';
import type { MemoryQuery, MemoryRecord, MemoryStore } from '../contracts/memory.js';
import { validateMemoryRecord } from '../contracts/memory.js';

export interface InMemoryMemoryStoreOptions {
  clock?: () => string;
  max_records?: number;
}

/**
 * Minimal local memory adapter. It enforces validation, TTL retention and a
 * hard record cap so an unbounded working memory cannot grow unnoticed.
 */
export class InMemoryMemoryStore implements MemoryStore {
  readonly #records = new Map<string, MemoryRecord>();
  readonly #clock: () => string;
  readonly #maxRecords: number;

  constructor(options: InMemoryMemoryStoreOptions = {}) {
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#maxRecords = options.max_records ?? 1024;
  }

  write(record: MemoryRecord): void {
    validateMemoryRecord(record);
    if (this.#records.size >= this.#maxRecords && !this.#records.has(record.memory_id)) {
      throw new Error(`InMemoryMemoryStore: record cap ${this.#maxRecords} reached; forget entries first`);
    }
    this.#records.set(record.memory_id, structuredClone(record));
  }

  read(memoryId: MemoryId): MemoryRecord | undefined {
    const record = this.#records.get(memoryId);
    if (!record) return undefined;
    if (this.#expired(record)) {
      this.#records.delete(memoryId);
      return undefined;
    }
    return structuredClone(record);
  }

  query(query: MemoryQuery): MemoryRecord[] {
    const limit = query.limit ?? 50;
    const needle = query.text?.toLowerCase();
    const matches: MemoryRecord[] = [];
    for (const record of this.#records.values()) {
      if (this.#expired(record)) continue;
      if (query.kinds && !query.kinds.includes(record.kind)) continue;
      if (query.scope && record.scope !== query.scope) continue;
      if (query.owner_id && record.owner_id !== query.owner_id) continue;
      if (needle) {
        const haystack =
          record.content.format === 'text'
            ? String(record.content.value)
            : JSON.stringify(record.content.value);
        if (!haystack.toLowerCase().includes(needle)) continue;
      }
      matches.push(structuredClone(record));
      if (matches.length >= limit) break;
    }
    return matches;
  }

  forget(memoryId: MemoryId): boolean {
    return this.#records.delete(memoryId);
  }

  #expired(record: MemoryRecord): boolean {
    if (record.retention.policy !== 'session' || record.retention.ttl_ms === undefined) return false;
    const age = Date.parse(this.#clock()) - Date.parse(record.created_at);
    return age > record.retention.ttl_ms;
  }
}
