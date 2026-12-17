/**
 * Checkpoint trust boundary (M2.3).
 *
 * Everything loaded from persistence is untrusted. This validator never reads
 * authorization out of the checkpoint: it re-derives authority and ownership
 * from the injected, trusted registry state and compares the result.
 */

import { COGNITIVE_STAGES } from '../cognitive/contracts.js';
import type { CognitiveStage, Plan } from '../cognitive/contracts.js';
import { evaluateDecisionAuthority } from '../cognitive/authority-gate.js';
import { validatePlan } from '../cognitive/contracts.js';
import { verifyDecisionAuthority } from '../authority/decision-binding.js';
import { validateBrainOwnership } from '../contracts/ownership.js';
import { canonicalJson, sha256Hex } from './canonical.js';
import { checkpointEnvelopeDigest, validateEnvelopeStructure } from './checkpoint.js';
import type { CheckpointEnvelopeV2, CheckpointTrustContext, CheckpointTrustDecision } from './contracts.js';
import { durableError } from './errors.js';

const DECISION_STAGES: readonly CognitiveStage[] = ['decision', 'execution', 'evaluation', 'replanning'];

function stageIndex(stage: CognitiveStage): number {
  return COGNITIVE_STAGES.indexOf(stage);
}

function reject(reasons: string[], decision: CheckpointTrustDecision['decision'] = null, plan: Plan | null = null): CheckpointTrustDecision {
  return {
    state: 'recovery_rejected',
    reasons,
    decision,
    plan,
    error: durableError('checkpoint_rejected', reasons.join('; '), { reasons }),
  };
}

function conflict(reasons: string[]): CheckpointTrustDecision {
  return {
    state: 'recovery_conflict',
    reasons,
    decision: null,
    plan: null,
    error: durableError('recovery_conflict', reasons.join('; '), { reasons }),
  };
}

function sameRecord(stored: Record<string, unknown>, fresh: Record<string, unknown>): boolean {
  const fields = ['area', 'right', 'action', 'target', 'grant_id', 'brain_id', 'mission_id'] as const;
  return fields.every((field) => canonicalJson(stored[field] ?? null) === canonicalJson(fresh[field] ?? null));
}

export async function evaluateCheckpointForResume(
  value: unknown,
  context: CheckpointTrustContext,
): Promise<CheckpointTrustDecision> {
  // 1. Schema and version.
  const structural = validateEnvelopeStructure(value);
  if (structural.length > 0) return reject(structural);
  const envelope = value as CheckpointEnvelopeV2;

  // 2. Integrity: the stored digest must match the content it protects.
  const recomputed = await checkpointEnvelopeDigest(envelope);
  if (recomputed !== envelope.integrity.digest) {
    return reject(['checkpoint digest does not match its content']);
  }

  // 3. Mission and brain identity against trusted definitions.
  const mission = context.mission;
  if (envelope.mission_id !== mission.mission_id) {
    return reject([`checkpoint mission ${envelope.mission_id} is not mission ${mission.mission_id}`]);
  }
  const brain = context.brains.find((entry) => String(entry.brain_id) === envelope.brain_id) ?? null;
  if (brain === null) return reject([`brain ${envelope.brain_id} is not registered`]);
  if (String(brain.type) !== envelope.brain_type) {
    return reject([`brain type ${envelope.brain_type} does not match the registered type ${String(brain.type)}`]);
  }

  // 4. Ownership, re-derived from the current registry state.
  if (envelope.ownership === null) {
    if (context.ownership !== null) return reject(['checkpoint claims no ownership but the brain owns a scope']);
  } else {
    let current;
    try {
      current = context.ownership === null ? null : validateBrainOwnership(context.ownership);
    } catch (error) {
      return reject([`current ownership is invalid: ${(error as Error).message}`]);
    }
    if (current === null) return reject(['checkpoint carries ownership but the brain has none registered']);
    if (String(current.brain_id) !== envelope.ownership.brain_id) {
      return reject(['ownership changed since the checkpoint was created']);
    }
    if (current.ownership_id !== envelope.ownership.ownership_id) {
      return reject(['ownership record changed since the checkpoint was created']);
    }
    if (canonicalJson(current.domain_scopes) !== canonicalJson(envelope.ownership.domain_scopes)) {
      return reject(['ownership domain scope changed since the checkpoint was created']);
    }
  }

  // 5. Revision, journal sequence and digest chain.
  if (envelope.revision !== context.expected_revision) {
    return conflict([
      `checkpoint revision ${envelope.revision} is not the current mission revision ${context.expected_revision}`,
    ]);
  }
  if (envelope.sequence !== context.last_event_sequence) {
    return conflict([
      `checkpoint sequence ${envelope.sequence} does not match the journal head ${context.last_event_sequence}`,
    ]);
  }
  if (envelope.integrity.previous_digest !== context.previous_digest) {
    return conflict(['checkpoint digest chain does not continue from the stored history']);
  }

  // 6. Plan identity and ownership (re-checked, not inherited).
  let plan: Plan;
  try {
    plan = validatePlan(envelope.plan);
  } catch (error) {
    return reject([`checkpoint plan is invalid: ${(error as Error).message}`]);
  }
  if (plan.plan_id !== envelope.runtime.working.plan?.plan_id) {
    return reject(['checkpoint runtime state does not carry the envelope plan']);
  }
  if (plan.mission_id !== mission.mission_id || plan.brain_id !== envelope.brain_id) {
    return reject(['checkpoint plan does not belong to the checkpoint mission and brain']);
  }
  if (plan.version !== envelope.plan_version) {
    return reject(['checkpoint plan version does not match the envelope']);
  }

  // 7. Decision-to-plan binding.
  const decision = envelope.decision;
  const requiresDecision = DECISION_STAGES.includes(envelope.stage);
  if (decision === null) {
    if (requiresDecision) return reject([`stage ${envelope.stage} cannot resume without a decision`]);
  } else {
    if (decision.selected_plan_id !== plan.plan_id) {
      return reject([
        `decision selected plan ${decision.selected_plan_id} but the checkpoint plan is ${plan.plan_id}`,
      ]);
    }
    if (String(decision.decision.decision_id) !== decision.decision_id) {
      return reject(['stored decision id does not match the decision reference']);
    }
    if (String(decision.decision.mission_id) !== mission.mission_id) {
      return reject(['stored decision belongs to another mission']);
    }
    if (String(decision.decision.brain_id) !== envelope.brain_id) {
      return reject(['stored decision belongs to another brain']);
    }

    // 8. Historical record must be internally consistent under trusted state.
    const verification = verifyDecisionAuthority(decision.decision, decision.authority_record, {
      brains: context.brains,
      grants: context.grants,
      revocations: context.revocations,
      known_mission_ids: [mission.mission_id],
      now: context.now,
    });
    if (verification.outcome !== 'allowed') {
      return reject(
        [`stored authority record is no longer valid: ${verification.reasons.join(', ')}`],
        decision.decision,
        plan,
      );
    }

    // 9. Re-run the enforcer against current registration, grants and ownership.
    const fresh = evaluateDecisionAuthority(
      { brains: context.brains, grants: context.grants, revocations: context.revocations },
      {
        request_id: `recovery:${envelope.checkpoint_id}`,
        mission_id: mission.mission_id,
        decision: decision.decision,
        ownership: context.ownership,
        now: context.now,
      },
    );
    if (!fresh.allowed || fresh.record === null) {
      return reject(
        [`authority no longer permits this decision: ${fresh.reasons.join(', ') || 'denied'}`],
        decision.decision,
        plan,
      );
    }
    if (!sameRecord(decision.authority_record as unknown as Record<string, unknown>, fresh.record as unknown as Record<string, unknown>)) {
      return reject(['authority target changed since the checkpoint was created'], decision.decision, plan);
    }
  }

  // 10. Evidence references and provenance.
  const catalog = new Map(envelope.runtime.evidence.map((entry) => [entry.evidence_id, entry]));
  for (const ref of envelope.evidence_refs) {
    const entry = catalog.get(ref.evidence_id);
    if (entry === undefined) return reject([`evidence ${ref.evidence_id} is not in the checkpoint catalog`]);
    const digest = await sha256Hex(canonicalJson(entry));
    if (digest !== ref.digest) return reject([`evidence ${ref.evidence_id} does not match its captured digest`]);
    if (entry.observed_at !== ref.captured_at) {
      return reject([`evidence ${ref.evidence_id} captured_at does not match its observation time`]);
    }
  }
  if (envelope.evidence_refs.length !== envelope.runtime.evidence.length) {
    return reject(['checkpoint evidence references are incomplete']);
  }

  // 11. Stage eligibility and required capabilities.
  if (!COGNITIVE_STAGES.includes(envelope.stage)) return reject([`unknown stage ${envelope.stage}`]);
  if (envelope.cycle_status !== 'paused') return reject(['only a paused cycle can be resumed']);
  if (stageIndex(envelope.stage) < 0) return reject(['stage is not part of the cognitive cycle']);
  const skills = new Set((brain.skill_ids ?? []).map((skill) => String(skill)));
  const missing = envelope.required_capabilities.filter((capability) => !skills.has(capability));
  if (missing.length > 0) return reject([`brain no longer declares required capabilities: ${missing.join(', ')}`]);

  return {
    state: 'recoverable',
    reasons: [],
    decision: decision === null ? null : decision.decision,
    plan,
    error: null,
  };
}
