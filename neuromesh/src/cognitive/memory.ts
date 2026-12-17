/**
 * Cognitive memory contract.
 *
 * Working context is scoped to a mission/brain and can be cleared per cycle.
 * Durable records carry provenance and are never silently widened to another
 * mission or brain. The in-memory adapter is explicitly process-local: it is
 * not a persistence provider and the runtime does not claim durability with it.
 */
import type { IssueList } from '../validation.js';
import { expectEnum, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import type { EngineContract, MemoryEntry } from './contracts.js';
import { validateEngineContract } from './contracts.js';

export interface CognitiveMemoryScope {
  mission_id: string;
  brain_id: string;
}

export interface CognitiveMemoryStore {
  read(tier: MemoryEntry['tier'], key: string, scope: CognitiveMemoryScope): MemoryEntry | null;
  write(entry: MemoryEntry, scope: CognitiveMemoryScope): MemoryEntry;
  list(tier: MemoryEntry['tier'], scope: CognitiveMemoryScope): MemoryEntry[];
  clearWorking(scope: CognitiveMemoryScope): number;
  contracts(): EngineContract[];
}

const ENTRY_ID = /^mem_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function validateMemoryEntry(value: unknown): MemoryEntry {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<MemoryEntry>;
  expectString(issues, record.entry_id, '$.entry_id', { pattern: ENTRY_ID });
  expectEnum(issues, record.tier, '$.tier', ['working', 'durable'] as const);
  expectString(issues, record.mission_id, '$.mission_id');
  expectString(issues, record.brain_id, '$.brain_id');
  expectString(issues, record.key, '$.key');
  expectString(issues, record.summary, '$.summary');
  expectIsoTimestamp(issues, record.created_at, '$.created_at');
  if (expectRecord(issues, record.provenance, '$.provenance')) {
    expectString(issues, (record.provenance as { origin?: unknown }).origin, '$.provenance.origin');
  }
  finish('memory entry', issues);
  return record as MemoryEntry;
}

function slug(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

/** Deterministic 8-hex digest, so an over-long key still yields a stable id. */
function digest(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Entry id: readable while it fits the 128-char id contract, otherwise a
 * digest of the parts. A real `msn_<uuid>` mission with a per-stage key
 * overflows the readable form, which used to fail validation outright.
 */
function memoryEntryId(tier: string, missionId: string, key: string): string {
  const readable = `mem_${slug(tier)}_${slug(missionId)}_${slug(key)}`;
  if (readable.length <= 128) return readable;
  return `mem_${slug(tier)}_${digest(missionId)}_${digest(key)}`;
}

export function createMemoryEntry(input: {
  tier: MemoryEntry['tier'];
  mission_id: string;
  brain_id: string;
  key: string;
  summary: string;
  created_at: string;
  provenance: MemoryEntry['provenance'];
}): MemoryEntry {
  const entry: MemoryEntry = {
    entry_id: memoryEntryId(input.tier, input.mission_id, input.key),
    tier: input.tier,
    mission_id: input.mission_id,
    brain_id: input.brain_id,
    key: input.key,
    summary: input.summary,
    provenance: input.provenance,
    created_at: input.created_at,
  };
  return validateMemoryEntry(entry);
}

export class InMemoryCognitiveMemory implements CognitiveMemoryStore {
  readonly #records = new Map<string, MemoryEntry>();
  readonly #contracts: EngineContract[] = [];

  /** Registers the memory engine contract for inspection; it does not run inference. */
  declareContract(contract: EngineContract): this {
    this.#contracts.push(validateEngineContract(contract));
    return this;
  }

  contracts(): EngineContract[] {
    return [...this.#contracts];
  }

  #key(tier: MemoryEntry['tier'], scope: CognitiveMemoryScope, key: string): string {
    return `${tier}|${scope.mission_id}|${scope.brain_id}|${key}`;
  }

  read(tier: MemoryEntry['tier'], key: string, scope: CognitiveMemoryScope): MemoryEntry | null {
    return this.#records.get(this.#key(tier, scope, key)) ?? null;
  }

  write(entry: MemoryEntry, scope: CognitiveMemoryScope): MemoryEntry {
    const validated = validateMemoryEntry(entry);
    if (validated.mission_id !== scope.mission_id || validated.brain_id !== scope.brain_id) {
      throw new Error('memory write crosses its mission or brain boundary');
    }
    if (validated.tier === 'durable' && validated.provenance.origin === undefined) {
      throw new Error('durable memory entries require provenance');
    }
    this.#records.set(this.#key(validated.tier, scope, validated.key), validated);
    return validated;
  }

  list(tier: MemoryEntry['tier'], scope: CognitiveMemoryScope): MemoryEntry[] {
    const prefix = `${tier}|${scope.mission_id}|${scope.brain_id}|`;
    return [...this.#records.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, entry]) => entry)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  clearWorking(scope: CognitiveMemoryScope): number {
    const prefix = `working|${scope.mission_id}|${scope.brain_id}|`;
    let removed = 0;
    for (const key of [...this.#records.keys()]) {
      if (key.startsWith(prefix)) {
        this.#records.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

/* ------------------------------------------------------------------ */
/* Single memory path (M2.3)                                           */
/* ------------------------------------------------------------------ */

export interface MemoryReference {
  key: string;
  tier: MemoryEntry['tier'];
}

export interface MemoryRefResolution {
  entries: MemoryEntry[];
  issues: string[];
}

/**
 * The only way the cognitive runtime touches memory. Every read and write is
 * scoped here, so no engine and no checkpoint can address another mission's or
 * brain's memory.
 */
export class CognitiveMemoryGateway {
  readonly #store: CognitiveMemoryStore;
  readonly #scope: CognitiveMemoryScope;

  constructor(store: CognitiveMemoryStore, scope: CognitiveMemoryScope) {
    this.#store = store;
    this.#scope = { mission_id: scope.mission_id, brain_id: scope.brain_id };
  }

  get scope(): CognitiveMemoryScope {
    return { ...this.#scope };
  }

  read(ref: MemoryReference): MemoryEntry | null {
    return this.#store.read(ref.tier, ref.key, this.#scope);
  }

  list(tier: MemoryEntry['tier']): MemoryEntry[] {
    return this.#store.list(tier, this.#scope);
  }

  writeWorking(entry: MemoryEntry): MemoryEntry {
    return this.#store.write({ ...entry, tier: 'working' }, this.#scope);
  }

  writeDurable(entry: MemoryEntry): MemoryEntry {
    if (entry.provenance === undefined) {
      throw new Error('durable memory entries require provenance');
    }
    return this.#store.write({ ...entry, tier: 'durable' }, this.#scope);
  }

  clearWorking(): number {
    return this.#store.clearWorking(this.#scope);
  }

  /**
   * Resolve caller-supplied references. Unknown keys are reported, never
   * silently dropped; a reference to another scope cannot even be expressed.
   */
  resolveRefs(refs: readonly MemoryReference[]): MemoryRefResolution {
    const entries: MemoryEntry[] = [];
    const issues: string[] = [];
    const seen = new Set<string>();
    for (const ref of refs) {
      const id = `${ref.tier}:${ref.key}`;
      if (seen.has(id)) {
        issues.push(`duplicate memory reference ${id}`);
        continue;
      }
      seen.add(id);
      const entry = this.read(ref);
      if (entry === null) {
        issues.push(`memory reference ${id} is not visible in this mission and brain scope`);
        continue;
      }
      entries.push(entry);
    }
    return { entries, issues };
  }
}
