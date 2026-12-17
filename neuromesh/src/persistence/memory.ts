import { compareVersions } from '../version.js';
import type { MissionRecord } from '../contracts/mission.js';
import type {
  DefinitionStore,
  HistoryEntry,
  MissionRepository,
  PersistenceProvider,
  RuntimeStateRepository,
  VersionHistoryRepository,
} from './interfaces.js';
import { InMemoryMemoryStore } from './memory-store.js';

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryDefinitionStore<T> implements DefinitionStore<T> {
  readonly #items = new Map<string, T>();
  readonly #order: string[] = [];

  save(id: string, version: string, value: T): void {
    const key = `${id}@${version}`;
    if (!this.#items.has(key)) this.#order.push(key);
    this.#items.set(key, clone(value));
  }

  load(id: string, version?: string): T | undefined {
    if (version) {
      const exact = this.#items.get(`${id}@${version}`);
      return exact === undefined ? undefined : clone(exact);
    }
    let bestVersion: string | undefined;
    for (const key of this.#order) {
      if (!key.startsWith(`${id}@`)) continue;
      const candidate = key.slice(id.length + 1);
      if (!bestVersion || compareVersions(candidate, bestVersion) > 0) bestVersion = candidate;
    }
    return bestVersion ? clone(this.#items.get(`${id}@${bestVersion}`)!) : undefined;
  }

  versions(id: string): string[] {
    return this.#order
      .filter((key) => key.startsWith(`${id}@`))
      .map((key) => key.slice(id.length + 1))
      .sort(compareVersions);
  }

  list(): T[] {
    return [...this.#items.values()].map(clone);
  }
}

export class InMemoryMissionRepository implements MissionRepository {
  readonly #items = new Map<string, MissionRecord>();

  save(record: MissionRecord): void {
    this.#items.set(record.mission_id, clone(record));
  }

  load(missionId: string): MissionRecord | undefined {
    const record = this.#items.get(missionId as never);
    return record === undefined ? undefined : clone(record);
  }

  list(): MissionRecord[] {
    return [...this.#items.values()].map(clone);
  }
}

export class InMemoryRuntimeStateRepository implements RuntimeStateRepository {
  readonly #items = new Map<string, unknown>();

  save(key: string, value: unknown): void {
    this.#items.set(key, clone(value));
  }

  load(key: string): unknown {
    const value = this.#items.get(key);
    return value === undefined ? undefined : clone(value);
  }

  delete(key: string): boolean {
    return this.#items.delete(key);
  }

  keys(): string[] {
    return [...this.#items.keys()].sort();
  }
}

export class InMemoryVersionHistory implements VersionHistoryRepository {
  readonly #entries: HistoryEntry[] = [];

  append(entry: HistoryEntry): void {
    this.#entries.push(clone(entry));
  }

  history(scope: string, id: string): HistoryEntry[] {
    return this.#entries.filter((entry) => entry.scope === scope && entry.id === id).map(clone);
  }
}

export interface InMemoryPersistenceOptions {
  clock?: () => string;
}

export function createInMemoryPersistence(options: InMemoryPersistenceOptions = {}): PersistenceProvider {
  return {
    agents: new InMemoryDefinitionStore(),
    skills: new InMemoryDefinitionStore(),
    tools: new InMemoryDefinitionStore(),
    subagents: new InMemoryDefinitionStore(),
    models: new InMemoryDefinitionStore(),
    resources: new InMemoryDefinitionStore(),
    missions: new InMemoryMissionRepository(),
    runtime: new InMemoryRuntimeStateRepository(),
    history: new InMemoryVersionHistory(),
    memory: new InMemoryMemoryStore(options.clock ? { clock: options.clock } : {}),
  };
}
