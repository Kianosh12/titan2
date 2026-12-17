/**
 * Agent Pro budget authority.
 *
 * One generously sized profile, one resolver that never shrinks an explicit
 * request behind the caller's back, and one ledger that keeps transport
 * failures, retries and confirmed model invocations apart.
 *
 * Scope: Agent Pro missions only. `DEFAULT_BUDGET` (contracts.ts) stays the
 * shared team-channel default so Agent Lite keeps its behaviour; the profile
 * here is applied by the Agent Pro entry points (neuromesh catalog/runner).
 */
import { DEFAULT_BUDGET, type RunBudget } from './contracts';

/**
 * The Agent Pro budget a long autonomous mission runs on.
 *
 * `max_model_calls` and `max_total_tokens` are generous on purpose: a normal
 * multi-hour mission must not stop because a small default ran out. Tokens are
 * counted only from provider-reported (or explicitly estimated) usage, so a
 * build that reports no usage is never silently billed at zero.
 *
 * `max_concurrency` is the *configured intent*. The engine clamps it to the
 * verified runtime capacity it is given (Phase 1: one shared CLI session = 1);
 * that clamp is reported, never silent.
 *
 * There is deliberately no wall-clock cap and no task-count cap: neither is an
 * infrastructure limit, and both would end a healthy long mission.
 */
export const AGENT_PRO_BUDGET: RunBudget = {
  max_model_calls: 2000,
  max_tool_calls: 10_000,
  max_total_tokens: 20_000_000,
  max_concurrency: 3,
  max_retries_per_task: 5,
  max_correction_cycles: 1,
  max_transport_failures: 100,
};

/** Per-turn generation ceiling (see turn-budget.ts); a turn, not the mission. */
export const AGENT_PRO_TURN_OUTPUT_TOKENS = 10_000;

/** Analytic estimate used only when a provider reports no usage at all. */
export function estimateTokensFromChars(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars / 4);
}

export interface BudgetUsage {
  /** Every model round trip this mission dispatched, retries included. */
  attempted_calls: number;
  /** Turns that really reached a model and came back (usage may be missing). */
  confirmed_invocations: number;
  /** Dispatched but the outcome is unknowable (transport died after send). */
  unknown_outcomes: number;
  transport_failures: number;
  retries: number;
  tool_calls: number;
  /** Provider-reported usage only. */
  prompt_tokens: number;
  completion_tokens: number;
  /** Analytic estimate for turns whose provider reported no usage. */
  estimated_tokens: number;
  missing_usage_records: number;
}

export type BudgetLimit = 'max_model_calls' | 'max_total_tokens' | 'max_tool_calls' | 'max_transport_failures';

export interface BudgetStop {
  /** The internal limit that was reached. */
  limit: BudgetLimit;
  configured: number;
  consumed: number;
  remaining: 0;
  detail: string;
}

/** Why a mission stopped, on the axis that actually decides it. */
export type StopClass = 'budget_exhausted' | 'provider_quota' | 'transport_outage' | 'runtime_deadline';

export interface BudgetLedger {
  configured: RunBudget;
  effective: RunBudget;
  consumed: BudgetUsage;
  remaining: {
    model_calls: number;
    total_tokens: number;
    tool_calls: number;
    transport_failures: number | null;
  };
  /** Non-null exactly when an internal budget limit stopped the mission. */
  stop: BudgetStop | null;
  /** Budget fields reduced by a verified runtime ceiling, with the reason. */
  clamps: BudgetClamp[];
}

export interface BudgetClamp {
  field: keyof RunBudget;
  requested: number;
  effective: number;
  reason: string;
}

export function emptyUsage(): BudgetUsage {
  return {
    attempted_calls: 0,
    confirmed_invocations: 0,
    unknown_outcomes: 0,
    transport_failures: 0,
    retries: 0,
    tool_calls: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    estimated_tokens: 0,
    missing_usage_records: 0,
  };
}

/** Tokens this mission is accounted for: measured usage plus estimates. */
export function accountedTokens(usage: BudgetUsage): number {
  return usage.prompt_tokens + usage.completion_tokens + usage.estimated_tokens;
}

const BUDGET_FIELDS: readonly (keyof RunBudget)[] = [
  'max_model_calls',
  'max_tool_calls',
  'max_total_tokens',
  'max_concurrency',
  'max_retries_per_task',
  'max_correction_cycles',
  'max_transport_failures',
];

/**
 * Merge an explicit request over a profile.
 *
 * An explicit finite, positive request always wins, larger or smaller: a
 * smaller number is a deliberate ask, and the failure mode to avoid is a
 * requested budget silently replaced by a hidden default. A malformed value
 * (string, NaN, 0, negative) is ignored and recorded as a clamp so it is never
 * invisible.
 */
export function resolveRunBudget(
  requested: Partial<RunBudget> | null | undefined,
  profile: RunBudget = DEFAULT_BUDGET,
): { budget: RunBudget; clamps: BudgetClamp[] } {
  const budget: RunBudget = { ...profile };
  const clamps: BudgetClamp[] = [];
  if (!requested || typeof requested !== 'object') return { budget, clamps };
  const raw = requested as Record<string, unknown>;
  for (const field of BUDGET_FIELDS) {
    if (!(field in raw)) continue;
    const value = raw[field];
    if (value === undefined || value === null) continue;
    const n = typeof value === 'number' ? value : Number.NaN;
    // `0` is a real request for the fields that count allowed retries; a ceiling
    // of zero calls or zero tokens would stop the mission before its first turn.
    const zeroAllowed = field === 'max_retries_per_task' || field === 'max_correction_cycles';
    if (!Number.isFinite(n) || n < 0 || (n === 0 && !zeroAllowed)) {
      const fallback = budget[field];
      if (typeof fallback === 'number') {
        clamps.push({ field, requested: Number.isFinite(n) ? n : 0, effective: fallback, reason: 'invalid request value; profile value kept' });
      }
      continue;
    }
    (budget as unknown as Record<string, number>)[field] = Math.floor(n);
  }
  return { budget, clamps };
}

/**
 * Apply a verified runtime ceiling to the configured intent. Only fields the
 * ceiling actually bounds are reduced, and every reduction is returned.
 */
export function applyCapacity(
  budget: RunBudget,
  capacity: { max_concurrent?: number | null; advertised_max_concurrent?: number | null; source?: string } | null | undefined,
): { budget: RunBudget; clamps: BudgetClamp[] } {
  const declared = capacity?.max_concurrent;
  if (!capacity || typeof declared !== 'number' || !Number.isFinite(declared) || declared <= 0) {
    return { budget, clamps: [] };
  }
  const capped = Math.min(budget.max_concurrency, Math.max(1, Math.floor(declared)));
  if (capped === budget.max_concurrency) return { budget, clamps: [] };
  return {
    budget: { ...budget, max_concurrency: capped },
    clamps: [
      {
        field: 'max_concurrency',
        requested: budget.max_concurrency,
        effective: capped,
        reason: `verified runtime capacity${capacity.source ? ` (${capacity.source})` : ''}`,
      },
    ],
  };
}

/**
 * The internal limits that can end a mission, checked in one place.
 *
 * Order matters for the report: whatever stopped the mission is named exactly
 * once, and a limit that was never measured (no usage reported) is never
 * claimed as enforced.
 */
export function budgetStopOf(usage: BudgetUsage, budget: RunBudget): BudgetStop | null {
  const tokens = accountedTokens(usage);
  if (budget.max_total_tokens > 0 && tokens >= budget.max_total_tokens) {
    return {
      limit: 'max_total_tokens',
      configured: budget.max_total_tokens,
      consumed: tokens,
      remaining: 0,
      detail: `token budget exhausted: ${tokens} of ${budget.max_total_tokens} tokens accounted`,
    };
  }
  const transportLimit = budget.max_transport_failures;
  if (typeof transportLimit === 'number' && transportLimit > 0 && usage.transport_failures >= transportLimit) {
    return {
      limit: 'max_transport_failures',
      configured: transportLimit,
      consumed: usage.transport_failures,
      remaining: 0,
      detail: `transport failure budget exhausted: ${usage.transport_failures} of ${transportLimit} failures`,
    };
  }
  if (budget.max_model_calls > 0 && usage.confirmed_invocations >= budget.max_model_calls) {
    return {
      limit: 'max_model_calls',
      configured: budget.max_model_calls,
      consumed: usage.confirmed_invocations,
      remaining: 0,
      detail: `model call budget exhausted: ${usage.confirmed_invocations}/${budget.max_model_calls} invocations used`,
    };
  }
  if (budget.max_tool_calls > 0 && usage.tool_calls >= budget.max_tool_calls) {
    return {
      limit: 'max_tool_calls',
      configured: budget.max_tool_calls,
      consumed: usage.tool_calls,
      remaining: 0,
      detail: `tool budget exhausted: ${usage.tool_calls}/${budget.max_tool_calls} tool calls used`,
    };
  }
  return null;
}

/** Field-wise maximum: a persisted ledger never regresses on a replayed write. */
export function mergeUsage(a: BudgetUsage, b: BudgetUsage): BudgetUsage {
  const max = (x: number, y: number) => Math.max(x, y);
  return {
    attempted_calls: max(a.attempted_calls, b.attempted_calls),
    confirmed_invocations: max(a.confirmed_invocations, b.confirmed_invocations),
    unknown_outcomes: max(a.unknown_outcomes, b.unknown_outcomes),
    transport_failures: max(a.transport_failures, b.transport_failures),
    retries: max(a.retries, b.retries),
    tool_calls: max(a.tool_calls, b.tool_calls),
    prompt_tokens: max(a.prompt_tokens, b.prompt_tokens),
    completion_tokens: max(a.completion_tokens, b.completion_tokens),
    estimated_tokens: max(a.estimated_tokens, b.estimated_tokens),
    missing_usage_records: max(a.missing_usage_records, b.missing_usage_records),
  };
}

const USAGE_FIELDS: readonly (keyof BudgetUsage)[] = [
  'attempted_calls',
  'confirmed_invocations',
  'unknown_outcomes',
  'transport_failures',
  'retries',
  'tool_calls',
  'prompt_tokens',
  'completion_tokens',
  'estimated_tokens',
  'missing_usage_records',
];

/**
 * Read a persisted ledger without trusting it: a missing/!numeric field is the
 * only case that becomes zero, and a value that is absent is reported by the
 * caller. Unknown keys are dropped, never carried forward.
 */
export function sanitizeUsage(value: unknown): BudgetUsage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const src = value as Record<string, unknown>;
  if (!USAGE_FIELDS.some((field) => typeof src[field] === 'number')) return null;
  const usage = emptyUsage();
  for (const field of USAGE_FIELDS) {
    const raw = src[field];
    usage[field] = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  }
  return usage;
}

/** Read persisted ceiling overrides; only known numeric fields survive. */
export function sanitizeBudgetPatch(value: unknown): Partial<RunBudget> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const src = value as Record<string, unknown>;
  const patch: Partial<RunBudget> = {};
  for (const field of BUDGET_FIELDS) {
    const raw = src[field];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) patch[field] = Math.floor(raw);
  }
  return patch;
}

export function budgetLedger(
  budget: RunBudget,
  usage: BudgetUsage,
  clamps: BudgetClamp[] = [],
): BudgetLedger {
  const stop = budgetStopOf(usage, budget);
  return {
    configured: budget,
    effective: budget,
    consumed: { ...usage },
    remaining: {
      model_calls: Math.max(0, budget.max_model_calls - usage.confirmed_invocations),
      total_tokens: Math.max(0, budget.max_total_tokens - accountedTokens(usage)),
      tool_calls: Math.max(0, budget.max_tool_calls - usage.tool_calls),
      transport_failures:
        typeof budget.max_transport_failures === 'number'
          ? Math.max(0, budget.max_transport_failures - usage.transport_failures)
          : null,
    },
    stop,
    clamps,
  };
}

/**
 * A transport failure is one where the request may never have reached a model:
 * the channel died, the socket dropped, or the turn timed out with no reply.
 * These are counted apart from confirmed invocations so a bridge outage cannot
 * burn the model-call pool.
 */
export function isTransportFailure(kind: string | null | undefined, message: string | null | undefined): boolean {
  if (kind === 'task_timeout') return true;
  const text = message ?? '';
  if (/bridge_offline|no bridge connected|bridge hub unreachable|websocket|ws error|socket hang up|econnreset|fetch failed|not reachable|connection (lost|reset|refused)|connection closed/i.test(text)) {
    return true;
  }
  // A quota refusal is the provider answering, not a broken channel.
  if (providerQuotaExhausted(kind, message)) return false;
  return false;
}

/** The provider refused for quota/credit reasons: an external limit, not ours. */
export function providerQuotaExhausted(kind: string | null | undefined, message: string | null | undefined): boolean {
  const text = message ?? '';
  if (/\b(429|402)\b/.test(text)) return true;
  if (/quota|rate limit|rate_limit|credits? (exhausted|exceeded)|insufficient (credit|quota|balance)|too many requests/i.test(text)) return true;
  return kind === 'provider_error' && /quota|credit|rate limit/i.test(text);
}

/** Map the failure that ended a run onto the axis that explains it. */
export function classifyStop(input: {
  budgetStop: BudgetStop | null;
  kind?: string | null;
  message?: string | null;
}): StopClass | null {
  if (input.budgetStop) return 'budget_exhausted';
  if (providerQuotaExhausted(input.kind, input.message)) return 'provider_quota';
  if (isTransportFailure(input.kind, input.message)) return 'transport_outage';
  if (/deadline passed|deadline reached|runtime deadline/i.test(input.message ?? '')) return 'runtime_deadline';
  return null;
}

/**
 * Mission-scope accounting. Increment-only: every method records what really
 * happened, and a resumed mission seeds the counters it had already spent so
 * replay after resume can never mint budget.
 */
export class BudgetAccounting {
  readonly usage: BudgetUsage;

  constructor(seed?: Partial<BudgetUsage> | null) {
    this.usage = { ...emptyUsage(), ...(seed ?? {}) };
  }

  /**
   * Adopt a durable ledger mid-run (a resume read it from the store). Field-wise
   * maximum: seeding never lowers what this run already spent, so a resumed run
   * and a stored ledger agree on the larger number instead of one resetting the
   * other.
   */
  adopt(seed: BudgetUsage | null | undefined): void {
    if (!seed) return;
    const merged = mergeUsage(this.usage, seed);
    Object.assign(this.usage, merged);
  }

  /** A turn left the engine for a provider. */
  attempt(): void {
    this.usage.attempted_calls += 1;
  }

  /**
   * The provider answered. `usage` absent/zero means the reply carried no
   * usage block: counted as a confirmed invocation with a missing usage record,
   * never as zero spend.
   */
  confirmed(usage?: { prompt_tokens?: number; completion_tokens?: number } | null, contentChars = 0): void {
    this.usage.confirmed_invocations += 1;
    const prompt = Number(usage?.prompt_tokens ?? 0);
    const completion = Number(usage?.completion_tokens ?? 0);
    const measured = (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0);
    if (measured > 0) {
      this.usage.prompt_tokens += Number.isFinite(prompt) ? prompt : 0;
      this.usage.completion_tokens += Number.isFinite(completion) ? completion : 0;
      return;
    }
    this.usage.missing_usage_records += 1;
    this.usage.estimated_tokens += estimateTokensFromChars(contentChars);
  }

  /**
   * Additional invocations whose token usage was already included in a
   * reported aggregate: the count is exact, the total is not double-added.
   */
  invocations(count: number): void {
    if (!Number.isFinite(count) || count <= 0) return;
    this.usage.confirmed_invocations += Math.floor(count);
  }

  /** The request went out but no usable reply came back. */
  transportFailure(): void {
    this.usage.transport_failures += 1;
    this.usage.unknown_outcomes += 1;
  }

  /** A failure that is not a transport loss and not a usable answer. */
  unknownOutcome(contentChars = 0): void {
    this.usage.unknown_outcomes += 1;
    this.usage.confirmed_invocations += 1;
    this.usage.missing_usage_records += 1;
    this.usage.estimated_tokens += estimateTokensFromChars(contentChars);
  }

  retry(): void {
    this.usage.retries += 1;
  }

  toolCalls(count: number): void {
    if (Number.isFinite(count) && count > 0) this.usage.tool_calls += Math.floor(count);
  }
}
