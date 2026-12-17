/**
 * Producer → Consumer contracts for the engine events the NeuroMesh runner
 * mirrors into the mission store.
 *
 * Every adapter names the fields the real producers emit (`brief_created` in
 * `agent-core/team-orchestrator.ts`, `verification_completed` in
 * `agent-core/mission-supervisor.ts`, `review_completed` in
 * `agent-core/team-orchestrator.ts`) and carries them across the seam
 * verbatim: values the producer did not send stay absent (`undefined`) instead
 * of being filled with invented `null`s, and only genuinely optional ids get
 * an explicit `null`. Event log, API response and D1 all share these shapes.
 */

// ---- Brief (producer: TeamOrchestrator, `brief_created`) -------------------

export interface EngineBriefPayload {
  [key: string]: unknown;
  mission_id: string | null;
  goal: unknown;
  expected_outcomes: unknown;
  constraints: unknown;
  non_goals: unknown;
  assumptions: unknown;
  open_questions: unknown;
}

export function briefFromEngineEvent(data: Record<string, unknown>): EngineBriefPayload {
  return {
    mission_id: typeof data.mission_id === 'string' ? data.mission_id : null,
    goal: data.goal,
    expected_outcomes: data.expected_outcomes,
    constraints: data.constraints,
    non_goals: data.non_goals,
    assumptions: data.assumptions,
    open_questions: data.open_questions,
  };
}

// ---- Verification (producers: MissionSupervisor, mission-level; task-level
// frames may also arrive with a task_id) --------------------------------------

export type VerificationOutcome = 'passed' | 'failed' | 'unknown';

export interface EngineVerificationPayload {
  [key: string]: unknown;
  /** `mission` = supervisor's whole-graph verification; `task` = task-level frame. */
  level: 'mission' | 'task';
  task_id: string | null;
  ok: boolean | null;
  status: VerificationOutcome;
  reasons: unknown;
  verified_criteria: unknown;
  unverified_criteria: unknown;
  failed_tasks: unknown;
  missing_deliverables: unknown;
  review_verdict: unknown;
  /** Verbatim task-level evidence, when the frame carried one. */
  evidence: unknown;
}

export function verificationFromEngineEvent(
  data: Record<string, unknown>,
  envelopeTaskId: string | null = null,
): EngineVerificationPayload {
  // The envelope is authoritative; the payload id is read only when the
  // envelope carries none (older producers). A mission-level frame has both
  // empty and stays mission-level — never given a fabricated task id.
  const payloadTaskId = typeof data.task_id === 'string' && data.task_id.trim().length > 0 ? data.task_id : null;
  const taskId = envelopeTaskId ?? payloadTaskId;
  const ok = typeof data.ok === 'boolean' ? data.ok : null;
  // Mission-level frames carry `ok`; task-level frames carry `status`
  // ('verified' | 'failed' | …). Accept both real shapes.
  let status: VerificationOutcome;
  if (ok !== null) status = ok ? 'passed' : 'failed';
  else if (data.status === 'verified' || data.status === 'passed') status = 'passed';
  else if (data.status === 'failed') status = 'failed';
  else status = 'unknown';
  return {
    level: taskId !== null ? 'task' : 'mission',
    task_id: taskId,
    ok,
    status,
    reasons: data.reasons,
    verified_criteria: data.verified_criteria,
    unverified_criteria: data.unverified_criteria,
    failed_tasks: data.failed_tasks,
    missing_deliverables: data.missing_deliverables,
    review_verdict: data.review_verdict,
    evidence: data.evidence,
  };
}

// ---- Review (producer: TeamOrchestrator, `review_completed`) ----------------

export interface EngineReviewPayload {
  [key: string]: unknown;
  verdict: unknown;
  reasons: unknown;
  corrections: unknown;
  /** Only set when the producer actually emitted a gate; never invented. */
  gate?: unknown;
}

export function reviewFromEngineEvent(data: Record<string, unknown>): EngineReviewPayload {
  const payload: EngineReviewPayload = {
    verdict: data.verdict,
    reasons: data.reasons,
    corrections: data.corrections,
  };
  if (data.gate !== undefined) payload.gate = data.gate;
  return payload;
}

