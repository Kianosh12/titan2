/**
 * Agent Registry (Phase 2, Stage A) — capability-based discovery and
 * specialist selection. Orchestrators pick agents by real capabilities and
 * authorized tools, never by name matching; execution limits travel with the
 * profile and are enforced when the task runs, not used to rank candidates.
 */

import type { AgentId } from './contracts';
import type { SpecialistProfile } from './personas';

export interface CapabilityDescriptor {
  agent_id: string;
  name: string;
  role: string;
  expertise: string[];
  capabilities: string[];
  allowed_tools: string[];
  enabled: boolean;
  execution_limits: Record<string, unknown>;
  prompt_version: number;
}

/**
 * Selection query: free text plus hard constraints. `required_tools` excludes
 * any specialist that does not hold every listed tool; `min_expertise_matches`
 * is a strict score floor on the combined weight (matches scoring strictly
 * greater than it), not a count of tags.
 */
export interface CapabilityQuery {
  /** Free-form task description matched against expertise/capabilities. */
  text: string;
  required_tools?: string[];
  min_expertise_matches?: number;
}

/** Lowercase word stems: plural-stripped tokens of length >= 4. */
function textStems(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4)
    .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/** Prefix equivalence on stems: "verify"~"verification", "test"~"testing". */
function stemEq(a: string, b: string): boolean {
  if (a === b) return true;
  // One stem is a full prefix of the other ("test"~"testing").
  if (a.length >= 4 && b.startsWith(a)) return true;
  if (b.length >= 4 && a.startsWith(b)) return true;
  // Otherwise only a shared 5-character stem counts ("consistency"~"consistent");
  // a 4-character overlap ("component"~"comparative") is not a capability match.
  return a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5);
}

export class AgentRegistry {
  private readonly profiles = new Map<AgentId, SpecialistProfile>();

  register(profile: SpecialistProfile): void {
    this.profiles.set(profile.id as AgentId, profile);
  }

  get(agentId: AgentId): SpecialistProfile {
    const p = this.profiles.get(agentId);
    if (!p) throw new Error(`Agent '${agentId}' is not registered`);
    return p;
  }

  has(agentId: AgentId): boolean {
    return this.profiles.has(agentId);
  }

  list(): SpecialistProfile[] {
    return [...this.profiles.values()];
  }

  describe(): CapabilityDescriptor[] {
    return this.list().map((p) => ({
      agent_id: p.id,
      name: p.name,
      role: p.role,
      expertise: [...p.domain_expertise],
      capabilities: [...p.capabilities],
      allowed_tools: [...p.allowed_tools],
      enabled: p.enabled,
      execution_limits: { ...p.execution_limits },
      prompt_version: p.prompt_version,
    }));
  }

  /**
   * Rank specialists for a task. Scoring: expertise keyword overlap
   * (weight 3) + capability overlap (weight 2) + responsibility overlap
   * (weight 1). Matching is stem-based ("verify" matches "verification",
   * "sources" matches "source evaluation"), so selection follows actual
   * capabilities, not name strings. Disabled agents and agents lacking
   * required tools are excluded, as is any agent whose score does not exceed
   * the threshold (`min_expertise_matches`, default 0), so the result may be
   * empty; `best` falls back to the first enabled agent when it is.
   */
  select(query: CapabilityQuery): SpecialistProfile[] {
    return this.score(query)
      .filter((s) => s.score > (query.min_expertise_matches ?? 0))
      .sort((a, b) => b.score - a.score)
      .map((s) => s.p);
  }

  /**
   * Stem-based scoring shared by `select` and `reassign`. `score` weights every
   * matched word (expertise 3, capabilities 2, responsibilities 1);
   * `capabilityScore` counts only expertise/capability matches, so a match made
   * of generic responsibility words alone ("with", "from", "that") can never
   * count as a capability overlap.
   */
  private score(query: CapabilityQuery): Array<{ p: SpecialistProfile; score: number; capabilityScore: number }> {
    const stems = textStems(query.text);
    return this.list()
      .filter((p) => p.enabled)
      .filter((p) =>
        (query.required_tools ?? []).every((t) => p.allowed_tools.includes(t)),
      )
      .map((p) => {
        let score = 0;
        const capStems = new Set<string>();
        const match = (phrase: string, weight: number): void => {
          const words = textStems(phrase);
          for (const w of words) for (const s of stems) if (stemEq(w, s)) {
            score += weight;
            if (weight > 1) capStems.add(s);
          }
        };
        for (const ex of p.domain_expertise) match(ex, 3);
        for (const cap of p.capabilities) match(cap, 2);
        for (const r of p.primary_responsibilities) match(r, 1);
        return { p, score, capabilityScore: capStems.size };
      });
  }

  /** Highest-scoring specialist with a guaranteed fallback (first enabled). */
  best(query: CapabilityQuery): SpecialistProfile {
    const [first] = this.select(query);
    if (first) return first;
    const any = this.list().find((p) => p.enabled);
    if (!any) throw new Error('Agent Registry has no enabled specialists');
    return any;
  }

  /**
   * Closest compatible specialist for a reassignment after a failure, or null.
   * Compatibility uses the same stem-based capability scoring as `select`:
   * the failing specialist's expertise/capabilities/responsibilities and the
   * task's own objective form the query, so an alternate is chosen by real
   * overlap ("verify" ~ "verification") rather than exact string equality.
   * Unlike `select`, a candidate must share at least two distinct
   * expertise/capability stems; generic responsibility words alone are not a
   * capability.
   * Disabled agents, agents already tried, and agents that do not hold every
   * required tool are excluded. No compatible candidate means a controlled
   * stop (null), never a fabricated profile.
   */
  reassign(
    taskAgentId: AgentId,
    exclude: ReadonlySet<string>,
    context?: { required_tools?: readonly string[]; text?: string },
  ): AgentId | null {
    const current = this.get(taskAgentId);
    const query: CapabilityQuery = {
      text: [
        context?.text ?? '',
        ...current.domain_expertise,
        ...current.capabilities,
        ...current.primary_responsibilities,
      ].join(' '),
      required_tools: [...(context?.required_tools ?? [])],
    };
    const tried = new Set<string>([taskAgentId, ...exclude]);
    // A real overlap needs two distinct expertise/capability stems
    // (capabilityScore >= 2); generic responsibility words alone are not a
    // capability and yield null (controlled stop) instead of an unsuitable
    // reassignment.
    const [alternate] = this.score(query)
      .filter((s) => !tried.has(s.p.id) && s.capabilityScore >= 2)
      .sort((a, b) => b.score - a.score);
    return alternate ? (alternate.p.id as AgentId) : null;
  }
}
