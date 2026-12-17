/**
 * Dynamic organizational registry (Phase 3 §2, §7, §12).
 *
 * The registry stores organizational structure only. It never stores a grant,
 * a decision right or a delegation validity flag, so restoring a snapshot can
 * never restore authority: callers must revalidate delegation through M2.1
 * after `restore` (`authority_revalidation_required` is always true).
 *
 * Structure and membership are separate:
 * - `parent_node_id` is the structural home of a node.
 * - edges are dynamic membership, including temporary participation.
 */
import type { OrganizationalNode } from './contracts.js';
import { ALLOWED_PARENT_KINDS, HIERARCHY_CONTRACT_VERSION, NODE_KINDS, validateOrganizationalNode } from './contracts.js';
import { HierarchyError } from './errors.js';

export const MEMBERSHIP_RELATIONS = ['member', 'temporary', 'observer', 'replaces'] as const;
export type MembershipRelation = (typeof MEMBERSHIP_RELATIONS)[number];

export const ORGANIZATION_OPERATIONS = [
  'register',
  'join',
  'leave',
  'replace',
  'restructure',
  'dissolve',
  'health',
  'lifecycle',
] as const;
export type OrganizationOperation = (typeof ORGANIZATION_OPERATIONS)[number];

export interface MembershipEdge {
  child_node_id: string;
  parent_node_id: string;
  relation: MembershipRelation;
  joined_at: string;
  expires_at: string | null;
}

export interface OrganizationChange {
  revision: number;
  operation: OrganizationOperation;
  node_ids: string[];
  at: string;
  reason: string;
}

export interface OrganizationalSnapshot {
  contract_version: string;
  revision: number;
  nodes: OrganizationalNode[];
  edges: MembershipEdge[];
  changes: OrganizationChange[];
  taken_at: string;
}

export interface RegistryLimits {
  max_nodes: number;
  max_depth: number;
  max_members_per_parent: number;
  max_changes: number;
}

export const DEFAULT_REGISTRY_LIMITS: RegistryLimits = {
  max_nodes: 256,
  max_depth: 8,
  max_members_per_parent: 64,
  max_changes: 128,
};

export interface RestoreResult {
  revision: number;
  authority_revalidation_required: true;
  reason: string;
}

export interface StructuralIssue {
  path: string;
  message: string;
}

const LIFECYCLE_TRANSITIONS: Readonly<Record<string, readonly string[]>> = {
  proposed: ['active', 'suspended', 'retired'],
  active: ['suspended', 'draining', 'retired'],
  suspended: ['active', 'retired'],
  draining: ['retired'],
  retired: [],
};

function copyNode(node: OrganizationalNode): OrganizationalNode {
  return structuredClone(node);
}

export class OrganizationRegistry {
  readonly #nodes = new Map<string, OrganizationalNode>();
  readonly #edges = new Map<string, MembershipEdge>();
  readonly #changes: OrganizationChange[] = [];
  readonly #limits: RegistryLimits;
  readonly #now: () => string;
  #revision = 0;

  constructor(options: { limits?: Partial<RegistryLimits>; now?: () => string; revision?: number } = {}) {
    this.#limits = { ...DEFAULT_REGISTRY_LIMITS, ...options.limits };
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#revision = options.revision ?? 0;
  }

  get revision(): number {
    return this.#revision;
  }

  get limits(): RegistryLimits {
    return { ...this.#limits };
  }

  get size(): number {
    return this.#nodes.size;
  }

  get(nodeId: string): OrganizationalNode | undefined {
    const node = this.#nodes.get(nodeId);
    return node ? copyNode(node) : undefined;
  }

  require(nodeId: string): OrganizationalNode {
    const node = this.#nodes.get(nodeId);
    if (!node) throw new HierarchyError('not_found', `node ${nodeId} is not registered`);
    return copyNode(node);
  }

  all(): OrganizationalNode[] {
    return [...this.#nodes.values()]
      .map(copyNode)
      .sort((left, right) => left.node_id.localeCompare(right.node_id));
  }

  edges(): MembershipEdge[] {
    return [...this.#edges.values()].sort((left, right) =>
      `${left.parent_node_id}>${left.child_node_id}>${left.relation}`.localeCompare(
        `${right.parent_node_id}>${right.child_node_id}>${right.relation}`,
      ),
    );
  }

  membersOf(parentNodeId: string, options: { activeOnly?: boolean } = {}): OrganizationalNode[] {
    const activeOnly = options.activeOnly ?? true;
    const ids = new Set(
      this.edges()
        .filter((edge) => edge.parent_node_id === parentNodeId)
        .filter((edge) => !activeOnly || edge.expires_at === null || edge.expires_at > this.#now())
        .map((edge) => edge.child_node_id),
    );
    return [...ids]
      .map((id) => this.#nodes.get(id))
      .filter((node): node is OrganizationalNode => node !== undefined)
      .map(copyNode)
      .sort((left, right) => left.node_id.localeCompare(right.node_id));
  }

  central(): OrganizationalNode | undefined {
    return this.all().find((node) => node.node_kind === 'central_brain');
  }

  private bump(operation: OrganizationOperation, nodeIds: string[], reason: string): number {
    this.#revision += 1;
    this.#changes.push({ revision: this.#revision, operation, node_ids: [...nodeIds].sort(), at: this.#now(), reason });
    while (this.#changes.length > this.#limits.max_changes) this.#changes.shift();
    return this.#revision;
  }

  private assertRevision(expected: number | undefined): void {
    if (expected === undefined) return;
    if (expected !== this.#revision) {
      throw new HierarchyError('revision_conflict', `expected revision ${expected} but the registry is at ${this.#revision}`, {
        expected,
        actual: this.#revision,
      });
    }
  }

  private depthOf(parentId: string | null): number {
    let depth = 0;
    let cursor = parentId;
    const seen = new Set<string>();
    while (cursor !== null) {
      if (seen.has(cursor)) throw new HierarchyError('cycle', `cycle detected at ${cursor}`);
      seen.add(cursor);
      depth += 1;
      cursor = this.#nodes.get(cursor)?.parent_node_id ?? null;
      if (depth > this.#limits.max_depth) {
        throw new HierarchyError('limit_exceeded', `hierarchy depth exceeds ${this.#limits.max_depth}`);
      }
    }
    return depth;
  }

  private assertParentAllowed(node: OrganizationalNode, parentId: string | null): void {
    if (node.node_kind === 'central_brain') {
      if (parentId !== null) throw new HierarchyError('invalid_hierarchy', 'the Central Brain has no parent');
      return;
    }
    if (parentId === null) return;
    const parent = this.#nodes.get(parentId);
    if (!parent) throw new HierarchyError('not_found', `parent ${parentId} is not registered`);
    if (parent.lifecycle === 'retired') throw new HierarchyError('invalid_hierarchy', `parent ${parentId} is retired`);
    if (!ALLOWED_PARENT_KINDS[node.node_kind].includes(parent.node_kind)) {
      throw new HierarchyError(
        'invalid_hierarchy',
        `${node.node_kind} cannot be a child of ${parent.node_kind}`,
        { child: node.node_id, parent: parentId },
      );
    }
    if (node.parent_node_id === node.node_id) throw new HierarchyError('cycle', 'a node cannot be its own parent');
  }

  private edgeKey(parentId: string, childId: string, relation: MembershipRelation): string {
    return `${parentId}>${childId}>${relation}`;
  }

  private addEdge(parentId: string, childId: string, relation: MembershipRelation, expiresAt: string | null): void {
    const key = this.edgeKey(parentId, childId, relation);
    if (this.#edges.has(key)) return;
    const siblingCount = this.edges().filter((edge) => edge.parent_node_id === parentId).length;
    if (siblingCount >= this.#limits.max_members_per_parent) {
      throw new HierarchyError('limit_exceeded', `${parentId} reached ${this.#limits.max_members_per_parent} members`);
    }
    this.#edges.set(key, {
      parent_node_id: parentId,
      child_node_id: childId,
      relation,
      joined_at: this.#now(),
      expires_at: expiresAt,
    });
  }

  register(nodeInput: unknown, options: { expected_revision?: number } = {}): OrganizationalNode {
    const node = validateOrganizationalNode(nodeInput);
    this.assertRevision(options.expected_revision);
    if (this.#nodes.size >= this.#limits.max_nodes) {
      throw new HierarchyError('limit_exceeded', `registry reached ${this.#limits.max_nodes} nodes`);
    }
    if (this.#nodes.has(node.node_id)) {
      throw new HierarchyError('invalid_contract', `node ${node.node_id} is already registered`);
    }
    if (node.node_kind === 'central_brain' && [...this.#nodes.values()].some((entry) => entry.node_kind === 'central_brain')) {
      throw new HierarchyError('invalid_hierarchy', 'exactly one Central Brain is allowed');
    }
    if (node.parent_node_id !== null) this.assertParentAllowed(node, node.parent_node_id);
    this.depthOf(node.parent_node_id);
    if (node.parent_node_id !== null) this.addEdge(node.parent_node_id, node.node_id, 'member', null);
    this.#nodes.set(node.node_id, copyNode(node));
    this.bump('register', [node.node_id], `registered ${node.node_kind}`);
    return copyNode(node);
  }

  /** Dynamic joining: adds a membership edge without changing the structural home. */
  join(
    childId: string,
    parentId: string,
    options: { relation?: MembershipRelation; expires_at?: string | null; expected_revision?: number } = {},
  ): MembershipEdge {
    this.assertRevision(options.expected_revision);
    const child = this.require(childId);
    this.assertParentAllowed(child, parentId);
    this.depthOf(parentId);
    const relation = options.relation ?? 'member';
    const expiresAt = options.expires_at ?? null;
    this.addEdge(parentId, childId, relation, expiresAt);
    this.bump('join', [childId, parentId], `joined as ${relation}`);
    const edge = this.#edges.get(this.edgeKey(parentId, childId, relation));
    if (!edge) throw new HierarchyError('not_found', 'membership edge disappeared during join');
    return { ...edge };
  }

  leave(childId: string, parentId: string, options: { expected_revision?: number; reason?: string } = {}): void {
    this.assertRevision(options.expected_revision);
    const child = this.#nodes.get(childId);
    if (!child) throw new HierarchyError('not_found', `node ${childId} is not registered`);
    let removed = 0;
    for (const [key, edge] of [...this.#edges.entries()]) {
      if (edge.child_node_id === childId && edge.parent_node_id === parentId) {
        this.#edges.delete(key);
        removed += 1;
      }
    }
    if (removed === 0) throw new HierarchyError('not_found', `${childId} is not a member of ${parentId}`);
    if (child.parent_node_id === parentId) child.parent_node_id = null;
    this.bump('leave', [childId, parentId], options.reason ?? 'left the organization');
  }

  pruneExpired(now = this.#now()): MembershipEdge[] {
    const removed: MembershipEdge[] = [];
    for (const [key, edge] of [...this.#edges.entries()]) {
      if (edge.expires_at !== null && edge.expires_at <= now) {
        this.#edges.delete(key);
        removed.push(edge);
        const child = this.#nodes.get(edge.child_node_id);
        if (child && child.parent_node_id === edge.parent_node_id && edge.relation !== 'observer') {
          child.parent_node_id = null;
        }
      }
    }
    if (removed.length > 0) {
      this.bump('leave', removed.flatMap((edge) => [edge.child_node_id, edge.parent_node_id]), 'temporary participation expired');
    }
    return removed.sort((left, right) => left.child_node_id.localeCompare(right.child_node_id));
  }

  /**
   * Replace a node while preserving continuity: the replacement inherits the
   * structural home and every child edge of the node it replaces.
   */
  replace(
    oldNodeId: string,
    replacementInput: unknown,
    options: { expected_revision?: number } = {},
  ): OrganizationalNode {
    this.assertRevision(options.expected_revision);
    const old = this.#nodes.get(oldNodeId);
    if (!old) throw new HierarchyError('not_found', `node ${oldNodeId} is not registered`);
    const replacement = validateOrganizationalNode(replacementInput);
    if (replacement.node_kind !== old.node_kind) {
      throw new HierarchyError('invalid_hierarchy', 'a replacement must keep the node kind');
    }
    if (this.#nodes.has(replacement.node_id)) {
      throw new HierarchyError('invalid_contract', `node ${replacement.node_id} is already registered`);
    }
    if (replacement.parent_node_id !== old.parent_node_id) {
      throw new HierarchyError('invalid_hierarchy', 'a replacement must keep the structural parent');
    }
    this.assertParentAllowed(replacement, replacement.parent_node_id);
    this.#nodes.set(replacement.node_id, copyNode(replacement));

    for (const [key, edge] of [...this.#edges.entries()]) {
      if (edge.parent_node_id === oldNodeId) {
        this.#edges.delete(key);
        const child = this.#nodes.get(edge.child_node_id);
        if (child) child.parent_node_id = replacement.node_id;
        this.addEdge(replacement.node_id, edge.child_node_id, edge.relation, edge.expires_at);
      }
      if (edge.child_node_id === oldNodeId) {
        this.#edges.delete(key);
        this.addEdge(edge.parent_node_id, replacement.node_id, 'replaces', null);
      }
    }
    if (old.parent_node_id !== null) this.addEdge(old.parent_node_id, replacement.node_id, 'replaces', null);
    old.lifecycle = 'retired';
    this.bump('replace', [oldNodeId, replacement.node_id], 'node replaced with continuity');
    return copyNode(replacement);
  }

  restructure(
    parentId: string,
    input: { add?: readonly string[]; remove?: readonly string[]; reason: string },
    options: { expected_revision?: number } = {},
  ): OrganizationalSnapshot {
    this.assertRevision(options.expected_revision);
    if (!this.#nodes.has(parentId)) throw new HierarchyError('not_found', `node ${parentId} is not registered`);
    for (const childId of input.remove ?? []) this.leave(childId, parentId, { reason: `restructure: ${input.reason}` });
    for (const childId of input.add ?? []) this.join(childId, parentId, { relation: 'member' });
    this.bump('restructure', [parentId, ...(input.add ?? []), ...(input.remove ?? [])], input.reason);
    return this.snapshot();
  }

  dissolve(nodeId: string, input: { transfer_to?: string; reason: string }, options: { expected_revision?: number } = {}): void {
    this.assertRevision(options.expected_revision);
    const node = this.#nodes.get(nodeId);
    if (!node) throw new HierarchyError('not_found', `node ${nodeId} is not registered`);
    if (node.node_kind === 'central_brain') throw new HierarchyError('unauthorized', 'the Central Brain cannot be dissolved');
    const children = this.edges().filter((edge) => edge.parent_node_id === nodeId);
    const transferTo = input.transfer_to ?? null;
    if (children.length > 0 && transferTo === null) {
      throw new HierarchyError('invalid_hierarchy', 'dissolving a non-empty node requires transfer_to');
    }
    if (transferTo !== null) {
      const target = this.#nodes.get(transferTo);
      if (!target) throw new HierarchyError('not_found', `transfer target ${transferTo} is not registered`);
      for (const edge of children) {
        this.#edges.delete(this.edgeKey(edge.parent_node_id, edge.child_node_id, edge.relation));
        const child = this.#nodes.get(edge.child_node_id);
        if (child) child.parent_node_id = transferTo;
        this.addEdge(transferTo, edge.child_node_id, 'member', null);
      }
    }
    node.lifecycle = 'retired';
    this.bump('dissolve', [nodeId, ...(transferTo ? [transferTo] : [])], input.reason);
  }

  setHealth(nodeId: string, health: OrganizationalNode['health'], options: { expected_revision?: number } = {}): void {
    this.assertRevision(options.expected_revision);
    const node = this.#nodes.get(nodeId);
    if (!node) throw new HierarchyError('not_found', `node ${nodeId} is not registered`);
    node.health = health;
    this.bump('health', [nodeId], `health ${health}`);
  }

  setLifecycle(
    nodeId: string,
    lifecycle: OrganizationalNode['lifecycle'],
    options: { expected_revision?: number } = {},
  ): void {
    this.assertRevision(options.expected_revision);
    const node = this.#nodes.get(nodeId);
    if (!node) throw new HierarchyError('not_found', `node ${nodeId} is not registered`);
    const allowed = LIFECYCLE_TRANSITIONS[node.lifecycle] ?? [];
    if (!allowed.includes(lifecycle)) {
      throw new HierarchyError('invalid_hierarchy', `illegal lifecycle transition ${node.lifecycle} -> ${lifecycle}`);
    }
    node.lifecycle = lifecycle;
    this.bump('lifecycle', [nodeId], `lifecycle ${lifecycle}`);
  }

  verify(): StructuralIssue[] {
    const issues: StructuralIssue[] = [];
    const nodes = [...this.#nodes.values()];
    const central = nodes.filter((node) => node.node_kind === 'central_brain');
    if (central.length !== 1) issues.push({ path: '$.nodes', message: `expected exactly one Central Brain, found ${central.length}` });
    for (const node of nodes) {
      try {
        validateOrganizationalNode(node);
      } catch (error) {
        issues.push({ path: `$.nodes[${node.node_id}]`, message: (error as Error).message });
      }
      if (node.parent_node_id !== null) {
        const parent = this.#nodes.get(node.parent_node_id);
        if (!parent) {
          issues.push({ path: `$.nodes[${node.node_id}].parent_node_id`, message: 'parent is not registered' });
        } else if (!ALLOWED_PARENT_KINDS[node.node_kind].includes(parent.node_kind)) {
          issues.push({ path: `$.nodes[${node.node_id}].parent_node_id`, message: 'parent kind is not allowed' });
        }
      } else if (node.node_kind !== 'central_brain' && node.lifecycle === 'active') {
        issues.push({ path: `$.nodes[${node.node_id}].parent_node_id`, message: 'an active node has no structural parent' });
      }
      const seen = new Set<string>();
      let cursor: string | null = node.node_id;
      let hops = 0;
      while (cursor !== null) {
        if (seen.has(cursor)) {
          issues.push({ path: `$.nodes[${node.node_id}]`, message: 'cycle in the structural parent chain' });
          break;
        }
        seen.add(cursor);
        cursor = this.#nodes.get(cursor)?.parent_node_id ?? null;
        hops += 1;
        if (hops > this.#limits.max_depth + 1) break;
      }
    }
    for (const edge of this.#edges.values()) {
      if (!this.#nodes.has(edge.parent_node_id)) {
        issues.push({ path: `$.edges[${edge.child_node_id}]`, message: 'edge parent is not registered' });
      }
      if (!this.#nodes.has(edge.child_node_id)) {
        issues.push({ path: `$.edges[${edge.child_node_id}]`, message: 'edge child is not registered' });
      }
    }
    return issues;
  }

  snapshot(): OrganizationalSnapshot {
    return {
      contract_version: HIERARCHY_CONTRACT_VERSION,
      revision: this.#revision,
      nodes: this.all(),
      edges: this.edges(),
      changes: this.#changes.map((change) => ({ ...change, node_ids: [...change.node_ids] })),
      taken_at: this.#now(),
    };
  }

  /**
   * Restores structure and membership. Authority is deliberately absent from a
   * snapshot; caller must revalidate every delegation after this call.
   */
  restore(snapshotInput: unknown, options: { expected_revision?: number } = {}): RestoreResult {
    const snapshot = snapshotInput as Partial<OrganizationalSnapshot> | null;
    if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges)) {
      throw new HierarchyError('invalid_contract', 'snapshot must contain nodes and edges arrays');
    }
    if (typeof snapshot.revision !== 'number' || !Number.isInteger(snapshot.revision) || snapshot.revision < 0) {
      throw new HierarchyError('invalid_contract', 'snapshot revision must be a non-negative integer');
    }
    this.assertRevision(options.expected_revision);
    const nodes = snapshot.nodes.map((node) => validateOrganizationalNode(node));
    if (nodes.length > this.#limits.max_nodes) throw new HierarchyError('limit_exceeded', 'snapshot exceeds the node limit');
    const centralCount = nodes.filter((node) => node.node_kind === 'central_brain').length;
    if (centralCount > 1) throw new HierarchyError('invalid_hierarchy', 'snapshot contains more than one Central Brain');
    const ids = new Set(nodes.map((node) => node.node_id));
    if (ids.size !== nodes.length) throw new HierarchyError('invalid_contract', 'snapshot contains duplicate node ids');
    const edges: MembershipEdge[] = [];
    for (const edge of snapshot.edges) {
      if (!edge || typeof edge !== 'object') throw new HierarchyError('invalid_contract', 'malformed membership edge');
      if (!MEMBERSHIP_RELATIONS.includes(edge.relation)) throw new HierarchyError('invalid_contract', 'unknown membership relation');
      if (!ids.has(edge.parent_node_id) || !ids.has(edge.child_node_id)) {
        throw new HierarchyError('invalid_contract', 'membership edge references an unknown node');
      }
      edges.push({ ...edge });
    }
    if (edges.length > this.#limits.max_nodes * this.#limits.max_members_per_parent) {
      throw new HierarchyError('limit_exceeded', 'snapshot edge count exceeds the limit');
    }
    this.#nodes.clear();
    this.#edges.clear();
    for (const node of nodes) this.#nodes.set(node.node_id, copyNode(node));
    for (const edge of edges) this.#edges.set(this.edgeKey(edge.parent_node_id, edge.child_node_id, edge.relation), edge);
    const issues = this.verify();
    if (issues.length > 0) {
      throw new HierarchyError('stale_organization', 'snapshot failed structural verification', { issues });
    }
    this.#revision = snapshot.revision;
    this.#changes.push({
      revision: snapshot.revision,
      operation: 'restructure',
      node_ids: nodes.map((node) => node.node_id).sort(),
      at: this.#now(),
      reason: 'restored from snapshot',
    });
    return {
      revision: this.#revision,
      authority_revalidation_required: true,
      reason: 'authority and grants are never restored from an organizational snapshot',
    };
  }

  changes(): OrganizationChange[] {
    return this.#changes.map((change) => ({ ...change, node_ids: [...change.node_ids] }));
  }
}

export function emptyOrganizationSnapshot(now = new Date().toISOString()): OrganizationalSnapshot {
  return {
    contract_version: HIERARCHY_CONTRACT_VERSION,
    revision: 0,
    nodes: [],
    edges: [],
    changes: [],
    taken_at: now,
  };
}

export function isNodeKind(value: string): value is OrganizationalNode['node_kind'] {
  return (NODE_KINDS as readonly string[]).includes(value);
}
