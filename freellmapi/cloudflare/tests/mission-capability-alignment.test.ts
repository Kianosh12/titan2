/**
 * Agent Pro — capability alignment.
 *
 * Three places decide what a mission may do, and they must answer the same
 * question the same way:
 *   1. the planner's discovery (what a plan is told it can call),
 *   2. the preflight (whether a task is launched or the run parks),
 *   3. the tool runtime (whether a call executes).
 *
 * They now share one predicate (`toolAllowedOnRun` in src/tools/registry.ts).
 * This suite pins that shared rule at each surface, so a grant can never widen
 * itself and an ungranted tool can never run.
 *
 * The end-to-end halves live where the real harness is: `mission-agent-pro-
 * resume.test.ts` proves a granted tool completes a task and the resume keeps
 * the same CLI conversation; `neuromesh-mission-lifecycle.test.ts` proves a
 * grant names exactly the requested tools, a widening grant is refused, a stale
 * approval is 409, and a cancel releases the session.
 */
import { describe, expect, it } from 'vitest';

import { checkToolReadiness } from '../src/agent-core/tool-preflight';
import { plannerUserMessage, type PlannerCapabilityPolicy } from '../src/agent-core/planner';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { toolAllowedOnRun } from '../src/tools/registry';
import { executeToolCall } from '../src/tools/runtime';

const policy = (allow_sensitive: boolean, approved_tools: string[] = []): PlannerCapabilityPolicy => ({
  allow_sensitive,
  approved_tools,
});

/** Split the discovery block so an assertion cannot pass on the other half. */
function discovery(message: string): { permitted: string; gated: string } {
  const [head = '', rest = ''] = message.split('\n\nTools that need the user');
  return { permitted: head, gated: rest };
}

describe('planner discovery states the mission’s real grant', () => {
  const registry = new AgentRegistry();

  it('lists approval-gated tools as gated when the mission has no grant', () => {
    const { permitted, gated } = discovery(plannerUserMessage('do the work', registry, undefined, policy(false)));
    expect(permitted).toContain('Tools this mission may call now');
    expect(permitted).toContain('read_file');
    // Shared workspace writes need no grant; delete_file still asks the user.
    expect(permitted).toContain('write_file');
    expect(permitted).not.toContain('delete_file');
    expect(permitted).not.toContain('terminal_exec');
    expect(gated).toContain('delete_file');
    expect(gated).toContain('terminal_exec');
    expect(gated).toContain('pauses the mission');
  });

  it('moves exactly the granted tool into the permitted list', () => {
    const { permitted, gated } = discovery(
      plannerUserMessage('do the work', registry, undefined, policy(true, ['delete_file'])),
    );
    expect(permitted).toContain('delete_file');
    expect(gated).not.toContain('delete_file');
    // The grant is per tool: an ungranted side-effecting tool stays gated.
    expect(gated).toContain('terminal_exec');
  });

  it('an unrestricted sensitive grant permits every approval tool', () => {
    const { gated } = discovery(plannerUserMessage('do the work', registry, undefined, policy(true, [])));
    expect(gated).toBe('');
  });

  it('keeps the legacy single tool list when no policy is supplied', () => {
    const message = plannerUserMessage('do the work', registry);
    expect(message).toContain('Available tools in the runtime (agents can call these by id):');
    expect(message).not.toContain('Tools this mission may call now');
  });
});

describe('the shared rule is the rule the preflight and the runtime apply', () => {
  const cases: { name: string; allow: boolean; approved: string[] }[] = [
    { name: 'no grant', allow: false, approved: [] },
    { name: 'unrestricted sensitive grant', allow: true, approved: [] },
    { name: 'narrow grant for another tool', allow: true, approved: ['delete_file'] },
    { name: 'narrow grant for this tool', allow: true, approved: ['terminal_exec'] },
  ];

  for (const scenario of cases) {
    it(`preflight agrees with toolAllowedOnRun — ${scenario.name}`, () => {
      const grant = { allowSensitive: scenario.allow, approvedTools: scenario.approved };
      for (const id of ['read_file', 'delete_file', 'terminal_exec']) {
        const allowed = toolAllowedOnRun({ id, permission: id === 'read_file' ? 'open' : 'approval' }, grant);
        const readiness = checkToolReadiness([id], grant);
        expect(readiness.ready, `${id} readiness disagrees with toolAllowedOnRun`).toBe(allowed);
        expect(readiness.requiresApproval).toEqual(allowed ? [] : [id]);
      }
    });

    it(`runtime agrees with toolAllowedOnRun — ${scenario.name}`, async () => {
      const ctx = {
        runId: 'run-cap-1',
        agentId: 'software_engineer',
        allowSensitive: scenario.allow,
        approvedTools: scenario.approved,
      };
      // delete_file: the handler fails loudly without a workspace, which is
      // exactly how a permitted call is told apart from a blocked one.
      const del = await executeToolCall(
        { call_id: 'cap_delete', tool_id: 'delete_file', agent_id: 'software_engineer', arguments: { path: 'a.txt', confirm: true } },
        ctx,
      );
      const deleteAllowed = toolAllowedOnRun(
        { id: 'delete_file', permission: 'approval' },
        { allowSensitive: scenario.allow, approvedTools: scenario.approved },
      );
      if (deleteAllowed) {
        expect(del.record.permission_granted).toBe(true);
        expect(del.record.status).not.toBe('permission_denied');
        // Reached the handler: the missing workspace is the loud failure.
        expect(del.record.status).toBe('error');
      } else {
        expect(del.record.status).toBe('permission_denied');
        expect(del.record.permission_granted).toBe(false);
      }

      const shell = await executeToolCall(
        { call_id: 'cap_terminal', tool_id: 'terminal_exec', agent_id: 'software_engineer', arguments: { argv: ['echo', 'ready'] } },
        ctx,
      );
      const shellAllowed = toolAllowedOnRun(
        { id: 'terminal_exec', permission: 'approval' },
        { allowSensitive: scenario.allow, approvedTools: scenario.approved },
      );
      if (shellAllowed) {
        expect(shell.record.permission_granted).toBe(true);
        expect(shell.record.status).not.toBe('permission_denied');
      } else {
        expect(shell.record.status).toBe('permission_denied');
        // The denial names the grant, never the tool's own behaviour.
        expect(shell.record.error).toMatch(/approval|approved/);
      }
    });
  }

  it('a non-approval tool runs on every grant shape, including none', async () => {
    for (const scenario of cases) {
      const result = await executeToolCall(
        { call_id: 'cap_read', tool_id: 'read_file', agent_id: 'software_engineer', arguments: { path: 'missing.txt' } },
        { runId: 'run-cap-2', agentId: 'software_engineer', allowSensitive: scenario.allow, approvedTools: scenario.approved },
      );
      expect(result.record.status, scenario.name).not.toBe('permission_denied');
      expect(result.record.permission_granted).toBe(true);
    }
  });
});
