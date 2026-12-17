/**
 * Adaptive model routing (Stage 3).
 *
 * Provider-agnostic: the router only knows model ids and the outcomes a caller
 * reports. It never invents a model id — a decision is always one of the
 * candidates the caller supplied or the caller's requested model — and it
 * switches away from a route only on measured, repeated failure, never on a
 * declared capability claim.
 */
export interface RouteCandidate {
  model_id: string;
  provider: string;
  /** Declared capabilities, recorded but never sufficient to switch a route. */
  capabilities?: string[];
}

export const ROUTE_OUTCOMES = ['success', 'failure', 'timeout', 'refused'] as const;
export type RouteOutcome = (typeof ROUTE_OUTCOMES)[number];

export interface RouteAttempt {
  model_id: string;
  provider: string;
  outcome: RouteOutcome;
  latency_ms: number;
  at: string;
}

export interface ModelReliability {
  model_id: string;
  provider: string;
  attempts: number;
  successes: number;
  failures: number;
  consecutive_failures: number;
  consecutive_successes: number;
  ewma_latency_ms: number | null;
  last_outcome: RouteOutcome | null;
  cooldown_until: string | null;
}

export interface AdaptiveRoutingPolicy {
  /** Consecutive failures that make a route ineligible for a cooldown. */
  failure_threshold: number;
  cooldown_ms: number;
  /** Successes needed before a route counts as proven for tie-breaking. */
  proven_successes: number;
}

export const DEFAULT_ROUTING_POLICY: Readonly<AdaptiveRoutingPolicy> = Object.freeze({
  failure_threshold: 2,
  cooldown_ms: 60_000,
  proven_successes: 1,
});

export interface RouteDecision {
  requested_model_id: string | null;
  model_id: string;
  provider: string;
  switched: boolean;
  reason: string;
  at: string;
}

export interface DecideInput {
  requested: string | null;
  candidates: RouteCandidate[];
  now?: string;
}

function iso(now: string | undefined): string {
  return now ?? new Date().toISOString();
}

export class AdaptiveModelRouter {
  readonly #policy: AdaptiveRoutingPolicy;
  readonly #states = new Map<string, ModelReliability>();
  readonly #decisions: RouteDecision[] = [];

  constructor(policy: AdaptiveRoutingPolicy = DEFAULT_ROUTING_POLICY) {
    this.#policy = { ...policy };
  }

  policy(): AdaptiveRoutingPolicy {
    return { ...this.#policy };
  }

  reliability(modelId: string): ModelReliability | null {
    const state = this.#states.get(modelId);
    return state ? { ...state } : null;
  }

  observe(attempt: RouteAttempt): ModelReliability {
    const previous =
      this.#states.get(attempt.model_id) ??
      ({
        model_id: attempt.model_id,
        provider: attempt.provider,
        attempts: 0,
        successes: 0,
        failures: 0,
        consecutive_failures: 0,
        consecutive_successes: 0,
        ewma_latency_ms: null,
        last_outcome: null,
        cooldown_until: null,
      } satisfies ModelReliability);
    const failed = attempt.outcome !== 'success';
    const next: ModelReliability = {
      ...previous,
      attempts: previous.attempts + 1,
      successes: previous.successes + (failed ? 0 : 1),
      failures: previous.failures + (failed ? 1 : 0),
      consecutive_failures: failed ? previous.consecutive_failures + 1 : 0,
      consecutive_successes: failed ? 0 : previous.consecutive_successes + 1,
      ewma_latency_ms:
        previous.ewma_latency_ms === null ? attempt.latency_ms : previous.ewma_latency_ms * 0.7 + attempt.latency_ms * 0.3,
      last_outcome: attempt.outcome,
      cooldown_until: failed && previous.consecutive_failures + 1 >= this.#policy.failure_threshold
        ? new Date(Date.parse(attempt.at) + this.#policy.cooldown_ms).toISOString()
        : previous.cooldown_until,
    };
    this.#states.set(attempt.model_id, next);
    return { ...next };
  }

  /** True when the route is not cooling down after repeated failure. */
  healthy(modelId: string, now: string): boolean {
    const state = this.#states.get(modelId);
    if (!state) return true;
    if (state.consecutive_failures < this.#policy.failure_threshold) return true;
    if (state.cooldown_until === null) return false;
    return Date.parse(now) >= Date.parse(state.cooldown_until);
  }

  decide(input: DecideInput): RouteDecision {
    const at = iso(input.now);
    if (input.candidates.length === 0 && input.requested === null) {
      throw new Error('routing needs a requested model or at least one candidate');
    }
    const candidates = [...input.candidates];
    const requested = input.requested;
    const byId = new Map(candidates.map((candidate) => [candidate.model_id, candidate]));
    const requestedCandidate = requested === null ? null : (byId.get(requested) ?? null);
    const healthyCandidates = candidates.filter((candidate) => this.healthy(candidate.model_id, at));

    if (requested !== null && this.healthy(requested, at)) {
      return this.record({
        requested_model_id: requested,
        model_id: requested,
        provider: requestedCandidate?.provider ?? 'requested',
        switched: false,
        reason: 'requested_route_healthy',
        at,
      });
    }

    if (healthyCandidates.length === 0) {
      const fallback = requestedCandidate ?? candidates[0] ?? (requested === null ? null : { model_id: requested, provider: 'requested' });
      if (!fallback) throw new Error('routing needs a requested model or at least one candidate');
      return this.record({
        requested_model_id: requested,
        model_id: fallback.model_id,
        provider: fallback.provider,
        switched: false,
        reason: requested !== null && this.#states.has(requested) ? 'no_healthy_candidate' : 'requested_route_healthy',
        at,
      });
    }

    // Prefer a route with proven successes, then fewer failures, then the
    // caller's own candidate order. Declared capabilities never rank a route.
    const ranked = healthyCandidates
      .map((candidate, index) => ({ candidate, index, state: this.#states.get(candidate.model_id) ?? null }))
      .sort((a, b) => {
        const proven = Number((b.state?.successes ?? 0) >= this.#policy.proven_successes) - Number((a.state?.successes ?? 0) >= this.#policy.proven_successes);
        if (proven !== 0) return proven;
        const failures = (a.state?.failures ?? 0) - (b.state?.failures ?? 0);
        if (failures !== 0) return failures;
        return a.index - b.index;
      });
    const chosen = ranked[0];
    if (!chosen) throw new Error('routing needs a requested model or at least one candidate');
    const failureNote = requested === null ? '' : ` after ${this.#states.get(requested)?.consecutive_failures ?? 0} failure(s)`;
    return this.record({
      requested_model_id: requested,
      model_id: chosen.candidate.model_id,
      provider: chosen.candidate.provider,
      switched: requested !== null && chosen.candidate.model_id !== requested,
      reason: requested === null ? 'candidate_selected' : `route_failover${failureNote}`,
      at,
    });
  }

  history(): RouteDecision[] {
    return this.#decisions.map((decision) => ({ ...decision }));
  }

  private record(decision: RouteDecision): RouteDecision {
    this.#decisions.push(decision);
    return decision;
  }
}
