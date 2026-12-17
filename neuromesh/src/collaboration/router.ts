/**
 * Sparse cognitive routing (Phase 4 §5, §14).
 *
 * Delivery target selection is a replaceable strategy. The default selector is
 * topic + scope + capability aware and never broadcasts: it intersects active
 * subscriptions with the event's topic, mission, domains and capability, then
 * bounds the fan-out. Queues are per-recipient and bounded; a full queue returns
 * backpressure instead of growing memory.
 *
 * Topology changes are proposals with evidence, risk and a rollback record; they
 * can add/remove direct links, topic subscriptions, team groups and switch the
 * recipient selector. Nothing here changes authority.
 *
 * Graph boundary: this is the *cognitive interaction graph*, not the execution
 * graph. It is a communication fabric between independent brains and is
 * deliberately not a DAG — two brains may address each other, and a third may
 * address the first, any number of times. Routing here never orders tasks,
 * never gates execution and is never validated by
 * `hierarchy/dependencies.ts`; conversely, an execution dependency never
 * constrains which brain may message which. See
 * `tests/graph-boundaries.test.ts`.
 */
import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { CognitiveEvent } from './events.js';
import { topicMatches, validateCognitiveEvent } from './events.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const SUBSCRIPTION_KINDS = ['mission', 'team', 'topic', 'capability', 'direct', 'temporary'] as const;
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number];

export const ROUTER_LIMITS = {
  max_subscriptions: 256,
  max_subscriptions_per_brain: 16,
  max_recipients_per_event: 8,
  max_queue_per_brain: 32,
  max_retained_events: 512,
} as const;

export interface Subscription {
  subscription_id: string;
  subscriber_brain_id: string;
  kind: SubscriptionKind;
  topics: string[];
  domains: string[];
  mission_ids: string[];
  capability_ids: string[];
  created_at: string;
  expires_at: string | null;
}

export interface SubscriptionInput {
  subscription_id: string;
  subscriber_brain_id: string;
  kind: SubscriptionKind;
  topics?: string[];
  domains?: string[];
  mission_ids?: string[];
  capability_ids?: string[];
  created_at: string;
  expires_at?: string | null;
}

export interface RouteDecision {
  event_id: string;
  recipients: string[];
  considered: number;
  dropped: string[];
  backpressure: boolean;
  reasons: string[];
}

export interface RecipientSelector {
  readonly strategy_id: string;
  readonly strategy_version: string;
  select(event: CognitiveEvent, subscriptions: readonly Subscription[], limits: { max_recipients: number }): string[];
}

export interface QueuedEvent {
  recipient: string;
  event: CognitiveEvent;
  enqueued_at: string;
}

/** Default sparse selector: intersection of topic, mission, domains, capability and direct target. */
export class TopicRecipientSelector implements RecipientSelector {
  readonly strategy_id = 'router.topic';
  readonly strategy_version = '1.0.0';

  select(event: CognitiveEvent, subscriptions: readonly Subscription[], limits: { max_recipients: number }): string[] {
    const target = typeof event.payload.data.target === 'string' ? event.payload.data.target : null;
    const capability = typeof event.payload.data.capability_id === 'string' ? event.payload.data.capability_id : null;
    const matches = subscriptions.filter((subscription) => {
      if (subscription.subscriber_brain_id === event.producer_brain_id) return false;
      if (subscription.topics.length > 0 && !subscription.topics.some((pattern) => topicMatches(pattern, event.topic))) return false;
      if (subscription.mission_ids.length > 0 && !subscription.mission_ids.includes(event.mission_id)) return false;
      if (subscription.domains.length > 0 && !subscription.domains.some((domain) => event.scope.domains.includes(domain))) return false;
      if (subscription.capability_ids.length > 0) {
        if (capability === null || !subscription.capability_ids.includes(capability)) return false;
      }
      if (subscription.kind === 'direct' && subscription.capability_ids.length === 0) {
        // direct subscriptions are keyed by their topic (the target brain) or a
        // payload target; both are allowed, anything else is not delivered.
        const direct = subscription.topics.some((pattern) => pattern === event.topic) || target === subscription.subscriber_brain_id;
        if (!direct) return false;
      }
      return true;
    });
    return [...new Set(matches.map((subscription) => subscription.subscriber_brain_id))].sort();
  }
}

export function validateSubscription(value: unknown): Subscription {
  const issues: IssueList = [];
  const subscription = (expectRecord(issues, value, '$') ? value : {}) as Partial<Subscription>;
  try {
    expectString(issues, subscription.subscription_id, '$.subscription_id');
    expectString(issues, subscription.subscriber_brain_id, '$.subscriber_brain_id');
    expectEnum(issues, subscription.kind, '$.kind', SUBSCRIPTION_KINDS);
    for (const key of ['topics', 'domains', 'mission_ids', 'capability_ids'] as const) {
      expectArray(issues, subscription[key], `$.${key}`);
    }
    expectIsoTimestamp(issues, subscription.created_at, '$.created_at');
    if (subscription.expires_at !== null && subscription.expires_at !== undefined) {
      expectIsoTimestamp(issues, subscription.expires_at, '$.expires_at');
    }
    if (subscription.topics !== undefined && subscription.topics.length > 8) {
      issues.push({ path: '$.topics', message: 'at most 8 topic patterns per subscription' });
    }
  } finally {
    finish('Subscription', issues);
  }
  return subscription as Subscription;
}

export class SparseEventRouter {
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #queues = new Map<string, QueuedEvent[]>();
  readonly #delivered = new Set<string>();
  #selector: RecipientSelector;
  readonly #now: () => string;
  readonly #isActive: (brainId: string) => boolean;
  #backpressure = 0;

  constructor(options: {
    isActive: (brainId: string) => boolean;
    selector?: RecipientSelector;
    now?: () => string;
  }) {
    this.#isActive = options.isActive;
    this.#selector = options.selector ?? new TopicRecipientSelector();
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  get selector(): RecipientSelector {
    return this.#selector;
  }

  setSelector(selector: RecipientSelector): RecipientSelector {
    const previous = this.#selector;
    this.#selector = selector;
    return previous;
  }

  get backpressureEvents(): number {
    return this.#backpressure;
  }

  subscriptions(): Subscription[] {
    return [...this.#subscriptions.values()]
      .map((subscription) => ({
        ...subscription,
        topics: [...subscription.topics],
        domains: [...subscription.domains],
        mission_ids: [...subscription.mission_ids],
        capability_ids: [...subscription.capability_ids],
      }))
      .sort((left, right) => left.subscription_id.localeCompare(right.subscription_id));
  }

  subscribe(inputInput: SubscriptionInput): Subscription {
    const input = validateSubscription({
      subscription_id: inputInput.subscription_id,
      subscriber_brain_id: inputInput.subscriber_brain_id,
      kind: inputInput.kind,
      topics: inputInput.topics ?? [],
      domains: inputInput.domains ?? [],
      mission_ids: inputInput.mission_ids ?? [],
      capability_ids: inputInput.capability_ids ?? [],
      created_at: inputInput.created_at,
      expires_at: inputInput.expires_at ?? null,
    });
    if (!this.#isActive(input.subscriber_brain_id)) {
      throw new HierarchyError('not_found', `subscriber ${input.subscriber_brain_id} is not an active mesh participant`);
    }
    if (this.#subscriptions.has(input.subscription_id)) {
      throw new HierarchyError('invalid_contract', `subscription ${input.subscription_id} already exists`);
    }
    if (this.#subscriptions.size >= ROUTER_LIMITS.max_subscriptions) {
      throw new HierarchyError('limit_exceeded', `router holds ${ROUTER_LIMITS.max_subscriptions} subscriptions`);
    }
    const mine = [...this.#subscriptions.values()].filter((subscription) => subscription.subscriber_brain_id === input.subscriber_brain_id);
    if (mine.length >= ROUTER_LIMITS.max_subscriptions_per_brain) {
      throw new HierarchyError('limit_exceeded', `${input.subscriber_brain_id} holds ${ROUTER_LIMITS.max_subscriptions_per_brain} subscriptions`);
    }
    this.#subscriptions.set(input.subscription_id, input);
    return validateSubscription(input);
  }

  unsubscribe(subscriptionId: string): boolean {
    return this.#subscriptions.delete(subscriptionId);
  }

  /** Temporary collaboration links are two direct subscriptions that expire. */
  temporaryLink(input: {
    link_id: string;
    brain_a: string;
    brain_b: string;
    topic: string;
    created_at: string;
    ttl_ms: number;
  }): Subscription[] {
    const expiresAt = new Date(Date.parse(input.created_at) + input.ttl_ms).toISOString();
    return [
      this.subscribe({
        subscription_id: `${input.link_id}_a2b`,
        subscriber_brain_id: input.brain_b,
        kind: 'temporary',
        topics: [input.topic],
        mission_ids: [],
        domains: [],
        capability_ids: [],
        created_at: input.created_at,
        expires_at: expiresAt,
      }),
      this.subscribe({
        subscription_id: `${input.link_id}_b2a`,
        subscriber_brain_id: input.brain_a,
        kind: 'temporary',
        topics: [input.topic],
        mission_ids: [],
        domains: [],
        capability_ids: [],
        created_at: input.created_at,
        expires_at: expiresAt,
      }),
    ];
  }

  pruneExpired(now = this.#now()): string[] {
    const removed: string[] = [];
    for (const [id, subscription] of [...this.#subscriptions.entries()]) {
      if (subscription.expires_at !== null && Date.parse(subscription.expires_at) <= Date.parse(now)) {
        this.#subscriptions.delete(id);
        removed.push(id);
      }
    }
    return removed.sort();
  }

  route(eventInput: unknown): RouteDecision {
    const event = validateCognitiveEvent(eventInput);
    this.pruneExpired(event.created_at);
    const considered = [...this.#subscriptions.values()].length;
    const selected = this.#selector.select(event, [...this.#subscriptions.values()], {
      max_recipients: ROUTER_LIMITS.max_recipients_per_event,
    });
    const dropped = selected.slice(ROUTER_LIMITS.max_recipients_per_event);
    const recipients = selected.slice(0, ROUTER_LIMITS.max_recipients_per_event);
    const reasons: string[] = [];
    if (dropped.length > 0) reasons.push(`fan-out capped at ${ROUTER_LIMITS.max_recipients_per_event}`);
    if (recipients.length === 0) reasons.push('no matching subscription');
    return {
      event_id: event.event_id,
      recipients,
      considered,
      dropped,
      backpressure: false,
      reasons,
    };
  }

  /** Enqueue one event for one recipient, deduplicated by event id per recipient. */
  enqueue(recipient: string, eventInput: unknown): 'queued' | 'duplicate' | 'backpressure' {
    const event = validateCognitiveEvent(eventInput);
    const key = `${recipient}:${event.event_id}`;
    if (this.#delivered.has(key)) return 'duplicate';
    const queue = this.#queues.get(recipient) ?? [];
    if (queue.length >= ROUTER_LIMITS.max_queue_per_brain) {
      this.#backpressure += 1;
      return 'backpressure';
    }
    queue.push({ recipient, event, enqueued_at: this.#now() });
    this.#queues.set(recipient, queue);
    this.#delivered.add(key);
    while (this.#delivered.size > ROUTER_LIMITS.max_retained_events * 4) {
      const oldest = this.#delivered.values().next().value;
      if (oldest === undefined) break;
      this.#delivered.delete(oldest);
    }
    return 'queued';
  }

  dispatch(eventInput: unknown): RouteDecision & { enqueued: number; duplicates: number; backpressured: number } {
    const decision = this.route(eventInput);
    let enqueued = 0;
    let duplicates = 0;
    let backpressured = 0;
    for (const recipient of decision.recipients) {
      const result = this.enqueue(recipient, eventInput);
      if (result === 'queued') enqueued += 1;
      else if (result === 'duplicate') duplicates += 1;
      else backpressured += 1;
    }
    return { ...decision, enqueued, duplicates, backpressured, backpressure: backpressured > 0 };
  }

  drain(recipient: string): QueuedEvent[] {
    const queue = this.#queues.get(recipient) ?? [];
    this.#queues.delete(recipient);
    return [...queue];
  }

  queueDepth(recipient: string): number {
    return this.#queues.get(recipient)?.length ?? 0;
  }
}

export const TOPOLOGY_CHANGE_KINDS = [
  'add_direct_link',
  'add_topic_subscription',
  'remove_subscription',
  'team_group',
  'switch_selector',
] as const;
export type TopologyChangeKind = (typeof TOPOLOGY_CHANGE_KINDS)[number];

export interface TopologyChange {
  kind: TopologyChangeKind;
  subscription?: SubscriptionInput;
  subscription_id?: string;
  selector?: RecipientSelector;
}

export interface TopologyProposal {
  proposal_id: string;
  contract_version: string;
  mission_id: string;
  changes: TopologyChange[];
  evidence_ids: string[];
  rationale: string;
  risk: 'low' | 'medium' | 'high';
  reversible: true;
  created_at: string;
}

export interface TopologyRecord {
  proposal_id: string;
  applied_at: string;
  added_subscription_ids: string[];
  removed_subscriptions: Subscription[];
  previous_selector: RecipientSelector;
  current_selector: RecipientSelector;
}

export function validateTopologyProposal(value: unknown): TopologyProposal {
  const issues: IssueList = [];
  const proposal = (expectRecord(issues, value, '$') ? value : {}) as Partial<TopologyProposal>;
  try {
    expectString(issues, proposal.proposal_id, '$.proposal_id');
    expectString(issues, proposal.contract_version, '$.contract_version');
    if (typeof proposal.contract_version === 'string' && !isVersion(proposal.contract_version)) {
      issues.push({ path: '$.contract_version', message: 'must be semver' });
    }
    expectString(issues, proposal.mission_id, '$.mission_id');
    expectArray(issues, proposal.changes, '$.changes', { minLength: 1 });
    if (Array.isArray(proposal.changes) && proposal.changes.length > 16) {
      issues.push({ path: '$.changes', message: 'at most 16 changes per proposal' });
    }
    check(issues, (proposal.evidence_ids ?? []).length > 0, '$.evidence_ids', 'a topology change needs evidence');
    expectString(issues, proposal.rationale, '$.rationale', { minLength: 8 });
    expectEnum(issues, proposal.risk, '$.risk', ['low', 'medium', 'high'] as const);
    check(issues, proposal.reversible === true, '$.reversible', 'topology changes must be reversible');
    expectIsoTimestamp(issues, proposal.created_at, '$.created_at');
  } finally {
    finish('TopologyProposal', issues);
  }
  return proposal as TopologyProposal;
}

/** Applies a topology proposal; the record is the exact rollback input. */
export function applyTopologyProposal(
  router: SparseEventRouter,
  proposalInput: unknown,
): TopologyRecord {
  const proposal = validateTopologyProposal(proposalInput);
  const record: TopologyRecord = {
    proposal_id: proposal.proposal_id,
    applied_at: proposal.created_at,
    added_subscription_ids: [],
    removed_subscriptions: [],
    previous_selector: router.selector,
    current_selector: router.selector,
  };
  for (const change of proposal.changes) {
    switch (change.kind) {
      case 'add_direct_link':
      case 'team_group':
        if (change.subscription) record.added_subscription_ids.push(router.subscribe(change.subscription).subscription_id);
        break;
      case 'add_topic_subscription':
        if (change.subscription) record.added_subscription_ids.push(router.subscribe(change.subscription).subscription_id);
        break;
      case 'remove_subscription': {
        if (!change.subscription_id) throw new HierarchyError('invalid_contract', 'remove_subscription needs an id');
        const existing = router.subscriptions().find((subscription) => subscription.subscription_id === change.subscription_id);
        if (existing && router.unsubscribe(change.subscription_id)) record.removed_subscriptions.push(existing);
        break;
      }
      case 'switch_selector': {
        if (!change.selector) throw new HierarchyError('invalid_contract', 'switch_selector needs a selector');
        record.current_selector = change.selector;
        router.setSelector(change.selector);
        break;
      }
    }
  }
  return record;
}

/**
 * Rollback reverses a record exactly: added subscriptions are removed, removed
 * ones re-subscribed, and a switch_selector is swapped back in place. The
 * `requires_rebuild` flag stays in the result for callers that keyed on it in
 * Phase 3-era code; no change currently needs it.
 */
export function rollbackTopologyProposal(router: SparseEventRouter, record: TopologyRecord): { reverted: string[]; requires_rebuild: boolean } {
  const reverted: string[] = [];
  if (record.previous_selector !== record.current_selector) {
    router.setSelector(record.previous_selector);
    reverted.push(`selector:${record.previous_selector.strategy_id}`);
  }
  for (const id of record.added_subscription_ids) {
    if (router.unsubscribe(id)) reverted.push(`removed:${id}`);
  }
  const current = router.subscriptions();
  for (const subscription of record.removed_subscriptions) {
    if (!current.some((entry) => entry.subscription_id === subscription.subscription_id)) {
      router.subscribe({
        subscription_id: subscription.subscription_id,
        subscriber_brain_id: subscription.subscriber_brain_id,
        kind: subscription.kind,
        topics: [...subscription.topics],
        domains: [...subscription.domains],
        mission_ids: [...subscription.mission_ids],
        capability_ids: [...subscription.capability_ids],
        created_at: subscription.created_at,
        expires_at: subscription.expires_at,
      });
      reverted.push(`restored:${subscription.subscription_id}`);
    }
  }
  return {
    reverted: reverted.sort(),
    requires_rebuild: false,
  };
}
