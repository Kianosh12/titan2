/**
 * Checkpoint envelope (M2.3).
 *
 * A checkpoint is a claim about the past, not a permission for the future. This
 * module only builds, seals and structurally validates the envelope; deciding
 * whether it may be resumed is the trust-boundary validator's job.
 */

import { COGNITIVE_STAGES, COGNITIVE_CONTRACT_VERSION } from '../cognitive/contracts.js';
import type { CognitiveStage, Plan } from '../cognitive/contracts.js';
import type { CognitiveCycleCheckpoint } from '../cognitive/runtime.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { MissionDefinition } from '../contracts/mission.js';
import { sha256Hex, canonicalJson } from './canonical.js';
import {
  CHECKPOINT_ENVELOPE_VERSION,
  DURABLE_CONTRACT_VERSION,
  type CheckpointEnvelopeV2,
  type CheckpointRuntimeState,
  type EvidenceReference,
} from './contracts.js';
import { compareVersions } from '../version.js';

export interface BuildEnvelopeInput {
  checkpoint_id: string;
  mission_id: string;
  brain_id: string;
  brain_type: string;
  revision: number;
  sequence: number;
  plan_version: number;
  plan_history: { plan_id: string; version: number }[];
  created_logical_sequence: number;
  created_at: string;
  previous_digest: string | null;
  checkpoint: CognitiveCycleCheckpoint;
  runtime: CheckpointRuntimeState;
  decision: CheckpointEnvelopeV2['decision'];
  evidence_refs: EvidenceReference[];
  required_capabilities: string[];
  authority_history: CheckpointEnvelopeV2['authority_history'];
}

function envelopeBody(envelope: Omit<CheckpointEnvelopeV2, 'integrity'>): unknown {
  return envelope;
}

export async function checkpointEnvelopeDigest(envelope: CheckpointEnvelopeV2): Promise<string> {
  const { integrity, ...body } = envelope;
  return sha256Hex(canonicalJson({ ...body, previous_digest: integrity.previous_digest }));
}

/** Attach the integrity block. `checkpoint_id` and `created_at` must be decided by the caller. */
export async function sealCheckpointEnvelope(
  input: BuildEnvelopeInput,
): Promise<CheckpointEnvelopeV2> {
  const body: Omit<CheckpointEnvelopeV2, 'integrity'> = {
    envelope_version: CHECKPOINT_ENVELOPE_VERSION,
    schema_version: CHECKPOINT_ENVELOPE_VERSION,
    contract_version: DURABLE_CONTRACT_VERSION,
    checkpoint_id: input.checkpoint_id,
    cycle_id: input.checkpoint.cycle_id,
    mission_id: input.mission_id,
    brain_id: input.brain_id,
    brain_type: input.brain_type,
    sequence: input.sequence,
    revision: input.revision,
    stage: input.checkpoint.stage,
    cycle_status: input.checkpoint.status,
    plan: input.runtime.working.plan as Plan,
    plan_version: input.plan_version,
    plan_history: input.plan_history,
    decision: input.decision,
    evidence_refs: input.evidence_refs,
    ownership: input.checkpoint.ownership,
    required_capabilities: input.required_capabilities,
    policy: input.runtime.policy,
    runtime: input.runtime,
    memory: {
      working_keys: input.runtime.memory.working.map((entry) => String(entry.key)),
      durable_keys: input.runtime.memory.durable.map((entry) => String(entry.key)),
    },
    authority_history: input.authority_history,
    created_logical_sequence: input.created_logical_sequence,
    created_at: input.created_at,
  };
  const digest = await sha256Hex(canonicalJson({ ...body, previous_digest: input.previous_digest }));
  const envelope: CheckpointEnvelopeV2 = {
    ...body,
    integrity: { algorithm: 'sha-256', digest, previous_digest: input.previous_digest },
  };
  return envelope;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function isInteger(value: unknown, min = 0): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min;
}

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Structural validation. It answers "is this a checkpoint envelope of the
 * supported version?" and nothing about trust.
 */
export function validateEnvelopeStructure(value: unknown): string[] {
  const issues: string[] = [];
  if (!isRecord(value)) return ['checkpoint envelope must be an object'];
  const envelope = value as Partial<CheckpointEnvelopeV2>;
  if (envelope.envelope_version !== CHECKPOINT_ENVELOPE_VERSION) {
    issues.push(`$.envelope_version must be ${CHECKPOINT_ENVELOPE_VERSION}`);
  }
  if (typeof envelope.schema_version !== 'string' || !/^\d+\.\d+\.\d+$/.test(envelope.schema_version)) {
    issues.push('$.schema_version must be a semantic version');
  }
  if (typeof envelope.contract_version !== 'string') {
    issues.push('$.contract_version must be a string');
  } else {
    const comparison = compareVersions(envelope.contract_version, COGNITIVE_CONTRACT_VERSION);
    if (comparison === null) issues.push(`$.contract_version "${envelope.contract_version}" is not a version`);
    else if (comparison !== 0) issues.push(`$.contract_version ${envelope.contract_version} is not supported`);
  }
  for (const field of ['checkpoint_id', 'cycle_id', 'mission_id', 'brain_id', 'brain_type', 'created_at'] as const) {
    if (!isNonEmptyString(envelope[field])) issues.push(`$.${field} must be a non-empty string`);
  }
  if (!isInteger(envelope.sequence, 1)) issues.push('$.sequence must be an integer >= 1');
  if (!isInteger(envelope.revision)) issues.push('$.revision must be a non-negative integer');
  if (!isInteger(envelope.created_logical_sequence, 1)) {
    issues.push('$.created_logical_sequence must be an integer >= 1');
  }
  if (!isInteger(envelope.plan_version)) issues.push('$.plan_version must be a non-negative integer');
  if (typeof envelope.stage !== 'string' || !COGNITIVE_STAGES.includes(envelope.stage as CognitiveStage)) {
    issues.push(`$.stage must be one of ${COGNITIVE_STAGES.join(', ')}`);
  }
  if (envelope.cycle_status !== 'paused' && envelope.cycle_status !== 'completed' && envelope.cycle_status !== 'failed' && envelope.cycle_status !== 'cancelled') {
    issues.push('$.cycle_status must be paused, completed, failed or cancelled');
  }

  const plan = envelope.plan as Plan | undefined;
  if (!isRecord(plan)) {
    issues.push('$.plan must be an object');
  } else {
    if (!isNonEmptyString(plan.plan_id)) issues.push('$.plan.plan_id must be a non-empty string');
    if (!isInteger(plan.version)) issues.push('$.plan.version must be a non-negative integer');
    if (plan.version !== envelope.plan_version) issues.push('$.plan.version must equal $.plan_version');
    if (plan.mission_id !== envelope.mission_id) issues.push('$.plan.mission_id must equal $.mission_id');
    if (plan.brain_id !== envelope.brain_id) issues.push('$.plan.brain_id must equal $.brain_id');
    if (!Array.isArray(plan.steps) || plan.steps.length === 0) issues.push('$.plan.steps must be non-empty');
  }

  const decision = envelope.decision;
  if (decision !== null && decision !== undefined) {
    if (!isRecord(decision)) {
      issues.push('$.decision must be an object or null');
    } else {
      if (!isNonEmptyString(decision.decision_id)) issues.push('$.decision.decision_id must be a non-empty string');
      if (!isNonEmptyString(decision.selected_plan_id)) {
        issues.push('$.decision.selected_plan_id must be a non-empty string');
      }
      if (isRecord(plan) && decision.selected_plan_id !== plan.plan_id) {
        issues.push('$.decision.selected_plan_id must equal $.plan.plan_id');
      }
      if (!isRecord(decision.decision) || decision.decision.decision_id !== decision.decision_id) {
        issues.push('$.decision.decision must carry the referenced decision');
      }
      if (!isRecord(decision.authority_record)) issues.push('$.decision.authority_record must be an object');
    }
  }

  if (!Array.isArray(envelope.plan_history)) issues.push('$.plan_history must be an array');
  if (!Array.isArray(envelope.required_capabilities)) issues.push('$.required_capabilities must be an array');
  if (!Array.isArray(envelope.evidence_refs)) {
    issues.push('$.evidence_refs must be an array');
  } else {
    const seen = new Set<string>();
    for (const [index, ref] of envelope.evidence_refs.entries()) {
      if (!isRecord(ref) || !isNonEmptyString(ref.evidence_id)) {
        issues.push(`$.evidence_refs[${index}].evidence_id must be a non-empty string`);
        continue;
      }
      if (seen.has(ref.evidence_id)) issues.push(`$.evidence_refs[${index}] duplicates ${ref.evidence_id}`);
      seen.add(ref.evidence_id);
      if (typeof ref.digest !== 'string' || !HEX64.test(ref.digest)) {
        issues.push(`$.evidence_refs[${index}].digest must be a SHA-256 hex digest`);
      }
      if (!isNonEmptyString(ref.producer) || !isNonEmptyString(ref.captured_at)) {
        issues.push(`$.evidence_refs[${index}] must carry producer and captured_at`);
      }
    }
  }

  if (envelope.ownership !== null) {
    if (!isRecord(envelope.ownership) || !isNonEmptyString(envelope.ownership.brain_id)) {
      issues.push('$.ownership.brain_id must be a non-empty string');
    } else if (envelope.ownership.brain_id !== envelope.brain_id) {
      issues.push('$.ownership.brain_id must equal $.brain_id');
    }
  } else if (envelope.brain_type !== 'central') {
    issues.push('$.ownership may be null only for a central brain');
  }

  if (!isRecord(envelope.authority_history)) {
    issues.push('$.authority_history must be an object');
  }
  if (!isRecord(envelope.runtime)) issues.push('$.runtime must be an object');
  if (!isRecord(envelope.memory)) issues.push('$.memory must be an object');

  const integrity = envelope.integrity;
  if (!isRecord(integrity)) {
    issues.push('$.integrity must be an object');
  } else {
    if (integrity.algorithm !== 'sha-256') issues.push('$.integrity.algorithm must be "sha-256"');
    if (typeof integrity.digest !== 'string' || !HEX64.test(integrity.digest)) {
      issues.push('$.integrity.digest must be a SHA-256 hex digest');
    }
    if (integrity.previous_digest !== null && (typeof integrity.previous_digest !== 'string' || !HEX64.test(integrity.previous_digest))) {
      issues.push('$.integrity.previous_digest must be null or a SHA-256 hex digest');
    }
  }
  return issues;
}

export interface IntegrityCheck {
  ok: boolean;
  reasons: string[];
}

export async function verifyEnvelopeIntegrity(value: unknown): Promise<IntegrityCheck> {
  const issues = validateEnvelopeStructure(value);
  if (issues.length > 0) return { ok: false, reasons: issues };
  const envelope = value as CheckpointEnvelopeV2;
  const recomputed = await checkpointEnvelopeDigest(envelope);
  if (recomputed !== envelope.integrity.digest) {
    return { ok: false, reasons: ['checkpoint digest does not match its content'] };
  }
  return { ok: true, reasons: [] };
}

/** Rebuild the M2.2 runtime checkpoint from the envelope plus trusted definitions. */
export function checkpointFromEnvelope(
  envelope: CheckpointEnvelopeV2,
  mission: MissionDefinition,
  brain: BrainContractV2,
): CognitiveCycleCheckpoint {
  const runtime = envelope.runtime;
  return {
    checkpoint_version: '1.0.0',
    cycle_id: envelope.cycle_id,
    mission_id: envelope.mission_id,
    brain_id: envelope.brain_id,
    brain_type: envelope.brain_type,
    deterministic_key: runtime.deterministic_key,
    mission,
    brain,
    ownership: envelope.ownership,
    evidence: runtime.evidence,
    knowledge_queries: runtime.knowledge_queries,
    decision_options: runtime.decision_options,
    policy: runtime.policy,
    stage: envelope.stage,
    status: 'paused',
    order: runtime.order,
    revisions: runtime.revisions,
    plans: runtime.plans,
    evaluations: runtime.evaluations,
    stage_runs: runtime.stage_runs,
    transitions: runtime.transitions,
    trace_entries: runtime.trace_entries,
    trace_order: runtime.trace_order,
    working: runtime.working,
    memory: runtime.memory,
  };
}

export function evidentialDigestOf(evidence: unknown): Promise<string> {
  return sha256Hex(canonicalJson(evidence));
}
