/**
 * Worker ↔ Library boundary for Phase 6 learning (Stage 4).
 *
 * The Worker keeps no learning rules of its own. Lessons are read through the
 * Library's `ValidatedLessons` port and written through `MemoryFabric`
 * (capture → attach lineage → evaluate), so the evidence bar, confidence
 * derivation, dedupe and independent validation stay in one place:
 * `neuromesh/src/memory`.
 *
 * The path this module serves is
 * `mission A → persisted lessons with provenance → Worker retrieval → planner → mission B`.
 *
 * Stage 4 makes independence derived, not declared:
 *
 * - Every source a mission cites is captured as a provenance row naming its
 *   producer, model, provider, mission and lineage root. All task artifacts of
 *   one mission share that mission's root, so three completed tasks are one
 *   source, not three.
 * - A single mission therefore *cannot* validate its own lesson. The capture
 *   stays a candidate and `corroborateWorkerLessons` promotes it only when a
 *   distinct mission (or a distinct root) independently backs the same value.
 * - Failures are captured as negative experience and read back as an explicit
 *   "avoid" section; they are never presented as validated strategy.
 */
import { D1MemoryPort } from '../../../../neuromesh/src/memory/durable.js';
import { MemoryFabric } from '../../../../neuromesh/src/memory/fabric.js';
import { ValidatedLessons } from '../../../../neuromesh/src/memory/planning-bridge.js';
import {
  rootDigest,
  sourceDigest,
  type MemoryProducerKind,
  type MemorySourceInput,
  type MemorySourceKind,
} from '../../../../neuromesh/src/memory/provenance.js';
import type { LearningAdaptation } from '../../../../neuromesh/src/planning/engine.js';
import type { BrainMemoryEntry } from '../../../../neuromesh/src/memory/brain-view.js';
import { createWorkerBrainMemory } from './brain-memory.js';

type LessonDb = ConstructorParameters<typeof D1MemoryPort>[0];

/** The D1 binding shape the bridge needs; the Worker's `env.DB` satisfies it. */
export type LearningDatabase = LessonDb;

/** Owner of every record this boundary writes; validation must come from someone else. */
export const LEARNING_OWNER_ID = 'brain:worker-mission-engine';
const CENTRAL_BRAIN_ID = 'brain:worker-mission-engine';
/** The mission's own verification gate, not the owner, validates a lesson. */
const VERIFICATION_VALIDATOR_ID = 'validator:mission-verification';
/** How many lessons one planning pass may see. */
export const WORKER_LESSON_LIMIT = 8;
/** How many records one retrieval or corroboration pass scans. */
const SCAN_LIMIT = 400;
/** Confidence a mission's own verification can support before corroboration. */
const SELF_VERIFIED_CEILING = 0.6;
const FAILURE_CONFIDENCE = 0.4;

export interface WorkerLesson {
  memory_id: string;
  mission_id: string | null;
  domain: string;
  kind: LearningAdaptation['kind'];
  value: string;
  confidence: number;
  evidence_ids: string[];
  task_kinds: string[];
  /** Negative experience: shown to the planner as "avoid", never as strategy. */
  failure: boolean;
}

export interface WorkerLearning {
  /** `applied` = at least one validated lesson reached the planner prompt. */
  status: 'applied' | 'empty' | 'unavailable';
  domain: string | null;
  lessons: WorkerLesson[];
  failures: WorkerLesson[];
  /** Read-only, validated, provenance-summarised memory for this brain. */
  brain_memory: BrainMemoryEntry[];
  prompt: string | null;
  reason: string | null;
}

/** One cited origin of a mission's evidence, before it becomes a provenance row. */
export interface LessonSourceInput {
  kind: MemorySourceKind;
  /** Task id, URL, path or row id. */
  ref: string;
  producer_kind: MemoryProducerKind;
  producer_id: string;
  model_id?: string | null;
  provider?: string | null;
  mission_id: string;
  task_id?: string | null;
  /** Lineage root: everything derived from one request or artifact shares it. */
  root: string;
  observed_at: string;
}

export interface LessonTaskOutcome {
  task_id: string;
  status: string;
  domain?: string | null;
}

export interface LessonCaptureInput {
  mission_id: string;
  domains: readonly string[];
  /** The lesson itself, as the planner reads it (kept short and canonical). */
  value: string;
  statement: string;
  evidence_ids: readonly string[];
  /** Provenance of every cited source; required — a lesson without lineage is a guess. */
  sources: readonly LessonSourceInput[];
  outcome: 'success' | 'partial' | 'failure';
  tasks?: readonly LessonTaskOutcome[];
  failures?: readonly string[];
  recoveries?: number;
  team_ids?: readonly string[];
  task_kinds?: readonly string[];
  /** Upper bound only: the bridge derives its own confidence from evidence quality. */
  confidence?: number;
  recorded_at: string;
}

export type LessonCaptureResult =
  | { status: 'validated'; memory_id: string; revision: number }
  | { status: 'candidate'; memory_id: string; revision: number; reason: string }
  | { status: 'duplicate'; memory_id: string; revision: number }
  | { status: 'skipped'; reason: string };

export interface CorroborationResult {
  promoted: Array<{ memory_id: string; domain: string; independent_sources: number; missions: string[] }>;
  skipped: Array<{ memory_id: string; domain: string; reason: string }>;
}

export function lessonSources(inputs: readonly LessonSourceInput[]): MemorySourceInput[] {
  const seen = new Set<string>();
  const out: MemorySourceInput[] = [];
  for (const input of inputs) {
    const digest = sourceDigest(input.kind, input.ref, input.mission_id);
    if (seen.has(digest)) continue;
    seen.add(digest);
    out.push({
      source_digest: digest,
      root_digest: rootDigest(input.root),
      kind: input.kind,
      ref: input.ref.slice(0, 500),
      producer_kind: input.producer_kind,
      producer_id: input.producer_id,
      model_id: input.model_id ?? null,
      provider: input.provider ?? null,
      mission_id: input.mission_id,
      task_id: input.task_id ?? null,
      observed_at: input.observed_at,
    });
  }
  return out;
}

function renderPrompt(
  domain: string,
  lessons: readonly WorkerLesson[],
  failures: readonly WorkerLesson[],
  brainMemory: readonly BrainMemoryEntry[] = [],
): string {
  const lines = lessons.map((lesson) => {
    const confidence = lesson.confidence.toFixed(2);
    const origin = lesson.mission_id ?? 'unknown mission';
    return `- [${lesson.kind}] ${lesson.value} (confidence ${confidence}; corroborated across ${lesson.evidence_ids.length} evidence items from ${origin} and later missions)`;
  });
  const avoid = failures.map((failure) => {
    const origin = failure.mission_id ?? 'unknown mission';
    return `- [avoid] ${failure.value} (failed in ${origin}; ${failure.evidence_ids.length} evidence items)`;
  });
  const memory = brainMemory.map((entry) => {
    const missions = entry.source_missions.length > 0 ? entry.source_missions.join(', ') : 'no source missions recorded';
    return `- ${entry.subject}: ${entry.statement} (confidence ${entry.confidence.toFixed(2)}; ${entry.independent_sources} independent root(s) from ${missions})`;
  });
  const sections = [
    `Validated lessons from earlier missions in domain "${domain}" (use only where they apply; they never override the request, scope or acceptance criteria):`,
    ...lines,
  ];
  if (avoid.length > 0) {
    sections.push(
      'Negative experience in this domain (avoid repeating these; they are recorded failures, not validated strategy):',
      ...avoid,
    );
  }
  if (memory.length > 0) {
    sections.push('Read-only validated memory for this brain (admission already happened; ranking is not truth):', ...memory);
  }
  return sections.join('\n');
}

/**
 * Read the lessons Mission B may plan with. Only validated records reach the
 * planner as strategy; failures are added as an explicit avoid-list.
 */
export async function loadWorkerLearning(
  db: LessonDb,
  domains: readonly string[],
  scope?: { mission_id: string; brain_id?: string; team_ids?: readonly string[] },
): Promise<WorkerLearning> {
  const domain = domains.find((entry) => entry.trim().length > 0) ?? null;
  if (domain === null) {
    return { status: 'empty', domain: null, lessons: [], failures: [], brain_memory: [], prompt: null, reason: 'no_domain' };
  }
  const port = new D1MemoryPort(db);
  const brainMemory = scope
    ? await readBrainMemory(db, {
        mission_id: scope.mission_id,
        brain_id: scope.brain_id ?? LEARNING_OWNER_ID,
        team_ids: scope.team_ids ?? [],
        domain,
      })
    : [];
  let records;
  try {
    records = await port.list({ category: 'reflective', lifecycle: 'validated', limit: SCAN_LIMIT });
  } catch (error) {
    // A missing table or an unreachable D1 must never block planning.
    return { status: 'unavailable', domain, lessons: [], failures: [], brain_memory: brainMemory, prompt: null, reason: errorMessage(error) };
  }
  const failures = await loadFailureLessons(port, domain);
  if (records.length === 0) {
    if (failures.length === 0 && brainMemory.length === 0) {
      return { status: 'empty', domain, lessons: [], failures: [], brain_memory: [], prompt: null, reason: 'no_records' };
    }
    return {
      status: 'applied',
      domain,
      lessons: [],
      failures,
      brain_memory: brainMemory,
      prompt: renderPrompt(domain, [], failures, brainMemory),
      reason: null,
    };
  }
  const validated = new ValidatedLessons(records);
  const adaptations = validated.validatedAdaptations(domain).slice(0, WORKER_LESSON_LIMIT);
  if (adaptations.length === 0 && failures.length === 0 && brainMemory.length === 0) {
    return { status: 'empty', domain, lessons: [], failures: [], brain_memory: [], prompt: null, reason: 'no_relevant_lesson' };
  }
  const lessons: WorkerLesson[] = adaptations.map((adaptation) => ({
    memory_id: adaptation.source?.memory_id ?? adaptation.adaptation_id,
    mission_id: adaptation.source?.mission_id ?? null,
    domain: adaptation.source?.domain ?? domain,
    kind: adaptation.kind,
    value: adaptation.value,
    confidence: adaptation.confidence ?? 0,
    evidence_ids: [...(adaptation.evidence_ids ?? [])],
    task_kinds: [...(adaptation.task_kinds ?? [])].map((kind) => String(kind)),
    failure: false,
  }));
  return { status: 'applied', domain, lessons, failures, brain_memory: brainMemory, prompt: renderPrompt(domain, lessons, failures, brainMemory), reason: null };
}

async function readBrainMemory(
  db: LessonDb,
  scope: { mission_id: string; brain_id: string; team_ids: readonly string[]; domain: string },
): Promise<BrainMemoryEntry[]> {
  try {
    return await createWorkerBrainMemory(db, { ...scope, central_brain_id: CENTRAL_BRAIN_ID }).relevant(scope.domain, 3);
  } catch {
    // The read-only view degrades to nothing; planning must not fail on it.
    return [];
  }
}

async function loadFailureLessons(port: D1MemoryPort, domain: string): Promise<WorkerLesson[]> {
  let records;
  try {
    records = await port.list({ category: 'episodic', limit: SCAN_LIMIT });
  } catch {
    return [];
  }
  return records
    .filter((record) => record.attributes.lesson_kind === 'failure' && record.attributes.domain === domain)
    .filter((record) => record.lifecycle === 'observation' || record.lifecycle === 'validated')
    .slice(-WORKER_LESSON_LIMIT)
    .reverse()
    .map((record) => ({
      memory_id: record.memory_id,
      mission_id: record.mission_id,
      domain,
      kind: 'strategy' as const,
      value: String(record.attributes.lesson_value ?? record.subject).slice(0, 200),
      confidence: record.confidence,
      evidence_ids: [...record.evidence_ids],
      task_kinds: [],
      failure: true,
    }));
}

/**
 * Persist one mission's outcome as a candidate lesson with its provenance.
 *
 * One mission's own artifacts are one lineage root, so the derived independence
 * is below the Library's bar and the record stays a candidate; nothing this
 * function writes is visible to the planner until `corroborateWorkerLessons`
 * finds a distinct mission or root that backs the same value.
 */
export async function recordWorkerLesson(db: LessonDb, input: LessonCaptureInput): Promise<LessonCaptureResult> {
  const domain = input.domains.find((entry) => entry.trim().length > 0);
  if (domain === undefined) return { status: 'skipped', reason: 'no_domain' };
  const evidence = [...new Set(input.evidence_ids)];
  if (evidence.length < 1) return { status: 'skipped', reason: 'insufficient_evidence' };
  const sources = lessonSources(input.sources);
  if (sources.length < 1) return { status: 'skipped', reason: 'no_provenance' };
  const fabric = new MemoryFabric(new D1MemoryPort(db), { central_brain_id: CENTRAL_BRAIN_ID });
  const memoryId = lessonMemoryId(input.mission_id, domain);
  const verified = input.outcome === 'success';
  const confidence = Math.min(clamp01(input.confidence ?? SELF_VERIFIED_CEILING), verified ? SELF_VERIFIED_CEILING : FAILURE_CONFIDENCE);
  let record;
  try {
    const captured = await fabric.capture({
      memory_id: memoryId,
      category: 'reflective',
      subject: `lesson:${domain}:strategy`,
      statement: input.statement.slice(0, 4000),
      attributes: {
        domain,
        lesson_kind: 'strategy',
        lesson_value: input.value.slice(0, 200),
        task_kinds: JSON.stringify([...(input.task_kinds ?? [])]),
        teams: [...(input.team_ids ?? [])].join(','),
        outcome: input.outcome,
        evidence_quality: verified ? 'verified' : 'failed',
      },
      confidence,
      uncertainty: 1 - confidence,
      evidence_ids: evidence,
      provenance: {
        origin: 'generated',
        sources: sources.map((source) => ({ kind: 'internal-note', title: `mission ${source.mission_id} ${source.kind} ${source.ref}` })),
        notes: 'captured by the Worker learning bridge from persisted mission evidence',
      },
      owner_brain_id: LEARNING_OWNER_ID,
      mission_id: input.mission_id,
      team_ids: [...(input.team_ids ?? [])],
      domains: [domain],
      retention: { class: 'durable', expires_at: null },
      created_at: input.recorded_at,
      lifecycle: 'candidate',
      sources,
    });
    record = captured.record;
  } catch (error) {
    const existing = await safeGet(fabric, memoryId);
    if (!existing) return { status: 'skipped', reason: `capture_failed: ${errorMessage(error)}` };
    record = existing;
  }
  if (record.lifecycle === 'validated') {
    return { status: 'duplicate', memory_id: record.memory_id, revision: record.revision };
  }
  try {
    const validated = await fabric.evaluate(
      record.memory_id,
      {
        validator_id: VERIFICATION_VALIDATOR_ID,
        validator_kind: 'evaluator',
        validated_at: input.recorded_at,
        evidence_ids: evidence,
        confidence,
        independent_sources: 1,
      },
      record.revision,
      input.recorded_at,
    );
    return { status: 'validated', memory_id: validated.memory_id, revision: validated.revision };
  } catch (error) {
    return { status: 'candidate', memory_id: record.memory_id, revision: record.revision, reason: errorMessage(error) };
  }
}

/**
 * Capture the mission as an episode: outcome, tasks, failures, recoveries and
 * the model route. A failed or partial mission is negative experience — stored
 * as `lesson_kind: 'failure'` and read back only as an avoid-list.
 */
export async function recordMissionEpisode(
  db: LessonDb,
  input: {
    mission_id: string;
    domains: readonly string[];
    outcome: 'success' | 'partial' | 'failure';
    tasks: readonly LessonTaskOutcome[];
    failures?: readonly string[];
    recoveries?: number;
    team_ids?: readonly string[];
    route?: string | null;
    sources: readonly LessonSourceInput[];
    recorded_at: string;
  },
): Promise<{ status: 'recorded' | 'duplicate' | 'skipped'; memory_id: string; reason: string | null }> {
  const domain = input.domains.find((entry) => entry.trim().length > 0);
  if (domain === undefined) return { status: 'skipped', memory_id: '', reason: 'no_domain' };
  const completed = input.tasks.filter((task) => task.status === 'completed');
  const memoryId = episodeMemoryId(input.mission_id, domain);
  const sources = lessonSources(input.sources);
  const fabric = new MemoryFabric(new D1MemoryPort(db), { central_brain_id: CENTRAL_BRAIN_ID });
  const summary =
    `${input.mission_id} (${domain}) ${input.outcome}: ${completed.length}/${input.tasks.length} task(s) completed, ` +
    `${(input.failures ?? []).length} failure(s), ${input.recoveries ?? 0} recovery step(s), route ${input.route ?? 'auto'}.`;
  try {
    const captured = await fabric.capture({
      memory_id: memoryId,
      category: 'episodic',
      subject: `episode:${domain}`,
      statement: summary.slice(0, 4000),
      attributes: {
        domain,
        outcome: input.outcome,
        ...(input.outcome === 'success' ? {} : { lesson_kind: 'failure' }),
        lesson_value: `${input.outcome}:${(input.failures ?? []).slice(0, 3).join('|') || 'none'}`,
        tasks: String(input.tasks.length),
        completed: String(completed.length),
        failures: JSON.stringify((input.failures ?? []).slice(0, 10)),
        recoveries: String(input.recoveries ?? 0),
        route: input.route ?? 'auto',
      },
      confidence: input.outcome === 'success' ? 0.9 : 0.7,
      uncertainty: input.outcome === 'success' ? 0.1 : 0.3,
      evidence_ids: (completed.length > 0 ? completed.map((task) => task.task_id) : [`mission:${input.mission_id}`]).slice(0, 64),
      provenance: {
        origin: 'generated',
        sources: sources.map((source) => ({ kind: 'internal-note', title: `mission ${source.mission_id} ${source.kind} ${source.ref}` })),
        notes: 'episode captured from the mission of record',
      },
      owner_brain_id: LEARNING_OWNER_ID,
      mission_id: input.mission_id,
      team_ids: [...(input.team_ids ?? [])],
      domains: [domain],
      retention: { class: 'durable', expires_at: null },
      created_at: input.recorded_at,
      lifecycle: 'observation',
      sources,
    });
    // The fabric keys idempotency on the same memory id and content digest, so a
    // re-delivered mission is reported as a duplicate instead of a second write.
    if (captured.status === 'duplicate') return { status: 'duplicate', memory_id: memoryId, reason: null };
    return { status: 'recorded', memory_id: memoryId, reason: null };
  } catch (error) {
    const existing = await safeGet(fabric, memoryId);
    if (existing) return { status: 'duplicate', memory_id: memoryId, reason: null };
    return { status: 'skipped', memory_id: memoryId, reason: errorMessage(error) };
  }
}

/**
 * Promote candidate lessons that genuinely corroborate each other.
 *
 * A group qualifies only when two or more distinct missions produced the same
 * lesson value and the union of their provenance rows yields at least two
 * independent roots. Task count, task ids and a producer simply differing from
 * a mission id never qualify. The canonical record gains the union of evidence
 * and lineage, then `MemoryFabric.evaluate` re-derives independence itself.
 */
export async function corroborateWorkerLessons(
  db: LessonDb,
  domains: readonly string[],
  now: string,
): Promise<CorroborationResult> {
  const domain = domains.find((entry) => entry.trim().length > 0);
  const result: CorroborationResult = { promoted: [], skipped: [] };
  if (domain === undefined) return result;
  const port = new D1MemoryPort(db);
  const fabric = new MemoryFabric(port, { central_brain_id: CENTRAL_BRAIN_ID });
  let records;
  try {
    records = await port.list({ category: 'reflective', lifecycle: 'candidate', limit: SCAN_LIMIT });
  } catch (error) {
    result.skipped.push({ memory_id: '', domain, reason: errorMessage(error) });
    return result;
  }
  const groups = new Map<string, typeof records>();
  for (const record of records) {
    if (record.attributes.domain !== domain) continue;
    const value = record.attributes.lesson_value;
    if (typeof value !== 'string' || !value) continue;
    const key = `${record.subject}|${value}`;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  for (const [, members] of groups) {
    const missions = [...new Set(members.map((member) => member.mission_id))];
    if (missions.length < 2) continue;
    const canonical = members.reduce((best, member) =>
      member.created_at < best.created_at || (member.created_at === best.created_at && member.memory_id < best.memory_id)
        ? member
        : best,
    );
    const evidence = [...new Set(members.flatMap((member) => member.evidence_ids))].slice(0, 64);
    const sources: MemorySourceInput[] = [];
    let independent = 0;
    for (const member of members) {
      const rows = await fabric.sources(member.memory_id);
      for (const row of rows) {
        const { memory_id: _memory, revision: _revision, ...input } = row;
        sources.push(input);
      }
    }
    try {
      const attached = await fabric.attachSources(canonical.memory_id, sources, evidence, now);
      const report = await fabric.independence(canonical.memory_id, { validator_id: VERIFICATION_VALIDATOR_ID });
      independent = report?.independent_sources ?? 0;
      if (!report || independent < 2 || report.distinct_missions < 2) {
        result.skipped.push({
          memory_id: canonical.memory_id,
          domain,
          reason: `insufficient_independence:${independent}`,
        });
        continue;
      }
      const confidence = Math.min(0.8, Math.max(...members.map((member) => member.confidence)));
      await fabric.evaluate(
        canonical.memory_id,
        {
          validator_id: VERIFICATION_VALIDATOR_ID,
          validator_kind: 'evaluator',
          validated_at: now,
          evidence_ids: evidence,
          confidence,
          independent_sources: independent,
        },
        attached.revision,
        now,
      );
      result.promoted.push({ memory_id: canonical.memory_id, domain, independent_sources: independent, missions: missions.sort() });
    } catch (error) {
      const current = await safeGet(fabric, canonical.memory_id);
      if (current?.lifecycle === 'validated') {
        result.promoted.push({ memory_id: canonical.memory_id, domain, independent_sources: independent, missions: missions.sort() });
      } else {
        result.skipped.push({ memory_id: canonical.memory_id, domain, reason: errorMessage(error) });
      }
    }
  }
  return result;
}

async function safeGet(fabric: MemoryFabric, memoryId: string) {
  try {
    return await fabric.get(memoryId);
  } catch {
    return null;
  }
}

function lessonMemoryId(missionId: string, domain: string): string {
  const key = `${missionId.replace(/[^A-Za-z0-9]/g, '')}_${domain.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 70);
  return `mry_lesson_${key}`;
}

function episodeMemoryId(missionId: string, domain: string): string {
  const key = `${missionId.replace(/[^A-Za-z0-9]/g, '')}_${domain.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 70);
  return `mry_episode_${key}`;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
