/**
 * Mesh membership (M2.4).
 *
 * The membership registry is the single trusted source for "which brains exist,
 * what do they own, what may they do". Advertisements can only narrow what a
 * brain's contract and ownership already grant: registration refuses an
 * advertisement outside them, so a brain can never widen itself by advertising.
 */

import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import { validateBrainContractV2 } from '../contracts/local-brain.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import { validateBrainOwnership } from '../contracts/ownership.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import { isScopeContained, ownershipScope } from '../contracts/scope-relations.js';
import type {
  MeshBrainRecord,
  MeshBrainState,
  MeshCapability,
  MeshCapabilityRef,
} from './contracts.js';
import { validateCapabilityAdvertisement } from './contracts.js';

export interface MeshRegistrationInput {
  brain: BrainContractV2;
  ownership: BrainOwnership;
  capabilities: readonly MeshCapability[];
  state?: MeshBrainState;
  now: string;
  expires_at?: string | null;
}

export interface MeshDiscoveryQuery {
  capability_id?: string;
  action?: string;
  scope: FiniteScope;
  exclude_brain_id?: string;
  /** When true, candidates must be able to own the requested scope, not merely overlap it. */
  require_containment?: boolean;
}

export interface MeshCandidate {
  brain_id: string;
  brain_type: MeshBrainRecord['brain_type'];
  capabilities: readonly MeshCapability[];
  scope: FiniteScope;
  /** Domain-shared with the requested scope, in stable order. */
  shared_domains: readonly string[];
}

export class MeshMembershipError extends Error {
  readonly code: 'duplicate_brain' | 'invalid_registration' | 'unknown_brain' | 'advertisement_widens_ownership';

  constructor(code: MeshMembershipError['code'], message: string) {
    super(message);
    this.name = 'MeshMembershipError';
    this.code = code;
  }
}

export class MeshMembership {
  readonly #records = new Map<string, MeshBrainRecord>();

  get size(): number {
    return this.#records.size;
  }

  register(input: MeshRegistrationInput): MeshBrainRecord {
    const issues: IssueList = [];
    const brain = validateBrainContractV2(input.brain);
    const ownership = validateBrainOwnership(input.ownership);
    if (ownership.brain_id !== brain.brain_id) {
      issues.push({ path: '$.ownership.brain_id', message: 'ownership belongs to another brain' });
    }
    if ((ownership.parent_brain_id ?? null) !== (brain.governance.parent_brain_id ?? null)) {
      issues.push({ path: '$.ownership.parent_brain_id', message: 'ownership parent disagrees with the brain contract' });
    }
    const owned = ownershipScope(ownership);
    const declared: FiniteScope = {
      domains: [...brain.scope.domains],
      mission_ids: [...(brain.scope.mission_ids ?? [])],
      unit_ids: [...(brain.scope.unit_ids ?? [])],
      team_ids: [...(brain.scope.team_ids ?? [])],
    };
    if (!isScopeContained(owned, declared)) {
      issues.push({ path: '$.ownership', message: 'ownership exceeds the brain scope declared in its contract' });
    }
    finish('mesh registration', issues);
    if (this.#records.has(brain.brain_id)) {
      throw new MeshMembershipError('duplicate_brain', `brain ${brain.brain_id} is already registered`);
    }
    const capabilities = this.#checkedCapabilities(brain, ownership, input.capabilities);
    const record: MeshBrainRecord = Object.freeze({
      brain_id: brain.brain_id,
      brain_type: brain.type,
      parent_brain_id: brain.governance.parent_brain_id ?? null,
      decision_rights: [...brain.decision_rights] as readonly string[],
      scope: {
        domains: [...brain.scope.domains],
        mission_ids: [...(brain.scope.mission_ids ?? [])],
        unit_ids: [...(brain.scope.unit_ids ?? [])],
        team_ids: [...(brain.scope.team_ids ?? [])],
      } as FiniteScope,
      ownership,
      capabilities,
      state: input.state ?? 'active',
      registered_at: input.now,
      expires_at: input.expires_at ?? null,
    });
    this.#records.set(brain.brain_id, record);
    return record;
  }

  #checkedCapabilities(
    brain: BrainContractV2,
    ownership: BrainOwnership,
    capabilities: readonly MeshCapability[],
  ): readonly MeshCapability[] {
    try {
      return Object.freeze(
        validateCapabilityAdvertisement(capabilities, {
          brain_id: brain.brain_id,
          brain_type: brain.type,
          scope: brain.scope as FiniteScope,
          ownership,
        }).map((capability) => Object.freeze({ ...capability, actions: Object.freeze([...capability.actions]) })),
      );
    } catch (error) {
      throw new MeshMembershipError('advertisement_widens_ownership', (error as Error).message);
    }
  }

  advertise(brainId: string, capabilities: readonly MeshCapability[]): MeshBrainRecord {
    const record = this.require(brainId);
    const checked = this.#checkedCapabilities(
      {
        brain_id: record.brain_id,
        type: record.brain_type,
        scope: record.scope,
        governance: { parent_brain_id: record.parent_brain_id },
        decision_rights: record.decision_rights,
      } as unknown as BrainContractV2,
      record.ownership,
      capabilities,
    );
    const updated: MeshBrainRecord = Object.freeze({ ...record, capabilities: checked });
    this.#records.set(brainId, updated);
    return updated;
  }

  setState(brainId: string, state: MeshBrainState): MeshBrainRecord {
    const record = this.require(brainId);
    const updated: MeshBrainRecord = Object.freeze({ ...record, state });
    this.#records.set(brainId, updated);
    return updated;
  }

  remove(brainId: string): boolean {
    return this.#records.delete(brainId);
  }

  has(brainId: string): boolean {
    return this.#records.has(brainId);
  }

  get(brainId: string): MeshBrainRecord | undefined {
    return this.#records.get(brainId);
  }

  require(brainId: string): MeshBrainRecord {
    const record = this.#records.get(brainId);
    if (!record) throw new MeshMembershipError('unknown_brain', `brain ${brainId} is not registered in the mesh`);
    return record;
  }

  list(): readonly MeshBrainRecord[] {
    return [...this.#records.values()].sort((a, b) => a.brain_id.localeCompare(b.brain_id));
  }

  snapshot(): ReadonlyMap<string, MeshBrainRecord> {
    return new Map(this.#records);
  }

  /** Deterministic capability/ownership-aware discovery; no implicit broadcast. */
  discover(query: MeshDiscoveryQuery): MeshCandidate[] {
    const requireContainment = query.require_containment ?? true;
    const candidates: MeshCandidate[] = [];
    for (const record of this.list()) {
      if (record.state !== 'active') continue;
      if (record.brain_id === query.exclude_brain_id) continue;
      const matches = record.capabilities.filter((capability) => {
        if (query.capability_id && capability.capability_id !== query.capability_id) return false;
        if (query.action && !capability.actions.includes(query.action)) return false;
        return true;
      });
      if (matches.length === 0) continue;
      const owned = ownershipScope(record.ownership);
      if (!isScopeContained(query.scope, owned)) {
        if (requireContainment) continue;
        const overlaps = query.scope.domains.some((domain) => owned.domains.includes(domain));
        if (!overlaps) continue;
      }
      const workCapable = matches.some((capability) => query.scope.domains.every((domain) => capability.domain === domain));
      if (!workCapable) continue;
      const shared = query.scope.domains.filter((domain) => owned.domains.includes(domain));
      candidates.push({
        brain_id: record.brain_id,
        brain_type: record.brain_type,
        capabilities: matches,
        scope: owned,
        shared_domains: shared,
      });
    }
    return candidates.sort((a, b) => a.brain_id.localeCompare(b.brain_id));
  }

  /** True when the capability is advertised by a brain that can own `scope`. */
  canServe(brainId: string, reference: MeshCapabilityRef, scope: FiniteScope): boolean {
    const record = this.#records.get(brainId);
    if (!record || record.state !== 'active') return false;
    const advertised = record.capabilities.some(
      (capability) =>
        capability.capability_id === reference.capability_id && capability.actions.includes(reference.action),
    );
    if (!advertised) return false;
    const owned = ownershipScope(record.ownership);
    return isScopeContained(scope, owned) && isScopeContained(scope, record.scope);
  }
}
