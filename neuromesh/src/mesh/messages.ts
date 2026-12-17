/**
 * Mesh message authoring (M2.4).
 *
 * Authoring is deliberately separate from acceptance: this module builds the
 * envelope and its real SHA-256 payload digest, while `runtime.ts` re-derives
 * every trusted fact before accepting it. An authored message is a claim by the
 * sender, never a proof.
 */

import type { Provenance } from '../contracts/common.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import type { MeshBrainRecord, MeshCapabilityRef, MeshClaim, MeshMessage, MeshMessageType, MeshPayload, MeshRoute } from './contracts.js';
import { digestOf } from '../durable/canonical.js';

export interface MeshAuthorInput {
  type: MeshMessageType;
  mission_id: string;
  sender: Pick<MeshBrainRecord, 'brain_id' | 'brain_type'>;
  route: MeshRoute;
  correlation_id: string;
  causation_id?: string | null;
  depth?: number;
  /**
   * A number, or a source resolved last, immediately before the message is
   * returned. Authoring awaits a digest first, so callers that author
   * concurrently must allocate the sequence through a source: the allocation
   * then happens in publication order, in the same synchronous turn as the
   * `publish()` that consumes it.
   */
  sequence: number | (() => number);
  scope: FiniteScope;
  capability?: MeshCapabilityRef | null;
  unit_id?: string | null;
  payload: { kind: MeshPayload['kind']; ref: string; summary?: string };
  evidence_refs?: readonly string[];
  claims?: readonly MeshClaim[];
  created_at: string;
  expires_at?: string | null;
  idempotency_key: string;
  provenance?: Provenance;
}

const DEFAULT_PROVENANCE: Provenance = { origin: 'authored', sources: [] };

export async function authorMeshMessage(input: MeshAuthorInput): Promise<MeshMessage> {
  const digest = await digestOf({
    kind: input.payload.kind,
    ref: input.payload.ref,
    summary: input.payload.summary ?? null,
    claims: input.claims ?? [],
    evidence_refs: input.evidence_refs ?? [],
  });
  const summary = input.payload.summary;
  const sequence = typeof input.sequence === 'function' ? input.sequence() : input.sequence;
  return {
    message_id: `msg_${input.idempotency_key.replace(/[^A-Za-z0-9]/g, '_').slice(0, 80)}`,
    schema_version: '1.0.0',
    protocol_version: '1.0.0',
    type: input.type,
    mission_id: input.mission_id,
    sender_brain_id: input.sender.brain_id,
    sender_brain_type: input.sender.brain_type,
    route: input.route,
    correlation_id: input.correlation_id,
    causation_id: input.causation_id ?? null,
    depth: input.depth ?? 0,
    sequence,
    scope: {
      domains: [...input.scope.domains],
      mission_ids: [...(input.scope.mission_ids ?? [])],
      unit_ids: [...(input.scope.unit_ids ?? [])],
      team_ids: [...(input.scope.team_ids ?? [])],
    },
    capability: input.capability ?? null,
    unit_id: input.unit_id ?? null,
    payload: {
      kind: input.payload.kind,
      ref: input.payload.ref,
      digest,
      bytes: new TextEncoder().encode(
        JSON.stringify({ ref: input.payload.ref, summary: summary ?? null, claims: input.claims ?? [] }),
      ).length,
      ...(summary !== undefined ? { summary } : {}),
    },
    evidence_refs: [...(input.evidence_refs ?? [])],
    claims: [...(input.claims ?? [])],
    created_at: input.created_at,
    expires_at: input.expires_at ?? null,
    idempotency_key: input.idempotency_key,
    provenance: input.provenance ?? DEFAULT_PROVENANCE,
  };
}
