/**
 * Shared execution context (Phase 2, Stage F) — run-level working memory.
 * Agents receive only the relevant slice; findings keep their origin and
 * their epistemic kind (verified / assumption / claim). Persistent user
 * memory is out of scope here and is deliberately not touched.
 */

import type { AgentId, ReviewOutcome, SpecialistFinding, TaskResult, TaskStatus } from './contracts';

export interface SharedContextQuery {
  /** Specialist asking; context is filtered to relevance for its task. */
  agent_id: AgentId;
  task_id?: string;
  include_findings: boolean;
}

export interface SharedContextView {
  objective: string;
  planSummary: string;
  taskStatuses: { task_id: string; status: TaskStatus; agent_id: AgentId | null }[];
  findings: SpecialistFinding[];
  decisions: string[];
  assumptions: string[];
  unresolved: string[];
  deliverables: string[];
  lastReview: ReviewOutcome | null;
}

export class SharedMemory {
  private findings: SpecialistFinding[] = [];
  private decisions: string[] = [];
  private assumptions: string[] = [];
  private unresolved: string[] = [];
  private deliverables: string[] = [];
  private taskStatus = new Map<string, { status: TaskStatus; agent_id: AgentId | null }>();
  private lastReview: ReviewOutcome | null = null;
  /** Findings already cited per agent, so repeated work is avoided. */
  private consumed = new Map<AgentId, Set<string>>();

  constructor(public readonly objective: string, public readonly planSummary: string) {}

  setTaskStatus(taskId: string, status: TaskStatus, agentId: AgentId | null): void {
    this.taskStatus.set(taskId, { status, agent_id: agentId });
  }

  status(taskId: string): TaskStatus {
    return this.taskStatus.get(taskId)?.status ?? 'planned';
  }

  addFinding(f: SpecialistFinding): void {
    this.findings = this.findings.filter((x) => x.task_id !== f.task_id || x.agent_id !== f.agent_id);
    this.findings.push(f);
    if (f.kind === 'assumption') this.assumptions.push(`${f.agent_id} (${f.task_id}): ${f.summary}`);
  }

  addDecision(d: string): void {
    this.decisions.push(d);
  }

  addUnresolved(q: string): void {
    this.unresolved.push(q);
  }

  addDeliverable(d: string): void {
    this.deliverables.push(d);
  }

  setReview(review: ReviewOutcome): void {
    this.lastReview = review;
  }

  /**
   * Relevant slice for one agent: plan status, its own prior findings,
   * findings from tasks it depends on (marked consumed so later turns do not
   * repeat them verbatim), and run-level state. Never the whole transcript.
   */
  view(query: SharedContextQuery): SharedContextView {
    const relevant: SpecialistFinding[] = this.findings.filter((f) => {
      if (f.agent_id === query.agent_id) return true;
      const seen = this.consumed.get(query.agent_id);
      return !(seen && seen.has(`${f.task_id}:${f.agent_id}`));
    });
    const seen = this.consumed.get(query.agent_id) ?? new Set<string>();
    for (const f of relevant) if (f.agent_id !== query.agent_id) seen.add(`${f.task_id}:${f.agent_id}`);
    this.consumed.set(query.agent_id, seen);
    return {
      objective: this.objective,
      planSummary: this.planSummary,
      taskStatuses: [...this.taskStatus.entries()].map(([task_id, v]) => ({ task_id, ...v })),
      findings: relevant,
      decisions: [...this.decisions],
      assumptions: [...this.assumptions],
      unresolved: [...this.unresolved],
      deliverables: [...this.deliverables],
      lastReview: this.lastReview,
    };
  }

  renderView(v: SharedContextView): string {
    const lines = [
      `Objective: ${v.objective}`,
      `Plan: ${v.planSummary}`,
      `Task status: ${v.taskStatuses.map((t) => `${t.task_id}=${t.status}`).join(', ') || 'none yet'}`,
    ];
    if (v.findings.length) {
      lines.push(
        `Findings from other specialists:`,
        ...v.findings.map(
          (f) => `- [${f.kind}] ${f.agent_id} (${f.task_id}): ${f.summary}${f.evidence ? ` — evidence: ${f.evidence}` : ''}`,
        ),
      );
    }
    if (v.assumptions.length) lines.push(`Assumptions so far: ${v.assumptions.join(' | ')}`);
    if (v.unresolved.length) lines.push(`Unresolved questions: ${v.unresolved.join(' | ')}`);
    if (v.deliverables.length) lines.push(`Deliverables so far: ${v.deliverables.join(' | ')}`);
    if (v.lastReview) {
      lines.push(`Last review: ${v.lastReview.verdict}`, ...v.lastReview.reasons.map((r) => `- ${r}`));
    }
    return lines.join('\n');
  }

  snapshot(): SharedContextView {
    return {
      objective: this.objective,
      planSummary: this.planSummary,
      taskStatuses: [...this.taskStatus.entries()].map(([task_id, s]) => ({ task_id, ...s })),
      findings: [...this.findings],
      decisions: [...this.decisions],
      assumptions: [...this.assumptions],
      unresolved: [...this.unresolved],
      deliverables: [...this.deliverables],
      lastReview: this.lastReview,
    };
  }

  /** Findings recorded for a task, used by aggregation. */
  findingsFor(taskId: string): SpecialistFinding[] {
    return this.findings.filter((f) => f.task_id === taskId);
  }

  static fromTaskResults(objective: string, planSummary: string, results: TaskResult[]): SharedMemory {
    const mem = new SharedMemory(objective, planSummary);
    for (const r of results) mem.setTaskStatus(r.task_id, r.status, r.agent_id);
    return mem;
  }
}
