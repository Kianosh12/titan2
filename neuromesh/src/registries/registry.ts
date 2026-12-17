import { DuplicateRegistrationError, IncompatibleContractError, NotFoundError, ValidationError } from '../errors.js';
import { CONTRACT_VERSION, assertCompatibleContract, compareVersions, isVersion } from '../version.js';

export interface VersionedItem {
  version: string;
}

export interface RegistryOptions<T extends VersionedItem> {
  collection: string;
  idOf: (item: T) => string;
  validate: (value: unknown) => T;
  supportedVersion?: string;
}

export interface ItemFilter {
  domain?: string;
}

/**
 * Version-aware, validate-on-write registry. Multiple versions of the same id
 * may coexist inside one major; an incompatible major is rejected outright
 * instead of being loaded best-effort.
 */
export class Registry<T extends VersionedItem> {
  readonly collection: string;
  protected readonly items = new Map<string, T>();
  protected readonly order: string[] = [];
  readonly #idOf: (item: T) => string;
  readonly #validate: (value: unknown) => T;
  readonly #supportedVersion: string;

  constructor(options: RegistryOptions<T>) {
    this.collection = options.collection;
    this.#idOf = options.idOf;
    this.#validate = options.validate;
    this.#supportedVersion = options.supportedVersion ?? CONTRACT_VERSION;
  }

  register(value: unknown): T {
    const item = this.#validate(value);
    const id = this.#idOf(item);
    if (!isVersion(item.version)) {
      throw new ValidationError(`${this.collection}:${id}`, [{ path: '$.version', message: 'must be a semver string' }]);
    }
    if (!assertCompatibleSafe(`${this.collection}:${id}`, item.version, this.#supportedVersion)) {
      throw new IncompatibleContractError(`${this.collection}:${id}`, this.#supportedVersion, item.version);
    }
    const key = this.#key(id, item.version);
    if (this.items.has(key)) throw new DuplicateRegistrationError(this.collection, id, item.version);
    this.items.set(key, item);
    this.order.push(key);
    return item;
  }

  get(id: string, version?: string): T {
    if (version) {
      const exact = this.items.get(this.#key(id, version));
      if (!exact) throw new NotFoundError(this.collection, `${id}@${version}`);
      return exact;
    }
    const latest = this.latest(id);
    if (!latest) throw new NotFoundError(this.collection, id);
    return latest;
  }

  latest(id: string): T | undefined {
    let best: T | undefined;
    for (const key of this.order) {
      if (!key.startsWith(`${id}@`)) continue;
      const item = this.items.get(key)!;
      if (!best || compareVersions(item.version, best.version) > 0) best = item;
    }
    return best;
  }

  versions(id: string): string[] {
    return this.order
      .filter((key) => key.startsWith(`${id}@`))
      .map((key) => this.items.get(key)!.version)
      .sort(compareVersions);
  }

  has(id: string, version?: string): boolean {
    if (version) return this.items.has(this.#key(id, version));
    return this.versions(id).length > 0;
  }

  list(filter: ItemFilter = {}): T[] {
    const latestById = new Map<string, T>();
    for (const key of this.order) {
      const item = this.items.get(key)!;
      const id = this.#idOf(item);
      const current = latestById.get(id);
      if (!current || compareVersions(item.version, current.version) > 0) latestById.set(id, item);
    }
    const all = [...latestById.values()];
    if (filter.domain) {
      return all.filter((item) => (item as unknown as { domain?: string }).domain === filter.domain);
    }
    return all;
  }

  size(): number {
    return this.order.length;
  }

  #key(id: string, version: string): string {
    return `${id}@${version}`;
  }
}

function assertCompatibleSafe(subject: string, version: string, supported: string): boolean {
  try {
    assertCompatibleContract(subject, version, supported);
    return true;
  } catch {
    return false;
  }
}
