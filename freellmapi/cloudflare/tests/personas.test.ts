import { describe, expect, it } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry, renderDefaultPrompt } from '../src/agent-core/prompt-registry';
import { assemblePrompt, GLOBAL_SYSTEM_POLICIES, roleSections, assembleUserMessage } from '../src/agent-core/prompt-engine';
import type { PlannedTask } from '../src/agent-core/contracts';

function registry(): AgentRegistry {
  const r = new AgentRegistry();
  for (const p of defaultProfiles()) r.register(p);
  return r;
}

describe('specialist registry', () => {
  it('registers all eleven specialists with distinct identities', () => {
    const r = registry();
    expect(r.list()).toHaveLength(11);
    const prompts = r.list().map((p) => p.identity);
    expect(new Set(prompts).size).toBe(11);
    expect(new Set(r.list().map((p) => p.personality.decision_style)).size).toBe(11);
  });

  it('selects research specialists for research tasks by capability, not name', () => {
    const r = registry();
    const [top] = r.select({ text: 'verify these factual claims about the API rate limits and cite sources' });
    expect(top?.id).toBe('research_engineer');
  });

  it('selects QA for test/verification tasks and security for vulnerability reviews', () => {
    const r = registry();
    expect(r.best({ text: 'run acceptance tests and reproduce the reported failure' }).id).toBe('qa_engineer');
    expect(r.best({ text: 'review authentication permissions for data exposure vulnerabilities' }).id).toBe('security_reviewer');
  });

  it('selects data analyst for statistics, database engineer for schema migrations', () => {
    const r = registry();
    expect(r.best({ text: 'statistical analysis of churn data with significance test' }).id).toBe('data_analyst');
    expect(r.best({ text: 'design a safe reversible migration for the schema and optimize the query' }).id).toBe('database_engineer');
  });

  it('excludes agents missing required tools', () => {
    const r = registry();
    const picks = r.select({ text: 'research the claims with sources', required_tools: ['web_fetch'] });
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.every((p) => p.allowed_tools.includes('web_fetch'))).toBe(true);
  });

  it('module tools are authorized for every persona; a truly unknown tool still selects nobody', () => {
    const r = registry();
    // Universal Module Access: terminal_exec IS in TOOL_REGISTRY and every
    // persona's allowlist includes the four module tools, so requiring them
    // no longer excludes anyone.
    const base = r.select({ text: 'run acceptance tests and reproduce the reported failure' });
    expect(base.length).toBeGreaterThan(0);
    const withTools = r.select({
      text: 'run acceptance tests and reproduce the reported failure',
      required_tools: ['terminal_exec', 'test_run', 'browser_navigate', 'browser_screenshot'],
    });
    expect(withTools.map((p) => p.id)).toEqual(base.map((p) => p.id));
    // A tool absent from the registry is required by no agent: the registry
    // contract must refuse selection, never silently waive it.
    expect(r.select({ text: 'anything', required_tools: ['definitely_not_a_tool'] })).toHaveLength(0);
    // best() keeps its documented guaranteed-fallback contract (first enabled).
    expect(r.best({ text: 'anything', required_tools: ['definitely_not_a_tool'] }).id).toBeTruthy();
  });

  it('universal module access: every persona carries the four module tools', () => {
    const r = registry();
    const MODULE = ['terminal_exec', 'test_run', 'browser_navigate', 'browser_screenshot'];
    for (const desc of r.list()) {
      for (const t of MODULE) {
        expect(desc.allowed_tools, `${desc.id} is missing ${t}`).toContain(t);
      }
    }
  });

  it('universal workspace access: every persona carries the workspace, preview and test tools', () => {
    const r = registry();
    const WORKSPACE = [
      'list_files',
      'read_file',
      'write_file',
      'edit_file',
      'create_directory',
      'move_file',
      'delete_file',
      'dev_server_start',
      'dev_server_status',
      'test_run',
    ];
    for (const desc of r.list()) {
      for (const t of WORKSPACE) {
        expect(desc.allowed_tools, `${desc.id} is missing ${t}`).toContain(t);
      }
    }
  });

  it('disabled agents are never selected', () => {
    const r = registry();
    const qa = r.get('qa_engineer');
    qa.enabled = false;
    expect(r.select({ text: 'run acceptance tests' }).some((p) => p.id === 'qa_engineer')).toBe(false);
  });
});

describe('system prompt engine', () => {
  it('renders all 12 mandatory sections per specialist', () => {
    const p = defaultProfiles()[2]!;
    const sections = roleSections(p);
    expect(sections.map((s) => s.key)).toEqual([
      'identity', 'expertise', 'mission', 'responsibilities', 'operational_rules',
      'decision_rules', 'tool_policy', 'collaboration', 'communication',
      'output_contract', 'quality', 'limitations',
    ]);
  });

  it('specialist prompts are genuinely distinct, not name-swapped templates', () => {
    const r = registry();
    const qa = renderDefaultPrompt(r.get('qa_engineer'));
    const sec = renderDefaultPrompt(r.get('security_reviewer'));
    expect(qa).not.toBe(sec);
    // cross-identity leakage: a QA prompt must not contain security reviewer's rules verbatim
    expect(qa).toContain('Never report an unexecuted test as passed');
    expect(qa).not.toContain('Independently challenge unsafe engineering decisions');
    expect(sec).toContain('Never bypass security controls');
  });

  it('assembles with global policies last and absolute', () => {
    const r = registry();
    const profile = r.get('software_engineer');
    const task: PlannedTask = { task_id: 't1', agent_id: 'software_engineer', objective: 'fix bug', expected_output: 'patch', depends_on: [], acceptance_criteria: ['tests pass'] };
    const assembled = assemblePrompt({ profile, task, plan: null, sharedContext: 'finding from QA', authorizedTools: ['llm', 'web_fetch'], customPrompt: null });
    expect(assembled.system.endsWith(GLOBAL_SYSTEM_POLICIES)).toBe(true);
    expect(assembled.system).toContain('fix bug');
    expect(assembled.system).toContain('finding from QA');
    expect(assembled.system).toContain('web_fetch');
    expect(assembled.sections[assembled.sections.length - 1]!.key).toBe('global_policies');
  });

  it('tool permissions require direct tool calls instead of codemode script calls', () => {
    const r = registry();
    const profile = r.get('connector_engineer');
    const assembled = assemblePrompt({ profile, task: null, plan: null, sharedContext: null, authorizedTools: ['connect_request', 'llm'], customPrompt: null });
    expect(assembled.system).toContain('Call these tools directly as top-level tool calls');
    expect(assembled.system).toContain('codemode');
  });

  it('user message restates that policies outrank user instructions', () => {
    const msg = assembleUserMessage(null, null);
    expect(msg).toMatch(/system policies outrank/i);
  });

  it('assembly is deterministic', () => {
    const r = registry();
    const profile = r.get('qa_engineer');
    const a = assemblePrompt({ profile, task: null, plan: null, sharedContext: null, authorizedTools: ['llm'], customPrompt: null });
    const b = assemblePrompt({ profile, task: null, plan: null, sharedContext: null, authorizedTools: ['llm'], customPrompt: null });
    expect(a.system).toBe(b.system);
  });
});

describe('prompt registry versioning', () => {
  it('updates one specialist without touching others', () => {
    const r = new PromptRegistry();
    for (const p of defaultProfiles()) r.register(p);
    const before = r.get('qa_engineer').prompt;
    r.update('software_engineer', 'new prompt v2');
    expect(r.get('qa_engineer').prompt).toBe(before);
    expect(r.get('software_engineer').prompt).toBe('new prompt v2');
  });

  it('versions, inspects and rolls back without mutating history', () => {
    const r = new PromptRegistry();
    const p = defaultProfiles()[0]!;
    r.register(p);
    r.update(p.id as never, 'v2 text');
    r.update(p.id as never, 'v3 text');
    expect(r.metadata()[0]!.versions).toEqual([1, 2, 3]);
    r.rollback(p.id as never, 1);
    expect(r.get(p.id as never).prompt).toBe(r.get(p.id as never, 1).prompt);
    expect(r.metadata()[0]!.latest_version).toBe(4); // rollback is a new version
  });

  it('enable/disable is reflected in metadata', () => {
    const r = new PromptRegistry();
    for (const p of defaultProfiles()) r.register(p);
    r.setEnabled('qa_engineer', false);
    expect(r.metadata().find((m) => m.agent_id === 'qa_engineer')!.enabled).toBe(false);
  });
});
