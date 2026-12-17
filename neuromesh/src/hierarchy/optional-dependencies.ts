/**
 * Optional dependency intelligence (D4 Phase 2).
 *
 * Mandatory edges answer "what must exist before this task can run". Optional
 * edges answer a different question: "what already-produced context would
 * measurably help this task, without ever gating it". This module proposes the
 * second kind, from metadata the plan already carries (objectives, declared
 * inputs and outputs, capabilities, team domain, node kind), and never invents
 * metadata of its own.
 *
 * Rules this module enforces so the proposal can be trusted:
 *   - every existing mandatory edge is preserved; an optional edge never
 *     downgrades or replaces one;
 *   - candidates must be independent producers (no path either way in the
 *     mandatory graph) — a relationship the graph already carries needs no
 *     second, contextual copy;
 *   - a candidate is accepted only with a primary signal (a declared input, a
 *     relevant artifact, or substantial objective overlap), so "cross-domain"
 *     alone never creates an edge;
 *   - under SELECTOR-POLICY-001 "relevant artifact" means the target names the
 *     artifact (a declared input equal to the source task id or one of its
 *     outputs), or shares at least two independent content tokens with it —
 *     never one generic or single-topic token;
 *   - acceptance is capped per target and per plan, because context is a budget
 *     too: an extra edge can distract the specialist it is meant to help;
 *   - every accepted edge is checked against the same reachability rule the
 *     Phase 1.1 validator applies, so a candidate that would close a cycle is
 *     rejected here rather than reaching a plan the validator refuses;
 *   - the whole pass is deterministic and idempotent: same plan in, same edges
 *     out, and re-running it over a plan that already carries optional edges
 *     never duplicates them.
 *
 * The scoring is a heuristic, not a calibrated model. The points and thresholds
 * below are the documented policy; tests pin every accept and reject path, and
 * no information-gain claim is made from them.
 */

import type { DependencyEdge, DependencyGraphInput } from './dependencies.js';

/** Bumped to 2 by SELECTOR-POLICY-001: which candidates qualify changed. */
export const OPTIONAL_DEPENDENCY_POLICY_VERSION = 2;

/** The artifact-relevance rule this module applies; see `artifactRelevance`. */
export const SELECTOR_POLICY = 'SELECTOR-POLICY-001';

/**
 * Weighted evidence points. A `declared_input` is the strongest signal because
 * the plan literally names the producer; `artifact_relevance` means the source
 * publishes a type the target consumes; `objective_overlap` counts shared
 * domain vocabulary after stopwords; `cross_domain` is supporting evidence only.
 */
export const OPTIONAL_SIGNAL_POINTS = {
  declared_input: 3,
  artifact_relevance: 2,
  objective_overlap_strong: 2,
  objective_overlap_weak: 1,
  cross_domain: 1,
} as const;

/** Sum of the strongest form of every signal; the confidence denominator. */
export const OPTIONAL_MAX_POINTS = 8;

export interface OptionalDependencyLimits {
  /** Weighted points needed before a candidate is considered at all. */
  min_points: number;
  /** Points divided by `OPTIONAL_MAX_POINTS`, rounded to 3 places. */
  min_confidence: number;
  /** Context budget: optional sources one target may receive. */
  max_per_target: number;
  /** Context budget: optional edges one plan may carry. */
  max_edges: number;
}

/**
 * Default policy. `min_points: 3` is reachable only through a primary signal
 * (see `PRIMARY_SIGNALS`), which is what keeps this from proposing edges on
 * cosmetic similarity; the caps bound context pollution to two sources per
 * consumer. These are explicit choices, not calibrated values.
 */
export const DEFAULT_OPTIONAL_LIMITS: OptionalDependencyLimits = {
  min_points: 3,
  min_confidence: 0.375,
  max_per_target: 2,
  max_edges: 12,
};

export const OPTIONAL_REJECTION_CODES = [
  'self_edge',
  'unknown_task',
  'already_mandatory',
  'duplicate_edge',
  'reverse_edge',
  'not_independent',
  'same_domain_no_signal',
  'redundant_context',
  'low_signal',
  'cycle',
  'limit_exceeded',
] as const;
export type OptionalRejectionCode = (typeof OPTIONAL_REJECTION_CODES)[number];

export const PRIMARY_SIGNALS = ['declared_input', 'artifact_relevance', 'objective_overlap_strong'] as const;

export interface OptionalTaskMetadata {
  task_id: string;
  /** Team domain the task runs in; used for the cross-domain signal only. */
  domain: string;
  /** Cognitive node kind (`investigation`, `verification`, `subtask`, …). */
  kind: string;
  objective: string;
  /** Declared node inputs; may name a producer task, node or artifact type. */
  inputs?: string[];
  /** Declared node outputs (artifact types this task publishes). */
  outputs?: string[];
  required_capabilities?: string[];
  /** Advisory (review) tasks judge their producers; they are not context sources. */
  advisory?: boolean;
}

export interface OptionalCandidateDecision {
  source_task: string;
  target_task: string;
  score: number;
  confidence: number;
  signals: string[];
  decision: 'accepted' | 'rejected';
  reason: OptionalRejectionCode | null;
  detail: string;
}

export interface OptionalSelection {
  policy_version: number;
  limits: OptionalDependencyLimits;
  /** Ordered source→target pairs that were scored. */
  examined: number;
  accepted: OptionalCandidateDecision[];
  rejected: OptionalCandidateDecision[];
  rejection_counts: Partial<Record<OptionalRejectionCode, number>>;
  /** Newly accepted edges, `target_task` depends on `source_task`. */
  edges: { source_task: string; target_task: string }[];
}

interface TaskState {
  task_id: string;
  metadata: OptionalTaskMetadata | null;
  mandatory: string[];
  optional: string[];
}

/**
 * Tokens that describe the shape of an artifact, or a template the planner
 * repeats on every task, rather than its content. Under SELECTOR-POLICY-001 a
 * generic token never counts towards artifact relevance on its own and never
 * counts as one of the two independent tokens the content path requires.
 */
const GENERIC_ARTIFACT_TOKENS = new Set([
  'approach', 'approaches', 'area', 'areas', 'basic', 'component', 'components', 'content', 'contents',
  'correct', 'correctness', 'criterion', 'criteria', 'current', 'ensure', 'ensures', 'feature', 'features',
  'first', 'function', 'functions', 'general', 'handle', 'handles', 'handling', 'improve', 'improvement',
  'improvements', 'item', 'items', 'level', 'levels', 'main', 'manage', 'manages', 'management', 'method',
  'methods', 'module', 'modules', 'overall', 'page', 'pages', 'part', 'parts', 'process', 'processes',
  'proper', 'quality', 'relevant', 'require', 'required', 'requirement', 'requirements', 'satisfy',
  'satisfies', 'second', 'service', 'services', 'simple', 'solution', 'solutions', 'standard', 'standards',
  'status', 'support', 'supports', 'system', 'systems', 'test', 'tests', 'testing', 'thing', 'things',
  'three', 'two', 'type', 'types', 'update', 'updates', 'valid', 'validate', 'validated', 'validation',
  'value', 'values', 'verification', 'verified', 'verify', 'weight',
]);

const STOPWORDS = new Set([
  'about', 'after', 'against', 'also', 'analysis', 'another', 'based', 'before', 'between', 'both', 'could',
  'deliverable', 'deliverables', 'domain', 'during', 'each', 'evidence', 'findings', 'from', 'given', 'have',
  'into', 'mission', 'must', 'objective', 'only', 'other', 'output', 'outputs', 'over', 'produce', 'produced',
  'produces', 'provide', 'provides', 'report', 'reports', 'research', 'result', 'results', 'same', 'should',
  'such', 'summary', 'task', 'tasks', 'team', 'than', 'that', 'their', 'then', 'there', 'these', 'they',
  'this', 'those', 'under', 'using', 'very', 'what', 'when', 'where', 'which', 'while', 'will', 'within',
  'without', 'work', 'would', 'analytical', 'detailed', 'explicit', 'explicitly',
]);

export function tokensOf(...texts: string[]): string[] {
  const tokens = new Set<string>();
  for (const text of texts) {
    for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
      if (raw.length >= 4 && !STOPWORDS.has(raw)) tokens.add(raw);
    }
  }
  return [...tokens].sort();
}

function overlapCount(left: readonly string[], right: readonly string[]): number {
  const rightSet = new Set(right);
  return left.filter((token) => rightSet.has(token)).length;
}

/**
 * SELECTOR-POLICY-001 — artifact relevance must name an artifact, or name
 * enough of its content to be evidence.
 *
 * Explicit identity (a declared input equal to the source task id or to one of
 * its declared artifacts) is sufficient on its own. Without it, the target must
 * share at least two *independent*, non-generic content tokens with the artifact
 * the source publishes: one shared token is indistinguishable from topical
 * proximity, and two tokens that are morphological variants of one word are one
 * piece of evidence, not two. Generic vocabulary never satisfies either bar.
 */
function artifactRelevance(source: OptionalTaskMetadata, target: OptionalTaskMetadata): string[] {
  const identity = explicitArtifactIdentity(source, target);
  const produced = tokensOf(...(source.outputs ?? []));
  const consumed = tokensOf(...(target.inputs ?? []), target.objective);
  const shared = produced.filter((token) => consumed.includes(token));
  if (identity !== null) return [identity, ...shared];
  const independent: string[] = [];
  const concepts = new Set<string>();
  for (const token of shared) {
    if (GENERIC_ARTIFACT_TOKENS.has(token)) continue;
    const concept = conceptKey(token);
    if (concepts.has(concept)) continue;
    concepts.add(concept);
    independent.push(token);
  }
  return independent.length >= 2 ? independent : [];
}

function normaliseIdentity(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The artifact names the source publishes: its task id and its declared outputs. */
function explicitArtifactIdentity(source: OptionalTaskMetadata, target: OptionalTaskMetadata): string | null {
  const names = new Set<string>([normaliseIdentity(source.task_id), ...(source.outputs ?? []).map(normaliseIdentity)]);
  names.delete('');
  for (const entry of target.inputs ?? []) {
    const value = normaliseIdentity(entry);
    if (value !== '' && names.has(value)) return value;
  }
  return null;
}

/** Crude concept key: plural/verb suffix stripped, then the first five characters. */
function conceptKey(token: string): string {
  return token.replace(/(?:ies|es|s|ing|ed)$/, '').slice(0, 5);
}

function declaredInputs(source: OptionalTaskMetadata, target: OptionalTaskMetadata): string[] {
  const named = new Set([source.task_id.toLowerCase(), ...tokensOf(source.task_id)]);
  return (target.inputs ?? []).filter((entry) => {
    const value = entry.toLowerCase();
    if (named.has(value)) return true;
    return tokensOf(entry).some((token) => named.has(token));
  });
}

function scoreCandidate(source: OptionalTaskMetadata, target: OptionalTaskMetadata): { points: number; signals: string[] } {
  const signals: string[] = [];
  let points = 0;
  if (declaredInputs(source, target).length > 0) {
    signals.push('declared_input');
    points += OPTIONAL_SIGNAL_POINTS.declared_input;
  }
  const relevant = artifactRelevance(source, target);
  if (relevant.length > 0) {
    signals.push(`artifact_relevance(${relevant.slice(0, 3).join(',')})`);
    points += OPTIONAL_SIGNAL_POINTS.artifact_relevance;
  }
  const overlap = overlapCount(
    tokensOf(source.objective, ...(source.outputs ?? [])),
    tokensOf(target.objective, ...(target.inputs ?? [])),
  );
  if (overlap >= 4) {
    signals.push(`objective_overlap_strong(${overlap})`);
    points += OPTIONAL_SIGNAL_POINTS.objective_overlap_strong;
  } else if (overlap >= 2) {
    signals.push(`objective_overlap_weak(${overlap})`);
    points += OPTIONAL_SIGNAL_POINTS.objective_overlap_weak;
  }
  if (source.domain.toLowerCase() !== target.domain.toLowerCase()) {
    signals.push('cross_domain');
    points += OPTIONAL_SIGNAL_POINTS.cross_domain;
  }
  return { points, signals };
}

function confidenceOf(points: number): number {
  return Math.round((points / OPTIONAL_MAX_POINTS) * 1000) / 1000;
}

function isProducer(task: TaskState): boolean {
  return task.metadata !== null && task.metadata.advisory !== true && task.metadata.kind !== 'verification';
}

/**
 * Proposes optional edges for one plan.
 *
 * `plan` is read for its declared edges; `metadata` must already describe the
 * tasks, or the task is ignored rather than guessed at. Existing optional edges
 * are treated as accepted and preserved, never re-scored.
 */
export function selectOptionalDependencies(input: {
  plan: DependencyGraphInput;
  metadata: readonly OptionalTaskMetadata[];
  limits?: Partial<OptionalDependencyLimits>;
}): OptionalSelection {
  const limits: OptionalDependencyLimits = { ...DEFAULT_OPTIONAL_LIMITS, ...(input.limits ?? {}) };
  const metadataByTask = new Map(input.metadata.map((entry) => [entry.task_id, entry]));
  const state = new Map<string, TaskState>();
  for (const team of input.plan.teams) {
    for (const task of team.tasks) {
      state.set(task.task_id, {
        task_id: task.task_id,
        metadata: metadataByTask.get(task.task_id) ?? null,
        mandatory: [...(task.depends_on as string[] | undefined ?? [])],
        optional: [...(task.optional_depends_on as string[] | undefined ?? [])],
      });
    }
  }

  const adjacency = new Map<string, Set<string>>();
  const ensure = (taskId: string): Set<string> => {
    let entry = adjacency.get(taskId);
    if (!entry) {
      entry = new Set();
      adjacency.set(taskId, entry);
    }
    return entry;
  };
  for (const task of state.values()) {
    ensure(task.task_id);
    for (const dependency of [...task.mandatory, ...task.optional]) ensure(task.task_id).add(dependency);
  }

  const reaches = (from: string, to: string): boolean => {
    if (from === to) return true;
    const seen = new Set<string>();
    const queue = [from];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const dependency of adjacency.get(current) ?? []) {
        if (dependency === to) return true;
        if (!seen.has(dependency)) queue.push(dependency);
      }
    }
    return false;
  };

  const examined: OptionalCandidateDecision[] = [];
  const accepted: OptionalCandidateDecision[] = [];
  const rejected: OptionalCandidateDecision[] = [];
  const edges: { source_task: string; target_task: string }[] = [];
  const perTarget = new Map<string, number>();

  const record = (decision: Omit<OptionalCandidateDecision, 'decision' | 'reason' | 'detail'>, reason: OptionalRejectionCode, detail: string) => {
    const entry: OptionalCandidateDecision = { ...decision, decision: 'rejected', reason, detail };
    examined.push(entry);
    rejected.push(entry);
  };

  const targets = [...state.values()].sort((left, right) => left.task_id.localeCompare(right.task_id));
  for (const target of targets) {
    if (!isProducer(target)) {
      // Review nodes already depend mandatorily on their producers; extra
      // context into a verdict would blur what the review is judging.
      continue;
    }
    const sources = [...state.values()]
      .filter((source) => source.task_id !== target.task_id && isProducer(source))
      .sort((left, right) => left.task_id.localeCompare(right.task_id));
    for (const source of sources) {
      const sourceMetadata = source.metadata!;
      const targetMetadata = target.metadata!;
      const scored = scoreCandidate(sourceMetadata, targetMetadata);
      const base = {
        source_task: source.task_id,
        target_task: target.task_id,
        score: scored.points,
        confidence: confidenceOf(scored.points),
        signals: scored.signals,
      };
      if (target.mandatory.includes(source.task_id)) {
        record(base, 'already_mandatory', `${target.task_id} already depends mandatorily on ${source.task_id}`);
        continue;
      }
      if (target.optional.includes(source.task_id)) {
        record(base, 'duplicate_edge', `optional edge ${target.task_id}→${source.task_id} already exists`);
        continue;
      }
      if (source.mandatory.includes(target.task_id) || source.optional.includes(target.task_id)) {
        record(base, 'reverse_edge', `${source.task_id} already consumes ${target.task_id}; the reverse edge would close a cycle`);
        continue;
      }
      if (reaches(source.task_id, target.task_id)) {
        record(base, 'cycle', `adding ${target.task_id}→${source.task_id} would close a dependency cycle through the declared graph`);
        continue;
      }
      if (reaches(target.task_id, source.task_id)) {
        record(base, 'not_independent', `${target.task_id} already depends transitively on ${source.task_id}`);
        continue;
      }
      const primary = scored.signals.some((signal) => (PRIMARY_SIGNALS as readonly string[]).some((name) => signal.startsWith(name)));
      const sameDomain = sourceMetadata.domain.toLowerCase() === targetMetadata.domain.toLowerCase();
      if (sameDomain && !primary) {
        record(base, 'same_domain_no_signal', `both tasks run in ${sourceMetadata.domain} and share no primary signal`);
        continue;
      }
      if (!primary && scored.points < limits.min_points) {
        record(base, 'low_signal', `score ${scored.points} is below the ${limits.min_points}-point floor with no primary signal`);
        continue;
      }
      if (scored.points < limits.min_points || base.confidence < limits.min_confidence) {
        record(base, 'low_signal', `score ${scored.points} (confidence ${base.confidence}) is below the acceptance floor`);
        continue;
      }
      const sameDomainContext = [...target.mandatory, ...target.optional].some((dependency) => {
        const existing = state.get(dependency);
        return existing?.metadata !== null && existing?.metadata !== undefined
          && existing.metadata.domain.toLowerCase() === sourceMetadata.domain.toLowerCase();
      });
      if (sameDomainContext && !scored.signals.some((signal) => signal.startsWith('declared_input') || signal.startsWith('artifact_relevance'))) {
        record(base, 'redundant_context', `${target.task_id} already receives agreed ${sourceMetadata.domain} context; this relation adds no distinct material`);
        continue;
      }
      if ((perTarget.get(target.task_id) ?? 0) >= limits.max_per_target) {
        record(base, 'limit_exceeded', `${target.task_id} already receives ${limits.max_per_target} optional source(s)`);
        continue;
      }
      if (accepted.length >= limits.max_edges) {
        record(base, 'limit_exceeded', `the plan already carries ${limits.max_edges} optional edges`);
        continue;
      }
      if (reaches(source.task_id, target.task_id)) {
        record(base, 'cycle', `adding ${target.task_id}→${source.task_id} would close a dependency cycle`);
        continue;
      }
      const entry: OptionalCandidateDecision = { ...base, decision: 'accepted', reason: null, detail: `accepted: ${scored.signals.join(', ')}` };
      examined.push(entry);
      accepted.push(entry);
      edges.push({ source_task: source.task_id, target_task: target.task_id });
      adjacency.get(target.task_id)!.add(source.task_id);
      perTarget.set(target.task_id, (perTarget.get(target.task_id) ?? 0) + 1);
    }
  }

  const rejectionCounts: Partial<Record<OptionalRejectionCode, number>> = {};
  for (const entry of rejected) {
    const code = entry.reason!;
    rejectionCounts[code] = (rejectionCounts[code] ?? 0) + 1;
  }

  return {
    policy_version: OPTIONAL_DEPENDENCY_POLICY_VERSION,
    limits,
    examined: examined.length,
    accepted,
    rejected,
    rejection_counts: rejectionCounts,
    edges,
  };
}

/** The minimal writable plan shape `applyOptionalEdges` changes. */
export interface OptionalEdgePlan {
  teams: readonly {
    tasks: { task_id: string; depends_on?: string[]; optional_depends_on?: string[] }[];
  }[];
}

/**
 * Writes the selection's edges onto the plan. Mandatory edges are untouched;
 * an edge is added only when both endpoints exist and it is not already there,
 * which is what makes a second pass a no-op.
 */
export function applyOptionalEdges(plan: OptionalEdgePlan, selection: OptionalSelection): void {
  const byId = new Map<string, { task_id: string; depends_on?: string[]; optional_depends_on?: string[] }>();
  for (const team of plan.teams) for (const task of team.tasks) byId.set(task.task_id, task);
  for (const edge of selection.edges) {
    const target = byId.get(edge.target_task);
    const source = byId.get(edge.source_task);
    if (!target || !source) continue;
    if (target.depends_on?.includes(edge.source_task)) continue;
    if (!target.optional_depends_on) target.optional_depends_on = [];
    if (!target.optional_depends_on.includes(edge.source_task)) target.optional_depends_on.push(edge.source_task);
  }
}

/** Every edge the plan declares, for reporting and validator agreement checks. */
export function optionalEdgesOf(plan: DependencyGraphInput): DependencyEdge[] {
  const edges: DependencyEdge[] = [];
  for (const team of plan.teams) {
    for (const task of team.tasks) {
      for (const dependency of (task.depends_on as string[] | undefined) ?? []) {
        edges.push({ from: task.task_id, to: dependency, kind: 'mandatory' });
      }
      for (const dependency of (task.optional_depends_on as string[] | undefined) ?? []) {
        edges.push({ from: task.task_id, to: dependency, kind: 'optional' });
      }
    }
  }
  return edges.sort((left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to) || left.kind.localeCompare(right.kind));
}
