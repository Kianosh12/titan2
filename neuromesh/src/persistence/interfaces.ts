import type { MissionRecord } from '../contracts/mission.js';
import type { MemoryStore } from '../contracts/memory.js';

/**
 * Persistence is a boundary, not an implementation detail. Phase 1 ships
 * in-memory adapters only; a D1, Postgres or file provider implements the same
 * interfaces later without touching the contracts.
 */
export interface DefinitionStore<T> {
  save(id: string, version: string, value: T): void;
  load(id: string, version?: string): T | undefined;
  versions(id: string): string[];
  list(): T[];
}

export interface MissionRepository {
  save(record: MissionRecord): void;
  load(mission_id: string): MissionRecord | undefined;
  list(): MissionRecord[];
}

export interface RuntimeStateRepository {
  save(key: string, value: unknown): void;
  load(key: string): unknown;
  delete(key: string): boolean;
  keys(): string[];
}

export interface HistoryEntry {
  scope: string;
  id: string;
  version: string;
  at: string;
  digest: string;
  payload: unknown;
}

export interface VersionHistoryRepository {
  append(entry: HistoryEntry): void;
  history(scope: string, id: string): HistoryEntry[];
}

export interface PersistenceProvider {
  agents: DefinitionStore<unknown>;
  skills: DefinitionStore<unknown>;
  tools: DefinitionStore<unknown>;
  subagents: DefinitionStore<unknown>;
  models: DefinitionStore<unknown>;
  resources: DefinitionStore<unknown>;
  missions: MissionRepository;
  runtime: RuntimeStateRepository;
  history: VersionHistoryRepository;
  memory: MemoryStore;
}
