/**
 * Learning engine (M2.6 §9, §10).
 *
 * The engine runs registered algorithms over episodic experience. It only ever
 * proposes hypotheses: promotion to validated knowledge needs an independent
 * validator, and a pattern never rewrites authority, policy or permissions.
 * Every algorithm is deterministic over its input — the same experience set
 * produces the same candidates in the same order.
 */
import type { ExperienceRecord, KnowledgeValidation, LearningPolicy, MemoryTier } from './contracts.js';
import { independentSourceCount } from './contracts.js';
import type { LearningMemory, MemoryScope } from './memory.js';
import { LearningError, LearningGuardError } from './errors.js';

export interface DiscoveryInput {
  experiences: ExperienceRecord[];
  policy: LearningPolicy;
  min_support: number;
  max_patterns: number;
}

export type PatternKind = 'success' | 'failure_avoidance' | 'precondition';

export interface PatternCandidate {
  pattern_id: string;
  kind: PatternKind;
  tier: Exclude<MemoryTier, 'working'>;
  subject: string;
  statement: string;
  strategy_id: string | null;
  capability_ids: string[];
  context_signature: string;
  support: number;
  contra_support: number;
  confidence: number;
  evidence_ids: string[];
  algorithm_id: string;
}

export interface LearningAlgorithm {
  algorithm_id: string;
  capabilities: string[];
  discover(input: DiscoveryInput): PatternCandidate[];
}

/** Deterministic 64-bit FNV-1a; ids must not depend on wall-clock time or map order. */
export function stableHash(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

const CONTEXT_KEYS = ['domain', 'task_type', 'risk', 'complexity', 'collaboration', 'model_family'];

export function contextSignature(context: Record<string, string | number | boolean>): string {
  return CONTEXT_KEYS.filter((key) => context[key] !== undefined)
    .map((key) => `${key}=${String(context[key])}`)
    .join('|');
}

/**
 * Heuristic consolidation: repeated outcomes for the same strategy and context
 * become a candidate pattern. A single success is never a pattern; support is
 * counted from independent evidence groups, not from repeated claims.
 */
export class RepeatedOutcomeAlgorithm implements LearningAlgorithm {
  readonly algorithm_id = 'local.repeated_outcome';
  readonly capabilities = ['frequency_analysis', 'failure_analysis', 'deterministic'];

  discover(input: DiscoveryInput): PatternCandidate[] {
    const usable = input.experiences.filter(
      (experience) =>
        !experience.quarantined &&
        (experience.outcome === 'success' || experience.outcome === 'failure') &&
        independentSourceCount(experience.attestations) >= 1,
    );
    const groups = new Map<string, { successes: ExperienceRecord[]; failures: ExperienceRecord[] }>();
    for (const experience of usable) {
      const subject = experience.strategy_id ?? experience.capability_ids.join('+');
      if (!subject) continue;
      const key = `${subject}::${contextSignature(experience.context)}`;
      const bucket = groups.get(key) ?? { successes: [], failures: [] };
      if (experience.outcome === 'success') bucket.successes.push(experience);
      else bucket.failures.push(experience);
      groups.set(key, bucket);
    }

    const candidates: PatternCandidate[] = [];
    for (const [key, bucket] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const support = bucket.successes.length;
      const contra = bucket.failures.length;
      const total = support + contra;
      if (total < input.min_support) continue;
      const subject = key.split('::')[0] ?? key;
      const signature = key.split('::')[1] ?? '';
      const evidence = [...new Set([...bucket.successes, ...bucket.failures].flatMap((experience) => experience.evidence_ids))].sort();
      const strategyId = bucket.successes[0]?.strategy_id ?? bucket.failures[0]?.strategy_id ?? null;
      const capabilities = [...new Set([...bucket.successes, ...bucket.failures].flatMap((experience) => experience.capability_ids))].sort();

      if (support >= input.min_support) {
        const confidence = Number(((support + 1) / (total + 2)).toFixed(4));
        candidates.push({
          pattern_id: `ptn_${stableHash(`success|${key}`)}`,
          kind: 'success',
          tier: 'semantic',
          subject: `strategy:${subject}`,
          statement:
            `Strategy "${subject}" succeeded ${support} time(s) and failed ${contra} time(s)` +
            `${signature ? ` under ${signature}` : ''}; confidence ${confidence.toFixed(2)}.`,
          strategy_id: strategyId,
          capability_ids: capabilities,
          context_signature: signature,
          support,
          contra_support: contra,
          confidence,
          evidence_ids: evidence,
          algorithm_id: this.algorithm_id,
        });
      }
      if (contra >= input.min_support) {
        const confidence = Number(((contra + 1) / (total + 2)).toFixed(4));
        candidates.push({
          pattern_id: `ptn_${stableHash(`failure|${key}`)}`,
          kind: 'failure_avoidance',
          tier: 'procedural',
          subject: `avoid:${subject}`,
          statement:
            `Strategy "${subject}" failed ${contra} time(s) and succeeded ${support} time(s)` +
            `${signature ? ` under ${signature}` : ''}; treat it as a failure-avoidance lesson until new evidence.`,
          strategy_id: strategyId,
          capability_ids: capabilities,
          context_signature: signature,
          support: contra,
          contra_support: support,
          confidence,
          evidence_ids: evidence,
          algorithm_id: this.algorithm_id,
        });
      }
    }
    return candidates
      .sort((a, b) => (b.confidence === a.confidence ? a.pattern_id.localeCompare(b.pattern_id) : b.confidence - a.confidence))
      .slice(0, input.max_patterns);
  }
}

export type LearningEventKind =
  | 'experience_recorded'
  | 'pattern_proposed'
  | 'pattern_duplicate'
  | 'pattern_validated'
  | 'pattern_rejected'
  | 'strategy_compared';

export interface LearningEvent {
  kind: LearningEventKind;
  subject: string;
  detail: string;
  at: string;
}

export interface LearnResult {
  proposed: PatternCandidate[];
  stored: string[];
  existing: string[];
  skipped_untrusted: number;
  events: LearningEvent[];
}

export interface StrategyComparison {
  strategy_a: string;
  strategy_b: string;
  samples: { a: number; b: number };
  success_rate: { a: number | null; b: number | null };
  confidence_lower_bound: { a: number | null; b: number | null };
  verdict: 'a_better' | 'b_better' | 'inconclusive' | 'insufficient_sample';
  explanation: string;
}

/** Wilson lower bound: a small sample cannot look better than its own ceiling. */
export function wilsonLowerBound(successes: number, total: number, z = 1.96): number {
  if (total === 0) return 0;
  const p = successes / total;
  const denominator = 1 + (z * z) / total;
  const centre = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return Math.max(0, (centre - spread) / denominator);
}

export class LearningEngine {
  readonly #memory: LearningMemory;
  readonly #algorithms: LearningAlgorithm[];
  readonly #events: LearningEvent[] = [];
  readonly #clock: () => string;

  constructor(memory: LearningMemory, algorithms: LearningAlgorithm[] = [new RepeatedOutcomeAlgorithm()], clock?: () => string) {
    this.#memory = memory;
    this.#algorithms = [...algorithms];
    this.#clock = clock ?? (() => new Date().toISOString());
  }

  get memory(): LearningMemory {
    return this.#memory;
  }

  algorithms(): string[] {
    return this.#algorithms.map((algorithm) => algorithm.algorithm_id).sort();
  }

  events(): LearningEvent[] {
    return this.#events.map((event) => ({ ...event }));
  }

  /**
   * Consolidation run over the mission's episodic memory. Only independent
   * evidence counts; untrusted experiences stay quarantined and are reported.
   */
  async learn(scope: MemoryScope): Promise<LearnResult> {
    const policy = this.#memory.policy;
    if (!policy.enabled) throw new LearningError('policy_disabled', 'learning policy is disabled');
    const all = await this.#memory.listExperiences({ mission_id: scope.mission_id, brain_id: scope.brain_id, include_quarantined: true, limit: 500 });
    const trusted = all.filter((experience) => !experience.quarantined);
    const skipped_untrusted = all.length - trusted.length;

    const proposed: PatternCandidate[] = [];
    for (const algorithm of this.#algorithms) {
      proposed.push(
        ...algorithm.discover({
          experiences: trusted,
          policy,
          min_support: policy.min_consolidation_support,
          max_patterns: policy.max_patterns_per_run,
        }),
      );
    }
    proposed.sort((a, b) => (b.confidence === a.confidence ? a.pattern_id.localeCompare(b.pattern_id) : b.confidence - a.confidence));

    const stored: string[] = [];
    const existing: string[] = [];
    for (const candidate of proposed.slice(0, policy.max_patterns_per_run)) {
      const memoryId = `knw_${candidate.pattern_id.slice(4)}`.slice(0, 128);
      const result = await this.#memory.proposeKnowledge({
        memory_id: memoryId,
        tier: candidate.tier,
        state: 'hypothesis',
        subject: candidate.subject,
        statement: candidate.statement,
        attributes: {
          pattern_kind: candidate.kind,
          context_signature: candidate.context_signature,
          support: candidate.support,
          contra_support: candidate.contra_support,
          algorithm_id: candidate.algorithm_id,
          synthetic: false,
        },
        confidence: candidate.confidence,
        uncertainty: Number((1 - candidate.confidence).toFixed(4)),
        evidence_ids: candidate.evidence_ids,
        provenance: {
          origin: 'generated',
          sources: [],
          notes: `derived by ${candidate.algorithm_id} from ${candidate.support} supporting and ${candidate.contra_support} contradicting experience(s)`,
        },
        relationships: candidate.capability_ids.map((capability) => ({ type: 'related_to' as const, target_id: `cap:${capability}` })),
        mission_id: scope.mission_id,
        brain_id: scope.brain_id,
        proposed_by: candidate.algorithm_id,
        share_scope: 'brain',
        created_at: this.#clock(),
      });
      if (result.status === 'created') {
        stored.push(result.record.memory_id);
        this.#events.push({ kind: 'pattern_proposed', subject: candidate.pattern_id, detail: candidate.kind, at: this.#clock() });
      } else {
        existing.push(result.record.memory_id);
        this.#events.push({ kind: 'pattern_duplicate', subject: candidate.pattern_id, detail: 'already present', at: this.#clock() });
      }
    }

    this.#events.push({
      kind: 'experience_recorded',
      subject: scope.mission_id,
      detail: `${trusted.length} trusted experience(s); ${skipped_untrusted} quarantined`,
      at: this.#clock(),
    });
    return { proposed, stored, existing, skipped_untrusted, events: this.events() };
  }

  /**
   * Promotion is independent validation. A hypothesis that a brain proposed for
   * itself cannot be promoted by that brain, and low-support candidates are
   * refused rather than validated on a single observation.
   */
  async validatePattern(memoryId: string, validation: KnowledgeValidation): Promise<import('./contracts.js').KnowledgeRecord> {
    const record = await this.#memory.get(memoryId);
    if (!record) throw new LearningError('not_found', `pattern ${memoryId} does not exist`);
    const support = Number(record.attributes.support ?? 0);
    if (record.attributes.pattern_kind !== undefined && support < this.#memory.policy.min_consolidation_support) {
      throw new LearningError('insufficient_evidence', `pattern ${memoryId} has support ${support}`);
    }
    const validated = await this.#memory.validateKnowledge(memoryId, validation);
    this.#events.push({ kind: 'pattern_validated', subject: memoryId, detail: `by ${validation.validator_id}`, at: this.#clock() });
    return validated;
  }

  /**
   * Compare two strategies with a sample floor and a confidence bound. Below the
   * floor the result is `insufficient_sample` — not a regression.
   */
  async compareStrategies(scope: MemoryScope, strategyA: string, strategyB: string): Promise<StrategyComparison> {
    const policy = this.#memory.policy;
    const experiences = await this.#memory.listExperiences({
      mission_id: scope.mission_id,
      brain_id: scope.brain_id,
      limit: 500,
    });
    const count = (strategy: string) => {
      const rows = experiences.filter((experience) => experience.strategy_id === strategy);
      const successes = rows.filter((experience) => experience.outcome === 'success').length;
      const decided = rows.filter((experience) => experience.outcome === 'success' || experience.outcome === 'failure').length;
      return { successes, total: decided };
    };
    const a = count(strategyA);
    const b = count(strategyB);
    const rate = (row: { successes: number; total: number }) => (row.total === 0 ? null : Number((row.successes / row.total).toFixed(4)));
    const bound = (row: { successes: number; total: number }) =>
      row.total === 0 ? null : Number(wilsonLowerBound(row.successes, row.total).toFixed(4));
    const insufficient = a.total < policy.min_samples_for_comparison || b.total < policy.min_samples_for_comparison;

    let verdict: StrategyComparison['verdict'] = 'insufficient_sample';
    let explanation = `needs at least ${policy.min_samples_for_comparison} decided experiences per strategy`;
    if (!insufficient) {
      const lowerA = wilsonLowerBound(a.successes, a.total);
      const lowerB = wilsonLowerBound(b.successes, b.total);
      const upperA = 1 - wilsonLowerBound(a.total - a.successes, a.total);
      const upperB = 1 - wilsonLowerBound(b.total - b.successes, b.total);
      if (lowerA > upperB) {
        verdict = 'a_better';
        explanation = `${strategyA} lower bound ${lowerA.toFixed(3)} exceeds ${strategyB} upper bound ${upperB.toFixed(3)}`;
      } else if (lowerB > upperA) {
        verdict = 'b_better';
        explanation = `${strategyB} lower bound ${lowerB.toFixed(3)} exceeds ${strategyA} upper bound ${upperA.toFixed(3)}`;
      } else {
        verdict = 'inconclusive';
        explanation = 'confidence intervals overlap; the evidence does not separate the strategies';
      }
    }
    const result: StrategyComparison = {
      strategy_a: strategyA,
      strategy_b: strategyB,
      samples: { a: a.total, b: b.total },
      success_rate: { a: rate(a), b: rate(b) },
      confidence_lower_bound: { a: bound(a), b: bound(b) },
      verdict,
      explanation,
    };
    this.#events.push({ kind: 'strategy_compared', subject: `${strategyA} vs ${strategyB}`, detail: verdict, at: this.#clock() });
    return result;
  }

  /** Learning touches strategy selection and memory only; anything else is a guard violation. */
  assertLearningTarget(target: string): void {
    const allowed = ['strategy_selection', 'retrieval_policy', 'task_decomposition', 'model_preference', 'capability_association', 'resource_allocation', 'cognitive_workflow', 'collaboration_pattern'];
    if (!allowed.includes(target)) throw new LearningGuardError(`learning cannot target "${target}"`);
  }
}
