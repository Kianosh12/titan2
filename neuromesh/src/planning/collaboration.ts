/**
 * Phase 5 multi-model collaboration bridge.
 *
 * Model identity is part of the evidence judgement: agreement between two runs
 * of the same model, or two claims sharing one evidence record, is correlation,
 * never independent confirmation.
 */
import type { SynthesisEvidence, SynthesisFinding } from '../collaboration/index.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const MODEL_AGREEMENT_VERSION = '1.0.0' as const;

export interface ModelOutput {
  output_id: string;
  brain_id: string;
  model_id: string;
  model_version: string;
  topic: string;
  value: string;
  confidence: number;
  uncertainty: number;
  method: string;
  evidence_ids: string[];
  produced_at: string;
}

export interface AgreementPair {
  left: string;
  right: string;
  kind: 'independent' | 'correlated';
  reason: string;
}

export interface ModelAgreement {
  kind: 'independent' | 'correlated' | 'contradictory' | 'insufficient';
  pairs: AgreementPair[];
  values: { value: string; output_ids: string[] }[];
  contradictory: boolean;
  reasons: string[];
}

function clamp01(value: number): number {
  if (value < 0 || value > 1) throw new HierarchyError('invalid_contract', 'confidence and uncertainty must be 0..1');
  return value;
}

export function assessModelAgreement(outputs: readonly ModelOutput[]): ModelAgreement {
  if (outputs.length > 32) throw new HierarchyError('limit_exceeded', 'at most 32 model outputs per assessment');
  for (const output of outputs) {
    clamp01(output.confidence);
    clamp01(output.uncertainty);
    if (output.evidence_ids.length === 0) throw new HierarchyError('invalid_contract', `output ${output.output_id} has no evidence`);
  }
  const pairs: AgreementPair[] = [];
  for (let left = 0; left < outputs.length; left += 1) {
    for (let right = left + 1; right < outputs.length; right += 1) {
      const a = outputs[left]!;
      const b = outputs[right]!;
      if (a.topic !== b.topic) continue;
      const sharedEvidence = a.evidence_ids.some((id) => b.evidence_ids.includes(id));
      const sameBrain = a.brain_id === b.brain_id;
      const sameModel = a.model_id === b.model_id;
      if (sameBrain || sameModel || sharedEvidence) {
        pairs.push({
          left: a.output_id,
          right: b.output_id,
          kind: 'correlated',
          reason: sameBrain ? 'same brain produced both' : sameModel ? 'same model produced both' : 'shared evidence record',
        });
      } else {
        pairs.push({ left: a.output_id, right: b.output_id, kind: 'independent', reason: 'distinct brain, distinct model, separate evidence' });
      }
    }
  }
  const byTopic = new Map<string, ModelOutput[]>();
  for (const output of outputs) byTopic.set(output.topic, [...(byTopic.get(output.topic) ?? []), output]);
  const values: { value: string; output_ids: string[] }[] = [];
  let contradictory = false;
  for (const topicOutputs of byTopic.values()) {
    const distinct = new Map<string, string[]>();
    for (const output of topicOutputs) distinct.set(output.value, [...(distinct.get(output.value) ?? []), output.output_id]);
    if (distinct.size > 1) contradictory = true;
    for (const [value, ids] of [...distinct.entries()].sort()) values.push({ value, output_ids: ids.sort() });
  }
  const independent = pairs.filter((pair) => pair.kind === 'independent');
  const reasons: string[] = [];
  if (contradictory) reasons.push('independent outputs disagree; both values are preserved');
  if (independent.length === 0 && outputs.length > 1) reasons.push('no independent pair exists; agreement is correlated only');
  if (outputs.length < 2) reasons.push('a single output cannot corroborate itself');
  return {
    kind: contradictory ? 'contradictory' : independent.length > 0 ? 'independent' : outputs.length > 1 ? 'correlated' : 'insufficient',
    pairs,
    values,
    contradictory,
    reasons,
  };
}

export function toSynthesisFindings(outputs: readonly ModelOutput[]): SynthesisFinding[] {
  return outputs.map((output) => ({
    finding_id: `fnd_${output.output_id}`,
    brain_id: output.brain_id,
    topic: output.topic,
    value: output.value,
    confidence: output.confidence,
    uncertainty: output.uncertainty,
    method: `${output.method}@${output.model_id}:${output.model_version}`,
    evidence_ids: [...output.evidence_ids].sort(),
    produced_at: output.produced_at,
    supersedes: null,
  }));
}

export function evidenceForOutputs(outputs: readonly ModelOutput[], level: 'claimed' | 'executed' | 'verified' | 'failed' = 'verified'): SynthesisEvidence[] {
  const records = new Map<string, SynthesisEvidence>();
  for (const output of outputs) {
    for (const evidenceId of output.evidence_ids) {
      if (records.has(evidenceId)) continue;
      records.set(evidenceId, {
        evidence_id: evidenceId,
        producer_brain_id: output.brain_id,
        independent: true,
        level,
        observed_outcome: level === 'failed' ? 'failure' : 'success',
        digest_valid: true,
      });
    }
  }
  return [...records.values()].sort((a, b) => (a.evidence_id < b.evidence_id ? -1 : 1));
}
