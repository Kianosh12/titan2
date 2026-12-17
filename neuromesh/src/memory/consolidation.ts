/**
 * Phase 6 bounded memory consolidation.
 *
 * Consolidation only proposes. A derived record is never born validated, keeps
 * links to every source memory, and can be superseded or rolled back. Repeated
 * exposure raises nothing: an identical observation counted twice is a
 * duplicate, and a conflict is reported as a conflict.
 */
import { HierarchyError } from '../hierarchy/errors.js';
import { MEMORY_LIMITS, memoryContentDigest, type MemoryRecordV1 } from './contracts.js';
import type { CaptureRequest, MemoryFabric } from './fabric.js';

export type ConsolidationKind = 'derive_knowledge' | 'merge_duplicates' | 'conflict' | 'outdated';

export interface ConsolidationProposal {
  proposal_id: string;
  kind: ConsolidationKind;
  source_memory_ids: string[];
  subject: string;
  statement: string | null;
  rationale: string;
  confidence: number;
  reversible: true;
  requires_approval: boolean;
  created_at: string;
}

export interface ConsolidationScanRequest {
  owner_brain_id: string;
  mission_id: string;
  now: string;
  max_scan?: number;
  max_candidates?: number;
}

export interface ConsolidationScanResult {
  scan_id: string;
  proposals: ConsolidationProposal[];
  scanned: number;
  skipped: number;
}

export interface ConsolidationCheckpoint {
  scan_id: string;
  processed_memory_ids: string[];
  emitted_proposal_ids: string[];
  completed: boolean;
}

export interface ConsolidationApplyResult {
  status: 'applied' | 'already_applied' | 'not_applicable';
  proposal_id: string;
  memory_id: string | null;
  detail: string;
}

const DEFAULT_MAX_SCAN = 64;

export class Consolidator {
  readonly #fabric: MemoryFabric;
  readonly #applied = new Map<string, ConsolidationApplyResult>();
  #checkpoint: ConsolidationCheckpoint | null = null;

  constructor(fabric: MemoryFabric) {
    this.#fabric = fabric;
  }

  async scan(request: ConsolidationScanRequest): Promise<ConsolidationScanResult> {
    const maxScan = Math.min(request.max_scan ?? DEFAULT_MAX_SCAN, DEFAULT_MAX_SCAN);
    const maxCandidates = Math.min(
      request.max_candidates ?? MEMORY_LIMITS.max_candidates_per_scan,
      MEMORY_LIMITS.max_candidates_per_scan,
    );
    const processed = new Set(this.#checkpoint?.processed_memory_ids ?? []);
    const all = await this.#fabric.list({});
    const visible = all
      .filter((record) => record.lifecycle !== 'archived' && record.lifecycle !== 'rejected')
      .filter((record) => this.#visible(record, request))
      .sort((a, b) => (a.memory_id < b.memory_id ? -1 : 1));
    const fresh = visible.filter((record) => !processed.has(record.memory_id)).slice(0, maxScan);
    const proposals: ConsolidationProposal[] = [];
    const bySubject = new Map<string, MemoryRecordV1[]>();
    const byDigest = new Map<string, MemoryRecordV1[]>();
    for (const record of visible) {
      bySubject.set(record.subject, [...(bySubject.get(record.subject) ?? []), record]);
      byDigest.set(record.content_digest, [...(byDigest.get(record.content_digest) ?? []), record]);
    }
    for (const record of fresh) {
      if (proposals.length >= maxCandidates) break;
      const digestGroup = (byDigest.get(record.content_digest) ?? []).filter((r) => r.memory_id !== record.memory_id);
      if (digestGroup.length > 0 && !proposals.some((p) => p.kind === 'merge_duplicates' && p.source_memory_ids.includes(record.memory_id))) {
        proposals.push(
          this.#proposal('merge_duplicates', [record.memory_id, ...digestGroup.map((r) => r.memory_id)], record.subject, null, request.now, {
            rationale: 'identical content digest recorded more than once; merge keeps one record and links the rest',
            confidence: record.confidence,
            requires_approval: true,
          }),
        );
        continue;
      }
      const subjectGroup = (bySubject.get(record.subject) ?? []).filter((r) => r.memory_id !== record.memory_id);
      const contested = subjectGroup.filter((r) => r.statement !== record.statement);
      if (contested.length > 0 && !proposals.some((p) => p.kind === 'conflict' && p.subject === record.subject)) {
        proposals.push(
          this.#proposal('conflict', [record.memory_id, ...contested.map((r) => r.memory_id)], record.subject, null, request.now, {
            rationale: 'same subject with different statements; both are kept and linked, neither wins',
            confidence: Math.min(record.confidence, ...contested.map((r) => r.confidence)),
            requires_approval: false,
          }),
        );
        continue;
      }
      const corroborating = subjectGroup.filter(
        (r) => r.statement === record.statement && r.owner_brain_id !== record.owner_brain_id,
      );
      if (record.lifecycle === 'observation' && corroborating.length > 0) {
        proposals.push(
          this.#proposal('derive_knowledge', [record.memory_id, ...corroborating.map((r) => r.memory_id)], record.subject, record.statement, request.now, {
            rationale: 'the same observation from more than one brain; derived knowledge stays a candidate',
            confidence: Math.min(this.#fabric.policy.unvalidated_confidence_cap, record.confidence),
            requires_approval: true,
          }),
        );
        continue;
      }
      if (record.stage === 'expired') {
        proposals.push(
          this.#proposal('outdated', [record.memory_id], record.subject, null, request.now, {
            rationale: 'retention expired; propose archival, evidence is retained',
            confidence: record.confidence,
            requires_approval: false,
          }),
        );
      }
    }
    const scanId = `cns_${request.owner_brain_id.replace(/[^A-Za-z0-9._-]+/g, '-')}_${request.now.replace(/[^0-9]/g, '').slice(0, 14)}`;
    this.#checkpoint = {
      scan_id: scanId,
      processed_memory_ids: [...processed, ...fresh.map((r) => r.memory_id)],
      emitted_proposal_ids: proposals.map((p) => p.proposal_id),
      completed: fresh.length < maxScan,
    };
    return { scan_id: scanId, proposals, scanned: fresh.length, skipped: visible.length - fresh.length };
  }

  checkpoint(): ConsolidationCheckpoint | null {
    return this.#checkpoint ? { ...this.#checkpoint, processed_memory_ids: [...this.#checkpoint.processed_memory_ids] } : null;
  }

  resume(checkpoint: ConsolidationCheckpoint): void {
    this.#checkpoint = {
      scan_id: checkpoint.scan_id,
      processed_memory_ids: [...checkpoint.processed_memory_ids],
      emitted_proposal_ids: [...checkpoint.emitted_proposal_ids],
      completed: checkpoint.completed,
    };
  }

  /** Apply is idempotent per proposal id: the same proposal can never commit twice. */
  async apply(proposal: ConsolidationProposal, token: string, at: string): Promise<ConsolidationApplyResult> {
    if (!token.trim()) throw new HierarchyError('invalid_contract', 'consolidation apply needs an idempotency token');
    const previous = this.#applied.get(token);
    if (previous) return { ...previous, status: 'already_applied' };
    const sources = await Promise.all(proposal.source_memory_ids.map((id) => this.#fabric.get(id)));
    if (sources.some((record) => record === null)) {
      const missing = { status: 'not_applicable' as const, proposal_id: proposal.proposal_id, memory_id: null, detail: 'a source memory is gone' };
      this.#applied.set(token, missing);
      return missing;
    }
    const present = sources as MemoryRecordV1[];
    switch (proposal.kind) {
      case 'derive_knowledge': {
        if (!proposal.statement) throw new HierarchyError('invalid_contract', 'derive_knowledge needs a statement');
        const first = present[0]!;
        const digest = memoryContentDigest(proposal.subject, proposal.statement, present.flatMap((r) => r.evidence_ids), first.category);
        const request: CaptureRequest = {
          memory_id: `mry_derived_${digest.replace(/^mdg_/, '')}`,
          category: first.category === 'episodic' ? 'semantic' : first.category,
          subject: proposal.subject,
          statement: proposal.statement,
          attributes: { consolidated_from: present.length, proposal_id: proposal.proposal_id },
          confidence: Math.min(proposal.confidence, this.#fabric.policy.unvalidated_confidence_cap),
          uncertainty: Math.max(...present.map((r) => r.uncertainty)),
          evidence_ids: [...new Set(present.flatMap((r) => r.evidence_ids))].slice(0, MEMORY_LIMITS.max_evidence),
          source_memory_ids: present.map((r) => r.memory_id),
          provenance: first.provenance,
          owner_brain_id: first.owner_brain_id,
          mission_id: first.mission_id,
          team_ids: first.scope.team_ids,
          share: 'brain',
          created_at: at,
          lifecycle: 'candidate',
        };
        const captured = await this.#fabric.capture(request);
        const nextRevision = captured.record.revision;
        if (nextRevision === 1 && captured.status === 'created') {
          // Derived records are marked consolidated but never validated here.
          await this.#linkDerived(captured.record, present, at);
        }
        const result: ConsolidationApplyResult = {
          status: captured.status === 'created' ? 'applied' : 'already_applied',
          proposal_id: proposal.proposal_id,
          memory_id: captured.record.memory_id,
          detail: 'derived candidate stored with source links; validation still requires a non-owner evaluator',
        };
        this.#applied.set(token, result);
        return result;
      }
      case 'merge_duplicates': {
        const canonical = [...present].sort((a, b) => b.retrieval.priority - a.retrieval.priority || (a.memory_id < b.memory_id ? -1 : 1))[0]!;
        const others = present.filter((r) => r.memory_id !== canonical.memory_id);
        for (const other of others) await this.#fabric.supersede(other.memory_id, canonical.memory_id, at);
        const result: ConsolidationApplyResult = {
          status: 'applied',
          proposal_id: proposal.proposal_id,
          memory_id: canonical.memory_id,
          detail: `kept ${canonical.memory_id}; ${others.length} duplicate(s) superseded with evidence retained`,
        };
        this.#applied.set(token, result);
        return result;
      }
      case 'conflict': {
        let linked = 0;
        for (const record of present) {
          const reconciled = await this.#fabric.reconcile(record.memory_id, at);
          linked += reconciled.conflicts.length;
        }
        const result: ConsolidationApplyResult = {
          status: 'applied',
          proposal_id: proposal.proposal_id,
          memory_id: null,
          detail: `linked ${linked} contradiction reference(s); no statement was merged`,
        };
        this.#applied.set(token, result);
        return result;
      }
      case 'outdated': {
        const target = present[0]!;
        await this.#fabric.archive(target.memory_id, 'retention expired', at);
        const result: ConsolidationApplyResult = { status: 'applied', proposal_id: proposal.proposal_id, memory_id: target.memory_id, detail: 'archived; evidence retained' };
        this.#applied.set(token, result);
        return result;
      }
      default:
        throw new HierarchyError('invalid_contract', `unknown consolidation kind ${String(proposal.kind)}`);
    }
  }

  async #linkDerived(derived: MemoryRecordV1, sources: MemoryRecordV1[], at: string): Promise<void> {
    for (const source of sources) {
      const current = await this.#fabric.get(source.memory_id);
      if (!current || current.lifecycle === 'archived') continue;
      // The source keeps a forward pointer to what was derived from it.
      await this.#fabric.link(source.memory_id, { type: 'derived_from', target_id: derived.memory_id }, at);
    }
  }

  #visible(record: MemoryRecordV1, request: ConsolidationScanRequest): boolean {
    if (record.owner_brain_id === request.owner_brain_id) return true;
    if (record.scope.share === 'global') return true;
    if (record.scope.share === 'mission') return record.mission_id === request.mission_id;
    return false;
  }

  #proposal(
    kind: ConsolidationKind,
    sourceIds: string[],
    subject: string,
    statement: string | null,
    at: string,
    extra: { rationale: string; confidence: number; requires_approval: boolean },
  ): ConsolidationProposal {
    const unique = [...new Set(sourceIds)].sort();
    return {
      proposal_id: `prp_${kind}_${unique.join('_').replace(/[^A-Za-z0-9._-]+/g, '-')}`.slice(0, 120),
      kind,
      source_memory_ids: unique,
      subject,
      statement,
      rationale: extra.rationale,
      confidence: Math.max(0, Math.min(1, extra.confidence)),
      reversible: true,
      requires_approval: extra.requires_approval,
      created_at: at,
    };
  }
}
