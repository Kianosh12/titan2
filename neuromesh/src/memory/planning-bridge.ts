/**
 * Phase 6 → Phase 5 bridge.
 *
 * The planning engine reads learning through the synchronous
 * `LearningSignalPort`. This adapter exposes validated lessons as `validated`
 * and everything else as `candidate`, and it preloads records because the
 * memory port is asynchronous and the planner must stay synchronous.
 *
 * Every accepted lesson keeps its provenance (source memory record, source
 * mission, owner brain, scope and evidence) so a planning decision that used
 * it can be traced back to the experience it came from. Records that cannot be
 * used — low confidence, no evidence, unreadable attributes — are refused with
 * a reason instead of being silently dropped.
 */
import { LEARNING_CONFIDENCE_FLOOR, type LearningAdaptation, type LearningSignalPort } from '../planning/engine.js';
import type { MemoryRecordV1 } from './contracts.js';

const SIGNAL_KINDS = new Set<LearningAdaptation['kind']>(['strategy', 'model_preference', 'parallelism', 'verification', 'capability']);

/** Below this confidence a lesson is an anecdote, not a signal the planner may act on. */
export { LEARNING_CONFIDENCE_FLOOR };

export interface LessonRecord {
  adaptation_id: string;
  domain: string;
  kind: LearningAdaptation['kind'];
  value: string;
  status: 'validated' | 'candidate' | 'hypothesis';
  evidence_ids: string[];
  confidence: number;
  mission_id: string | null;
  owner_brain_id: string | null;
  recorded_at: string;
  /** Task kinds the lesson applies to; empty means "every task in this domain". */
  task_kinds: string[];
  /** For `capability` lessons: the validated replacement capability. */
  replacement: string | null;
}

export type LearningRefusalReason =
  | 'no_attributes'
  | 'unknown_kind'
  | 'archived'
  | 'low_confidence'
  | 'no_evidence'
  | 'duplicate';

export type LessonInspection =
  | { kind: 'lesson'; lesson: LessonRecord }
  | { kind: 'ignored' }
  | { kind: 'refused'; memory_id: string; reason: LearningRefusalReason };

function looksLikeLesson(record: MemoryRecordV1): boolean {
  return typeof record.attributes['domain'] === 'string' && typeof record.attributes['lesson_kind'] === 'string';
}

function taskKindsOf(value: unknown): string[] {
  let parsed: unknown = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export function inspectMemory(record: MemoryRecordV1): LessonInspection {
  if (!looksLikeLesson(record)) return { kind: 'ignored' };
  if (record.lifecycle === 'archived' || record.lifecycle === 'rejected') {
    return { kind: 'refused', memory_id: record.memory_id, reason: 'archived' };
  }
  const domain = record.attributes['domain'];
  const kind = record.attributes['lesson_kind'];
  const value = record.attributes['lesson_value'];
  if (typeof domain !== 'string' || typeof kind !== 'string' || typeof value !== 'string') {
    return { kind: 'refused', memory_id: record.memory_id, reason: 'no_attributes' };
  }
  if (!SIGNAL_KINDS.has(kind as LearningAdaptation['kind'])) {
    return { kind: 'refused', memory_id: record.memory_id, reason: 'unknown_kind' };
  }
  const status: LessonRecord['status'] =
    record.lifecycle === 'validated' ? 'validated' : record.lifecycle === 'hypothesis' ? 'hypothesis' : 'candidate';
  const evidence = [...record.evidence_ids];
  if (status === 'validated' && evidence.length === 0) {
    return { kind: 'refused', memory_id: record.memory_id, reason: 'no_evidence' };
  }
  const replacement = record.attributes['lesson_replacement'];
  return {
    kind: 'lesson',
    lesson: {
      adaptation_id: record.memory_id,
      domain,
      kind: kind as LearningAdaptation['kind'],
      value,
      status,
      evidence_ids: evidence,
      confidence: typeof record.confidence === 'number' ? record.confidence : 0,
      mission_id: record.mission_id ?? null,
      owner_brain_id: record.owner_brain_id ?? null,
      recorded_at: record.updated_at,
      task_kinds: taskKindsOf(record.attributes['task_kinds']),
      replacement: typeof replacement === 'string' && replacement.length > 0 ? replacement : null,
    },
  };
}

export function lessonFromMemory(record: MemoryRecordV1): LessonRecord | null {
  const inspected = inspectMemory(record);
  if (inspected.kind === 'lesson') return inspected.lesson;
  return null;
}

export interface LearningLoadReport {
  loaded: number;
  accepted: string[];
  duplicated: string[];
  refused: Array<{ memory_id: string; reason: LearningRefusalReason }>;
  /** Records that are not lessons at all (ordinary memories). */
  ignored: number;
}

export interface ValidatedLessonsOptions {
  confidence_floor?: number;
}

/**
 * Synchronous projection of preloaded memory records for the planner.
 *
 * Same (domain, kind, value) is one lesson: the store keeps every revision, the
 * planner must not act on the same experience twice. The best-supported
 * revision wins (higher confidence, then later validation, then id).
 */
export class ValidatedLessons implements LearningSignalPort {
  readonly #byDomain = new Map<string, LearningAdaptation[]>();
  readonly #report: LearningLoadReport;
  readonly #floor: number;

  constructor(records: readonly MemoryRecordV1[], options: ValidatedLessonsOptions = {}) {
    this.#floor = options.confidence_floor ?? LEARNING_CONFIDENCE_FLOOR;
    const report: LearningLoadReport = { loaded: records.length, accepted: [], duplicated: [], refused: [], ignored: 0 };
    const best = new Map<string, LessonRecord>();
    for (const record of records) {
      const inspected = inspectMemory(record);
      if (inspected.kind === 'ignored') {
        report.ignored += 1;
        continue;
      }
      if (inspected.kind === 'refused') {
        report.refused.push({ memory_id: inspected.memory_id, reason: inspected.reason });
        continue;
      }
      const lesson = inspected.lesson;
      if (lesson.status === 'validated' && lesson.confidence < this.#floor) {
        report.refused.push({ memory_id: lesson.adaptation_id, reason: 'low_confidence' });
        continue;
      }
      const signature = `${lesson.domain}\u0000${lesson.kind}\u0000${lesson.value}`;
      const previous = best.get(signature);
      if (previous !== undefined) {
        if (better(lesson, previous)) {
          report.duplicated.push(previous.adaptation_id);
          best.set(signature, lesson);
        } else {
          report.duplicated.push(lesson.adaptation_id);
        }
        continue;
      }
      best.set(signature, lesson);
    }
    for (const lesson of best.values()) {
      const existing = this.#byDomain.get(lesson.domain) ?? [];
      existing.push(toAdaptation(lesson));
      this.#byDomain.set(lesson.domain, existing);
      report.accepted.push(lesson.adaptation_id);
    }
    report.accepted.sort();
    report.duplicated.sort();
    this.#report = report;
  }

  /** What was loaded, accepted, refused and why — recorded by the lifecycle. */
  report(): LearningLoadReport {
    return {
      loaded: this.#report.loaded,
      accepted: [...this.#report.accepted],
      duplicated: [...this.#report.duplicated],
      refused: this.#report.refused.map((entry) => ({ ...entry })),
      ignored: this.#report.ignored,
    };
  }

  /** Only validated lessons are returned; candidates stay out of planning. */
  validatedAdaptations(domain: string): LearningAdaptation[] {
    return (this.#byDomain.get(domain) ?? [])
      .filter((entry) => entry.status === 'validated')
      .map((entry) => ({ ...entry, evidence_ids: [...entry.evidence_ids] }));
  }

  /** Candidate lessons are available for inspection, never for planning input. */
  candidates(domain: string): LearningAdaptation[] {
    return (this.#byDomain.get(domain) ?? []).filter((entry) => entry.status !== 'validated').map((entry) => ({ ...entry }));
  }
}

function better(candidate: LessonRecord, current: LessonRecord): boolean {
  if (candidate.confidence !== current.confidence) return candidate.confidence > current.confidence;
  if (candidate.recorded_at !== current.recorded_at) return candidate.recorded_at > current.recorded_at;
  return candidate.adaptation_id > current.adaptation_id;
}

function toAdaptation(lesson: LessonRecord): LearningAdaptation {
  return {
    adaptation_id: lesson.adaptation_id,
    kind: lesson.kind,
    value: lesson.value,
    status: lesson.status,
    evidence_ids: [...lesson.evidence_ids],
    confidence: lesson.confidence,
    source: {
      memory_id: lesson.adaptation_id,
      mission_id: lesson.mission_id,
      owner_brain_id: lesson.owner_brain_id,
      domain: lesson.domain,
      recorded_at: lesson.recorded_at,
    },
    task_kinds: [...lesson.task_kinds],
    ...(lesson.replacement !== null ? { replacement: lesson.replacement } : {}),
  };
}
