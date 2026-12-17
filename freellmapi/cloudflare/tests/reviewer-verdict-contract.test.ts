/**
 * Phase 3 — Reviewer verdict contract (focused).
 *
 * Distinct outcomes on the real `TeamOrchestrator.reviewRun` path:
 * `approved` / `needs_correction` (rejected) / `requires_user_input` /
 * `incomplete` — with invocation evidence (`reviewer_invoked`,
 * `review_received`) and the CLI `{"final": ...}` envelope. Bounded retries,
 * no mission-crossing responses, no conversational filler accepted.
 */
import { describe, expect, it } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { TeamOrchestrator, SpecialistCallError, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan } from '../src/agent-core/contracts';

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function fakePlanner(plan: ExecutionPlan) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  };
}

const SINGLE_TASK_PLAN: ExecutionPlan = {
  objective: 'write the artifact',
  mode: 'single_agent',
  direct_response: null,
  tasks: [
    {
      task_id: 't1',
      agent_id: 'research_engineer',
      objective: 'write it',
      expected_output: 'the artifact',
      depends_on: [],
      acceptance_criteria: ['artifact exists and is correct'],
    },
  ],
  synthesis_agent: 'project_manager',
};

/** Specialist writes; the reviewer's reply is scripted per call number (last reply repeats). */
function harness(reviewerReplies: (string | Error)[], specialist = 'wrote client/login.html') {
  const { registry, prompts } = setup();
  const reviewerCalls: number[] = [];
  const wrapped: SpecialistCaller = {
    call: async (opts) => {
      if (opts.profile.id === 'qa_engineer') {
        reviewerCalls.push(reviewerCalls.length);
        const idx = Math.min(reviewerCalls.length - 1, reviewerReplies.length - 1);
        const reply = reviewerReplies[idx]!;
        if (reply instanceof Error) throw reply;
        return { content: reply, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      }
      return { content: specialist, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
    },
  };
  return {
    reviewerCalls,
    run: () => new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'write the artifact',
      requestedModel: null,
      specialistCaller: wrapped,
      plannerModel: fakePlanner(SINGLE_TASK_PLAN),
    }).run(),
  };
}

describe('reviewer verdict contract', () => {
  it('valid approval is kept with review_received evidence', async () => {
    const h = harness([JSON.stringify({ verdict: 'approved', reasons: ['artifact matches criteria'], corrections: [] })]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('approved');
    expect(run.review?.reviewer_invoked).toBe(true);
    expect(run.review?.review_received).toBe(true);
    expect(h.reviewerCalls).toHaveLength(1);
  });

  it('valid rejection keeps concrete reasons (no corrections → single review round)', async () => {
    const h = harness([JSON.stringify({ verdict: 'needs_correction', reasons: ['label not associated with input'], corrections: [] })]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('needs_correction');
    expect(run.review?.reasons[0]).toContain('label not associated');
    expect(run.review?.review_received).toBe(true);
  });

  it('rejection with corrections applies them and reviews again, still one mission', async () => {
    const h = harness([
      JSON.stringify({ verdict: 'needs_correction', reasons: ['label not associated'], corrections: [{ task_id: 't1', feedback: 'fix the label' }] }),
      JSON.stringify({ verdict: 'approved', reasons: ['label fixed'], corrections: [] }),
    ]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('approved');
    expect(h.reviewerCalls).toHaveLength(2);
  });

  it('requires_user_input passes through unchanged', async () => {
    const h = harness([JSON.stringify({ verdict: 'requires_user_input', reasons: ['brand palette undecided'], corrections: [] })]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('requires_user_input');
    expect(run.review?.reasons[0]).toContain('brand palette');
  });

  it('CLI final envelope {"final": {...}} is unwrapped without losing the verdict', async () => {
    const h = harness([JSON.stringify({ final: { verdict: 'approved', reasons: ['ok'], corrections: [] } })]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('approved');
    expect(run.review?.review_received).toBe(true);
  });

  it('CLI final envelope {"final": "<json string>"} is unwrapped', async () => {
    const h = harness([JSON.stringify({ final: JSON.stringify({ verdict: 'needs_correction', reasons: ['contrast too low'], corrections: [] }) })]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('needs_correction');
    expect(run.review?.reasons[0]).toContain('contrast');
  });

  it('generic conversational output is not a review; bounded retry then incomplete', async () => {
    const h = harness(["I'm ready to help. What would you like me to work on?"]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('incomplete');
    expect(run.review?.reasons[0]).toContain('did not produce a valid review verdict');
    expect(run.review?.reviewer_invoked).toBe(true);
    expect(run.review?.review_received).toBe(false);
    expect(h.reviewerCalls).toHaveLength(2); // one bounded retry, no infinite loop
  });

  it('malformed JSON is retried once then reported incomplete', async () => {
    const h = harness(['{"verdict": "approved", reasons broken']);
    const run = await h.run();
    expect(run.review?.verdict).toBe('incomplete');
    expect(h.reviewerCalls).toHaveLength(2);
  });

  it('empty rejection object (no reasons, no corrections) is not a completed review', async () => {
    const h = harness([JSON.stringify({ verdict: 'failed', reasons: [], corrections: [] })]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('incomplete');
    expect(run.review?.review_received).toBe(false);
  });

  it('empty verdict word (missing verdict) is not a completed review', async () => {
    const h = harness([JSON.stringify({ reasons: ['something'], corrections: [] })]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('incomplete');
  });

  it('channel failure before any reply reports reviewer_was-never-invoked style incomplete, never approved', async () => {
    const h = harness([new SpecialistCallError('provider_error', 'reviewer channel down')]);
    const run = await h.run();
    expect(run.review?.verdict).toBe('incomplete');
    expect(run.review?.reviewer_invoked).toBe(false);
    expect(run.review?.reasons[0]).toContain('never invoked');
    expect(run.review?.reasons[0]).toContain('reviewer channel down');
    expect(h.reviewerCalls).toHaveLength(1); // no retry after a channel failure
  });

  it('run status stays unverified when the reviewer never produced a verdict', async () => {
    const h = harness(['I am ready to help.']);
    const run = await h.run();
    expect(run.status).not.toBe('completed');
  });

  it('a previous mission review response never satisfies the current mission review', async () => {
    // Mission A's reviewer approves. Mission B's reviewer channel then fails.
    // B must report its own incomplete (channel-failure) verdict — never A's
    // approved object, even inside the same process.
    const hA = harness([JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })]);
    await hA.run();
    const hB = harness([new SpecialistCallError('provider_error', 'reviewer channel down for B')]);
    const resultB = await hB.run();
    expect(resultB.review?.verdict).toBe('incomplete');
    expect(resultB.review?.reviewer_invoked).toBe(false);
    expect(resultB.review?.review_received).toBe(false);
  });
});
