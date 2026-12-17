import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import type { SpecialistProfile } from '../src/agent-core/personas';

function profile(id: string, fields: {
  expertise?: string[];
  capabilities?: string[];
  responsibilities?: string[];
  tools?: string[];
  enabled?: boolean;
}): SpecialistProfile {
  return {
    id,
    name: id,
    role: id,
    enabled: fields.enabled ?? true,
    prompt_version: 1,
    identity: '',
    domain_expertise: fields.expertise ?? [],
    primary_responsibilities: fields.responsibilities ?? [],
    secondary_responsibilities: [],
    scope_of_authority: '',
    outside_expertise: [],
    personality: { traits: '', decision_style: '' },
    communication_style: '',
    decision_making: '',
    problem_solving: '',
    work_principles: [],
    ethical_boundaries: [],
    quality_standards: [],
    capabilities: fields.capabilities ?? [],
    allowed_tools: fields.tools ?? [],
    input_schema: '',
    output_schema: '',
    execution_limits: { max_model_calls: 6, max_tool_calls: 8 },
    model_preference: 'first_available',
    success_criteria: [],
  };
}

describe('AgentRegistry.select — min_expertise_matches boundary', () => {
  const registry = () => {
    const r = new AgentRegistry();
    // One expertise phrase match = weighted 3.
    r.register(profile('single', { expertise: ['database performance'] }));
    // Two distinct expertise matches = weighted 6.
    r.register(profile('double', { expertise: ['database performance', 'index tuning'] }));
    // One expertise match (3) + one capability match (2) = weighted 5, but a
    // raw count of expertise matches is only 1.
    r.register(profile('mixed', { expertise: ['database performance'], capabilities: ['index tuning'] }));
    // Responsibility-only overlap contributes weight 1 per matched word and is
    // not a capability match.
    r.register(profile('generic', { responsibilities: ['performance tuning database'] }));
    return r;
  };
  const query = { text: 'database performance index tuning' };

  it('no floor ranks by combined weighted score', () => {
    expect(registry().select(query).map((p) => p.id)).toEqual(['double', 'mixed', 'single', 'generic']);
  });

  // Weighted scores for this query: double 12 (4 expertise words x3), mixed 10
  // (2 expertise words x3 + 2 capability words x2), single 6 (2 x3), generic 3
  // (3 responsibility words x1).
  it('floor is strict: a score equal to the floor is excluded', () => {
    expect(registry().select({ ...query, min_expertise_matches: 6 }).map((p) => p.id)).toEqual(['double', 'mixed']);
  });

  it('applies to the combined weighted score, not a raw expertise-match count', () => {
    // `mixed` has a single expertise phrase but its combined weighted score
    // (6 + 4 = 10) clears a floor of 8; `single`, with more expertise overlap
    // than a capability, does not.
    const ids = registry().select({ ...query, min_expertise_matches: 8 }).map((p) => p.id);
    expect(ids).toEqual(['double', 'mixed']);
    expect(ids).not.toContain('single');
  });

  it('responsibility words alone cannot clear a floor above their weight', () => {
    const ids = registry().select({ ...query, min_expertise_matches: 4 }).map((p) => p.id);
    expect(ids).not.toContain('generic');
  });
});

describe('AgentRegistry.reassign — compatibility boundaries', () => {
  it('requires two distinct expertise/capability stems and rejects a single shared stem', () => {
    const r = new AgentRegistry();
    r.register(profile('failed', { expertise: ['database performance'], capabilities: ['index tuning'] }));
    r.register(profile('one-stem', { expertise: ['database migration'] }));
    r.register(profile('two-stems', { expertise: ['database performance', 'index tuning'] }));

    expect(r.reassign('failed' as never, new Set())).toBe('two-stems');
  });

  it('excludes candidates missing any required tool', () => {
    const r = new AgentRegistry();
    r.register(profile('failed', { expertise: ['database performance'], capabilities: ['index tuning'], tools: ['read'] }));
    r.register(profile('full', { expertise: ['database performance', 'index tuning'], tools: ['read', 'write'] }));
    r.register(profile('partial', { expertise: ['database performance', 'index tuning'], tools: ['read'] }));

    expect(r.reassign('failed' as never, new Set(), { required_tools: ['read', 'write'] })).toBe('full');
  });

  it('returns null (controlled stop) when only a responsibility-word overlap exists', () => {
    const r = new AgentRegistry();
    r.register(profile('failed', { expertise: ['database performance'], capabilities: ['index tuning'] }));
    r.register(profile('generic', { responsibilities: ['database performance index tuning'] }));

    expect(r.reassign('failed' as never, new Set())).toBeNull();
  });
});
