/**
 * Prompt Registry (Phase 2, Stage B) — persistent, versioned System Prompt
 * store, independent of orchestration logic. Updating one specialist never
 * touches another; every change produces a new immutable version that can be
 * inspected and rolled back.
 */

import { AGENT_IDS, type AgentId } from './contracts';
import type { SpecialistProfile } from './personas';

export interface PromptVersion {
  version: number;
  prompt: string;
  created_at: string;
  /** Who requested the change (for audit); system-generated when null. */
  author: string | null;
  note: string | null;
}

export interface PromptRecord {
  agent_id: AgentId;
  enabled: boolean;
  latest_version: number;
  versions: PromptVersion[];
}

export function renderDefaultPrompt(profile: SpecialistProfile): string {
  const list = (items: string[]): string => items.map((i) => `- ${i}`).join('\n');
  return [
    `# Identity`,
    `${profile.name} — ${profile.role}. ${profile.identity}`,
    ``,
    `# Expertise`,
    list(profile.domain_expertise),
    ``,
    `# Mission & Responsibilities`,
    list(profile.primary_responsibilities),
    profile.secondary_responsibilities.length ? `\nSecondary:\n${list(profile.secondary_responsibilities)}` : '',
    ``,
    `# Operating Rules`,
    list(profile.work_principles),
    ``,
    `# Decision Rules`,
    `Decision style: ${profile.personality.decision_style}`,
    profile.decision_making,
    `Problem solving: ${profile.problem_solving}`,
    ``,
    `# Tool Usage Policy`,
    `Authorized tools: ${profile.allowed_tools.join(', ')}. Use only tools you are authorized for; never simulate a tool result.`,
    ``,
    `# Collaboration Rules`,
    `You work inside a team of specialists. Report structured findings to the shared context, challenge conclusions that fall outside your standards, and respect scope boundaries (${profile.scope_of_authority}). Do not perform work owned by other specialists.`,
    ``,
    `# Communication Style`,
    `${profile.communication_style} Personality: ${profile.personality.traits}.`,
    ``,
    `# Output Contract`,
    `Deliverables follow: ${profile.output_schema}`,
    ``,
    `# Quality Criteria`,
    list(profile.quality_standards),
    `Success: ${profile.success_criteria.join('; ')}`,
    ``,
    `# Limitations`,
    list(profile.ethical_boundaries),
    `Outside your expertise (refer instead of acting): ${profile.outside_expertise.join(', ')}.`,
    ...(profile.role_playbook ?? []).flatMap((section) => ['', `# ${section.heading}`, list(section.bullets)]),
  ]
    .filter((s) => s !== '')
    .join('\n');
}

export class PromptRegistry {
  private records = new Map<AgentId, PromptRecord>();

  register(profile: SpecialistProfile, prompt?: string, author?: string): PromptVersion {
    const v: PromptVersion = {
      version: 1,
      prompt: prompt ?? renderDefaultPrompt(profile),
      created_at: new Date().toISOString(),
      author: author ?? null,
      note: prompt ? 'custom' : 'default profile prompt',
    };
    this.records.set(profile.id as AgentId, { agent_id: profile.id as AgentId, enabled: profile.enabled, latest_version: 1, versions: [v] });
    return v;
  }

  /** New immutable version; existing versions are never mutated. */
  update(agentId: AgentId, prompt: string, author?: string, note?: string): PromptVersion {
    const rec = this.require(agentId);
    const v: PromptVersion = {
      version: rec.latest_version + 1,
      prompt,
      created_at: new Date().toISOString(),
      author: author ?? null,
      note: note ?? null,
    };
    rec.versions.push(v);
    rec.latest_version = v.version;
    return v;
  }

  get(agentId: AgentId, version?: number): PromptVersion {
    const rec = this.require(agentId);
    const v = version ? rec.versions.find((x) => x.version === version) : rec.versions[rec.versions.length - 1];
    if (!v) throw new Error(`Prompt version ${String(version)} for '${agentId}' does not exist`);
    return v;
  }

  /** Point the latest version at an older one (new history entry, no mutation). */
  rollback(agentId: AgentId, toVersion: number): PromptVersion {
    const target = this.get(agentId, toVersion);
    return this.update(agentId, target.prompt, 'system', `rollback to v${toVersion}`);
  }

  setEnabled(agentId: AgentId, enabled: boolean): void {
    this.require(agentId).enabled = enabled;
  }

  setEnabledAll(enabled: boolean): void {
    for (const id of AGENT_IDS) if (this.records.has(id)) this.records.get(id)!.enabled = enabled;
  }

  metadata(): { agent_id: AgentId; enabled: boolean; latest_version: number; versions: number[] }[] {
    return [...this.records.values()].map((r) => ({
      agent_id: r.agent_id,
      enabled: r.enabled,
      latest_version: r.latest_version,
      versions: r.versions.map((v) => v.version),
    }));
  }

  private require(agentId: AgentId): PromptRecord {
    const rec = this.records.get(agentId);
    if (!rec) throw new Error(`No prompt registered for '${agentId}'`);
    return rec;
  }
}
