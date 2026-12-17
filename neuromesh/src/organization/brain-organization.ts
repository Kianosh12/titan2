import type { BrainContract } from '../contracts/brain.js';
import { OrganizationGraph } from './graph.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import { validateBrainContractV2, validateBrainHierarchyV2 } from '../contracts/local-brain.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import { findOwnershipDisputes, validateBrainOwnership, validateOwnershipCoherence } from '../contracts/ownership.js';
import type { AuthorityDecisionRecord } from '../authority/enforcer.js';
import { AuthorityEnforcer } from '../authority/enforcer.js';
import { ValidationError } from '../errors.js';
import type { IssueList } from '../validation.js';

type PhaseOneBrain = BrainContract;

/**
 * Organization graph for M2.1 brains. The Phase 1 graph is wrapped, never
 * altered: `addBrain` here validates with the version-aware validator first, so
 * a `local` brain cannot enter through the graph's unchecked path by accident
 * in code that uses this class.
 */
export class BrainOrganization {
  readonly graph: OrganizationGraph;
  readonly #brains = new Map<string, BrainContractV2>();
  readonly #ownership = new Map<string, BrainOwnership>();

  constructor(graph: OrganizationGraph = new OrganizationGraph()) {
    this.graph = graph;
  }

  addBrain(value: unknown): BrainContractV2 {
    const brain = validateBrainContractV2(value);
    if (this.#brains.has(brain.brain_id)) {
      throw new ValidationError('BrainOrganization', [{ path: `$.brains[${brain.brain_id}]`, message: 'brain already registered' }]);
    }
    this.#brains.set(brain.brain_id, brain);
    this.graph.addBrain(brain as unknown as PhaseOneBrain);
    return brain;
  }

  addOwnership(value: unknown): BrainOwnership {
    const ownership = validateBrainOwnership(value);
    if (!this.#brains.has(ownership.brain_id)) {
      throw new ValidationError('BrainOrganization', [
        { path: `$.ownerships[${ownership.ownership_id}]`, message: `unknown brain "${ownership.brain_id}"` },
      ]);
    }
    if (this.#ownership.has(ownership.brain_id)) {
      throw new ValidationError('BrainOrganization', [
        { path: `$.ownerships[${ownership.ownership_id}]`, message: `brain "${ownership.brain_id}" already has an ownership record` },
      ]);
    }
    this.#ownership.set(ownership.brain_id, ownership);
    return ownership;
  }

  brains(): BrainContractV2[] {
    return [...this.#brains.values()];
  }

  brain(brainId: string): BrainContractV2 | undefined {
    return this.#brains.get(brainId);
  }

  localBrains(): BrainContractV2[] {
    return this.brains().filter((brain) => brain.type === 'local');
  }

  ownershipOf(brainId: string): BrainOwnership | undefined {
    return this.#ownership.get(brainId);
  }

  ownerships(): BrainOwnership[] {
    return [...this.#ownership.values()];
  }

  isAncestor(ancestorId: string, descendantId: string): boolean {
    let current = this.#brains.get(descendantId);
    let hops = 0;
    const limit = this.#brains.size + 1;
    while (current && hops <= limit) {
      const parent = current.governance.parent_brain_id;
      if (!parent) return false;
      if (parent === ancestorId) return true;
      current = this.#brains.get(parent);
      hops += 1;
    }
    return false;
  }

  descendants(brainId: string): BrainContractV2[] {
    return this.brains().filter((brain) => this.isAncestor(brainId, brain.brain_id));
  }

  brainsOfDomain(domain: string): BrainContractV2[] {
    return this.brains().filter((brain) => brain.scope.domains.includes(domain));
  }

  /** The brain whose ownership names this team, resolved through team ownership. */
  ownerOfTeam(teamId: string): BrainContractV2 | undefined {
    for (const ownership of this.#ownership.values()) {
      if (ownership.team_ownerships.some((team) => team.team_id === teamId)) {
        return this.#brains.get(ownership.brain_id);
      }
    }
    return undefined;
  }

  /**
   * A child brain may only be created by a brain holding department-formation
   * authority over a scope that contains the child, and the child's declared
   * parent must be the creator.
   */
  authorizeChild(parentId: string, childValue: unknown, now: string): AuthorityDecisionRecord {
    const parent = this.#brains.get(parentId);
    if (!parent) {
      throw new ValidationError('BrainOrganization', [{ path: '$.parent_brain_id', message: `unknown brain "${parentId}"` }]);
    }
    const child = validateBrainContractV2(childValue);
    const enforcer = new AuthorityEnforcer({ brains: this.brains() });
    const decision = enforcer.check({
      request_id: `req_child_${child.brain_id}`,
      brain: parent,
      area: 'department_formation',
      action: 'assign',
      target: {
        domains: child.scope.domains,
        unit_ids: child.scope.unit_ids,
        team_ids: child.scope.team_ids,
      },
      now,
    });
    const outOfScope =
      parent.type !== 'central' &&
      child.scope.domains.some((domain) => !parent.scope.domains.includes(domain));
    if (decision.outcome === 'allowed' && outOfScope) {
      return {
        ...decision,
        outcome: 'requires_escalation',
        reasons: [
          ...decision.reasons,
          { code: 'out_of_scope', message: 'child scope exceeds the parent scope' },
        ],
      };
    }
    return decision;
  }

  /**
   * Structural validation: the Phase 1 graph checks, the V2 hierarchy walker
   * that includes `local`, ownership coherence, and scope/ownership agreement.
   */
  validate(): void {
    this.graph.validate();
    validateBrainHierarchyV2(this.brains());
    validateOwnershipCoherence(this.ownerships());
    const issues: IssueList = [];
    for (const brain of this.#brains.values()) {
      const ownership = this.#ownership.get(brain.brain_id);
      if (!ownership) {
        issues.push({ path: `$.brains[${brain.brain_id}]`, message: 'brain has no ownership record' });
        continue;
      }
      if ((ownership.parent_brain_id ?? null) !== (brain.governance.parent_brain_id ?? null)) {
        issues.push({
          path: `$.ownerships[${brain.brain_id}].parent_brain_id`,
          message: 'ownership parent does not match the brain contract parent',
        });
      }
      const ownedDomains = new Set(ownership.domain_scopes.map((scope) => scope.domain));
      for (const domain of brain.scope.domains) {
        if (!ownedDomains.has(domain)) {
          issues.push({ path: `$.ownerships[${brain.brain_id}].domain_scopes`, message: `missing ownership for domain "${domain}"` });
        }
      }
      for (const domain of ownedDomains) {
        if (!brain.scope.domains.includes(domain)) {
          issues.push({ path: `$.ownerships[${brain.brain_id}].domain_scopes`, message: `claims domain "${domain}" outside the brain scope` });
        }
      }
      const ownedUnits = new Set(ownership.unit_scopes.map((scope) => scope.unit_id));
      for (const unit of brain.scope.unit_ids) {
        if (!ownedUnits.has(unit)) {
          issues.push({ path: `$.ownerships[${brain.brain_id}].unit_scopes`, message: `missing ownership for unit "${unit}"` });
        }
      }
      const ownedTeams = new Set(ownership.team_ownerships.map((team) => team.team_id));
      for (const team of brain.scope.team_ids) {
        if (!ownedTeams.has(team)) {
          issues.push({ path: `$.ownerships[${brain.brain_id}].team_ownerships`, message: `missing ownership for team "${team}"` });
        }
      }
    }
    for (const dispute of findOwnershipDisputes(this.ownerships())) {
      if (dispute.kind === 'conflicting_team') {
        issues.push({
          path: `$.ownerships[${dispute.target}]`,
          message: `team "${dispute.target}" is managed by ${dispute.claimant_brain_ids.join(', ')}`,
        });
      }
    }
    if (issues.length > 0) throw new ValidationError('BrainOrganization', issues);
  }
}
