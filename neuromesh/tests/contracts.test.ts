import { describe, expect, it } from 'vitest';
import { validateMissionDefinition } from '../src/contracts/mission.js';
import { validateAgentDefinition } from '../src/contracts/agent.js';
import { validateTeam } from '../src/contracts/team.js';
import { validateUnit } from '../src/contracts/unit.js';
import { validateEvidence } from '../src/contracts/evidence.js';
import { validateCapability } from '../src/contracts/capability.js';
import { validateAdaptationProposal } from '../src/contracts/adaptation.js';
import type { NeuroplasticityPolicy } from '../src/contracts/adaptation.js';
import { validateMeshEvent, validateMeshMessage } from '../src/contracts/events.js';
import { validateMemoryRecord } from '../src/contracts/memory.js';
import { validateResource } from '../src/contracts/resource.js';
import { SkillRegistry } from '../src/registries/skill-registry.js';
import { ValidationError, CycleError } from '../src/errors.js';
import { agent, mission, skill, team, unit, NOW, ref } from './fixtures.js';

const policy: NeuroplasticityPolicy = {
  enabled: true,
  allowed_kinds: ['prompt', 'skill'],
  max_risk: 'low',
  require_evidence: true,
  approval_gate: 'brain',
  observation_window_ms: 60000,
  rollback_required: true,
};

describe('contract validation', () => {
  it('accepts a complete mission and rejects a short objective', () => {
    expect(validateMissionDefinition(mission()).mission_id).toBe('msn_test');
    expect(() => validateMissionDefinition(mission({ objective: 'too short' }))).toThrow(ValidationError);
    expect(() => validateMissionDefinition(mission({ criteria: [] }))).toThrow(ValidationError);
  });

  it('agent definition requires mandatory prompt layers', () => {
    expect(validateAgentDefinition(agent()).agent_id).toBeTruthy();
    const broken = agent({ prompt_layer_bindings: [{ layer: 'agent_identity', fragment_id: 'x', version: '1.0.0', required: true }] });
    expect(() => validateAgentDefinition(broken)).toThrow(/mandatory layer "output_contract"/);
  });

  it('team roles may only reference members', () => {
    expect(validateTeam(team({ member_agent_ids: ['agt_a' as never], roles: [{ role: 'doer', agent_ids: ['agt_a' as never] }] })).team_id).toBe('tm_core');
    const broken = team({ member_agent_ids: ['agt_a' as never], roles: [{ role: 'doer', agent_ids: ['agt_b' as never] }] });
    expect(() => validateTeam(broken)).toThrow(/not a team member/);
  });

  it('unit requires a valid brain and boundaries', () => {
    expect(validateUnit(unit()).unit_id).toBe('unt_core');
    expect(() => validateUnit(unit({ brain_id: 'brain_x' as never }))).toThrow(/expected brain id/);
    expect(() => validateUnit(unit({ delegation_boundaries: [] }))).toThrow(ValidationError);
  });

  it('skill dependency cycle is rejected', () => {
    const registry = new SkillRegistry();
    registry.register(skill({ skill_id: 'skl_a' as never, dependency_ids: [{ skill_id: 'skl_b' as never, range: '^1.0.0' }] }));
    registry.register(skill({ skill_id: 'skl_b' as never, dependency_ids: [{ skill_id: 'skl_a' as never, range: '^1.0.0' }] }));
    expect(() => registry.resolveOrder(['skl_a'])).toThrow(CycleError);
  });

  it('verified evidence requires a sha256 artifact', () => {
    const base = {
      evidence_id: 'evd_test' as never,
      version: '1.0.0',
      kind: 'test_run',
      level: 'verified',
      subject: 'neuromesh suite',
      summary: 'vitest run exited 0',
      produced_by: { kind: 'runtime', id: 'neuromesh' },
      criterion_ids: ['AC-14'],
      captured_at: NOW,
      provenance: { origin: 'authored', sources: [] },
    };
    expect(() => validateEvidence(base)).toThrow(/verified evidence requires an artifact/);
    expect(() =>
      validateEvidence({ ...base, artifact: { uri: 'artifact://run' } }),
    ).toThrow(/requires a SHA-256/);
    expect(
      validateEvidence({ ...base, artifact: { uri: 'artifact://run', sha256: 'a'.repeat(64) } }).level,
    ).toBe('verified');
  });

  it('capability tested level requires evidence', () => {
    const base = {
      capability_id: 'cap_test' as never,
      version: '1.0.0',
      name: 'Tested capability',
      domain: 'testing',
      level: 'tested',
      evidence_ids: [],
      constraints: [],
    };
    expect(() => validateCapability(base)).toThrow(/requires at least one evidence id/);
    expect(validateCapability({ ...base, evidence_ids: ['evd_one' as never] }).level).toBe('tested');
  });

  it('adaptation proposal must satisfy policy', () => {
    const proposal = {
      adaptation_id: 'adp_one' as never,
      contract_version: '1.0.0',
      kind: 'prompt',
      target_id: 'agt_one',
      rationale: 'The prompt missed the output contract in two runs',
      evidence_ids: ['evd_one' as never],
      proposed_change: { rollback: 'restore previous fragment' },
      risk: 'low',
      requires_approval: true,
      status: 'proposed',
      created_at: NOW,
    };
    expect(validateAdaptationProposal(proposal, policy).adaptation_id).toBe('adp_one');
    expect(() => validateAdaptationProposal({ ...proposal, risk: 'high' }, policy)).toThrow(/risk exceeds/);
    expect(() => validateAdaptationProposal({ ...proposal, evidence_ids: [] }, policy)).toThrow(/requires evidence/);
    expect(() => validateAdaptationProposal({ ...proposal, requires_approval: false }, policy)).toThrow(/cannot be bypassed/);
    expect(() => validateAdaptationProposal({ ...proposal, proposed_change: {} }, policy)).toThrow(/rollback plan/);
  });

  it('mesh event and message validate actor, seq and payload', () => {
    const event = {
      event_id: 'evt_one' as never,
      contract_version: '1.0.0',
      type: 'mission.transitioned',
      channel: 'missions',
      sender: { kind: 'brain', id: 'brn_core' },
      seq: 1,
      at: NOW,
      correlation_id: 'corr-1',
      payload: { from: 'created', to: 'initializing' },
    };
    expect(validateMeshEvent(event).type).toBe('mission.transitioned');
    expect(() => validateMeshEvent({ ...event, seq: -1 })).toThrow(/non-negative integer/);
    expect(() =>
      validateMeshMessage({
        message_id: 'msg_1',
        contract_version: '1.0.0',
        channel: 'missions',
        from: { kind: 'brain', id: 'brn_core' },
        to: { kind: 'broadcast', id: '*' },
        intent: 'shout',
        correlation_id: 'corr-1',
        sent_at: NOW,
        payload: {},
      }),
    ).toThrow(/must be one of/);
  });

  it('memory record requires scope, retention and provenance', () => {
    const record = {
      memory_id: 'mem_one' as never,
      contract_version: '1.0.0',
      kind: 'semantic',
      scope: 'agent',
      owner_id: 'agt_one',
      content: { format: 'text', value: 'the renderer is deterministic' },
      provenance: { origin: 'authored', sources: [] },
      created_at: NOW,
      retention: { policy: 'persistent' },
    };
    expect(validateMemoryRecord(record).scope).toBe('agent');
    expect(() => validateMemoryRecord({ ...record, content: { format: 'text', value: { a: 1 } } })).toThrow(/string value/);
    expect(() => validateMemoryRecord({ ...record, retention: { policy: 'forever' } })).toThrow(/must be one of/);
  });

  it('resource quota cannot exceed capacity', () => {
    const resource = {
      resource_id: 'res_test' as never,
      contract_version: '1.0.0',
      version: '1.0.0',
      kind: 'compute',
      name: 'Test compute',
      capacity: { units: 10, unit: 'ms' },
      quota: { limit: 11, window_ms: 1000 },
      access: { scopes: ['workspace'], requires_approval: false },
      availability: 'available',
    };
    expect(() => validateResource(resource)).toThrow(/cannot exceed capacity/);
    expect(validateResource({ ...resource, quota: { limit: 5, window_ms: 1000 } }).capacity.units).toBe(10);
  });

  it('mission accepts an evaluation criterion only through the shared validator', () => {
    expect(() =>
      validateMissionDefinition(
        mission({
          criteria: [
            { criterion_id: 'bad', description: 'Bad weight', measure: 'binary', threshold: 1, weight: -1, required_evidence: 'executed' },
          ],
        }),
      ),
    ).toThrow(/non-negative/);
  });

  it('schema references are validated for input and output contracts', () => {
    const broken = agent({ outputs: [{ name: 'x', description: 'x', schema: ref('x') }] });
    expect(validateAgentDefinition(broken).outputs).toHaveLength(1);
  });
});
