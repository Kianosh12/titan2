import type { AgentDefinition } from '../contracts/agent.js';
import type { BrainContract } from '../contracts/brain.js';
import { validateBrainHierarchy } from '../contracts/brain.js';
import type { OrganizationalUnit } from '../contracts/unit.js';
import type { Team } from '../contracts/team.js';
import type { SkillDefinition } from '../contracts/skill.js';
import type { SubAgentContract } from '../contracts/subagent.js';
import type { ToolContract } from '../contracts/tool.js';
import type { Resource } from '../contracts/resource.js';
import { ValidationError } from '../errors.js';
import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';

export type OrgNodeKind = 'unit' | 'team' | 'brain' | 'agent' | 'skill' | 'subagent' | 'tool' | 'resource';

export interface OrgNode {
  kind: OrgNodeKind;
  id: string;
  label: string;
}

export type OrgRelation =
  | 'contains'
  | 'member_of'
  | 'supervises'
  | 'owns'
  | 'provides'
  | 'requires'
  | 'uses'
  | 'delegates'
  | 'depends_on';

export interface OrgEdge {
  from: string;
  to: string;
  relation: OrgRelation;
}

/**
 * The organization graph is the single source of truth for "who owns whom and
 * who may use what". It indexes definitions that already passed their own
 * contract validators; it adds hierarchy invariants on top.
 */
export class OrganizationGraph {
  readonly nodes = new Map<string, OrgNode>();
  readonly edges: OrgEdge[] = [];
  readonly units = new Map<string, OrganizationalUnit>();
  readonly teams = new Map<string, Team>();
  readonly brains = new Map<string, BrainContract>();
  readonly agents = new Map<string, AgentDefinition>();
  readonly skills = new Map<string, SkillDefinition>();
  readonly subagents = new Map<string, SubAgentContract>();
  readonly tools = new Map<string, ToolContract>();
  readonly resources = new Map<string, Resource>();

  addBrain(brain: BrainContract): void {
    this.#addNode({ kind: 'brain', id: brain.brain_id, label: brain.name });
    this.brains.set(brain.brain_id, brain);
    for (const unitId of brain.scope.unit_ids) this.#edge(brain.brain_id, unitId, 'supervises');
    for (const teamId of brain.scope.team_ids) this.#edge(brain.brain_id, teamId, 'supervises');
    for (const agentId of brain.owned_agent_ids) this.#edge(brain.brain_id, agentId, 'owns');
  }

  addUnit(unit: OrganizationalUnit): void {
    this.#addNode({ kind: 'unit', id: unit.unit_id, label: unit.name });
    this.units.set(unit.unit_id, unit);
    if (unit.parent_unit_id) this.#edge(unit.parent_unit_id, unit.unit_id, 'contains');
    this.#edge(unit.brain_id, unit.unit_id, 'supervises');
    for (const teamId of unit.team_ids) this.#edge(unit.unit_id, teamId, 'contains');
    for (const agentId of unit.agent_ids) this.#edge(unit.unit_id, agentId, 'contains');
    for (const skillId of unit.skill_ids) this.#edge(unit.unit_id, skillId, 'provides');
    for (const resourceId of unit.resource_ids) this.#edge(unit.unit_id, resourceId, 'uses');
  }

  addTeam(team: Team): void {
    this.#addNode({ kind: 'team', id: team.team_id, label: team.name });
    this.teams.set(team.team_id, team);
    this.#edge(team.unit_id, team.team_id, 'contains');
    this.#edge(team.brain_id, team.team_id, 'supervises');
    for (const agentId of team.member_agent_ids) this.#edge(team.team_id, agentId, 'member_of');
    for (const skillId of team.shared_skill_ids) this.#edge(team.team_id, skillId, 'provides');
    for (const toolId of team.shared_tool_ids) this.#edge(team.team_id, toolId, 'uses');
  }

  addAgent(agent: AgentDefinition): void {
    this.#addNode({ kind: 'agent', id: agent.agent_id, label: agent.name });
    this.agents.set(agent.agent_id, agent);
    for (const skillId of agent.skill_ids) this.#edge(agent.agent_id, skillId, 'requires');
    for (const toolId of agent.tool_ids) this.#edge(agent.agent_id, toolId, 'uses');
    for (const subagentId of agent.subagent_ids) this.#edge(agent.agent_id, subagentId, 'delegates');
    for (const resourceId of agent.resource_ids) this.#edge(agent.agent_id, resourceId, 'uses');
  }

  addSkill(skill: SkillDefinition): void {
    this.#addNode({ kind: 'skill', id: skill.skill_id, label: skill.name });
    this.skills.set(skill.skill_id, skill);
    for (const dependency of skill.dependency_ids) this.#edge(skill.skill_id, dependency.skill_id, 'depends_on');
    for (const toolId of skill.tool_ids) this.#edge(skill.skill_id, toolId, 'uses');
  }

  addSubAgent(subagent: SubAgentContract): void {
    this.#addNode({ kind: 'subagent', id: subagent.subagent_id, label: subagent.name });
    this.subagents.set(subagent.subagent_id, subagent);
    this.#edge(subagent.parent.id, subagent.subagent_id, 'delegates');
  }

  addTool(tool: ToolContract): void {
    this.#addNode({ kind: 'tool', id: tool.tool_id, label: tool.name });
    this.tools.set(tool.tool_id, tool);
  }

  addResource(resource: Resource): void {
    this.#addNode({ kind: 'resource', id: resource.resource_id, label: resource.name });
    this.resources.set(resource.resource_id, resource);
  }

  #addNode(node: OrgNode): void {
    const existing = this.nodes.get(node.id);
    if (existing && existing.kind !== node.kind) {
      throw new ValidationError('OrganizationGraph', [
        { path: node.id, message: `id already registered as ${existing.kind}` },
      ]);
    }
    this.nodes.set(node.id, node);
  }

  #edge(from: string, to: string, relation: OrgRelation): void {
    this.edges.push({ from, to, relation });
  }

  outbound(id: string, relation: OrgRelation): string[] {
    return this.edges.filter((edge) => edge.from === id && edge.relation === relation).map((edge) => edge.to);
  }

  inbound(id: string, relation: OrgRelation): string[] {
    return this.edges.filter((edge) => edge.to === id && edge.relation === relation).map((edge) => edge.from);
  }

  unitAncestors(unitId: string): OrganizationalUnit[] {
    const ancestors: OrganizationalUnit[] = [];
    const seen = new Set<string>([unitId]);
    let current = this.units.get(unitId);
    while (current?.parent_unit_id) {
      if (seen.has(current.parent_unit_id)) break;
      seen.add(current.parent_unit_id);
      const parent = this.units.get(current.parent_unit_id);
      if (!parent) break;
      ancestors.push(parent);
      current = parent;
    }
    return ancestors;
  }

  teamsOfUnit(unitId: string, includeDescendants = true): Team[] {
    const teams = new Map<string, Team>();
    const collect = (id: string) => {
      for (const teamId of this.outbound(id, 'contains')) {
        const team = this.teams.get(teamId);
        if (team) teams.set(teamId, team);
      }
    };
    collect(unitId);
    if (includeDescendants) {
      const visited = new Set([unitId]);
      const queue = [unitId];
      while (queue.length > 0) {
        const id = queue.shift()!;
        for (const childId of this.outbound(id, 'contains')) {
          if (this.teams.has(childId) || visited.has(childId)) continue;
          visited.add(childId);
          collect(childId);
          queue.push(childId);
        }
      }
    }
    return [...teams.values()];
  }

  agentsOfUnit(unitId: string): AgentDefinition[] {
    const ids = new Set<string>();
    const unit = this.units.get(unitId);
    if (unit) for (const agentId of unit.agent_ids) ids.add(agentId);
    for (const team of this.teamsOfUnit(unitId)) {
      for (const agentId of team.member_agent_ids) ids.add(agentId);
    }
    return [...ids].map((id) => this.agents.get(id)).filter((agent): agent is AgentDefinition => agent !== undefined);
  }

  agentsOfTeam(teamId: string): AgentDefinition[] {
    const team = this.teams.get(teamId);
    if (!team) return [];
    return team.member_agent_ids
      .map((id) => this.agents.get(id))
      .filter((agent): agent is AgentDefinition => agent !== undefined);
  }

  teamsOfAgent(agentId: string): Team[] {
    return this.inbound(agentId, 'member_of')
      .map((teamId) => this.teams.get(teamId))
      .filter((team): team is Team => team !== undefined);
  }

  owningBrain(agentId: string): BrainContract | undefined {
    for (const team of this.teamsOfAgent(agentId)) {
      const brain = this.brains.get(team.brain_id);
      if (brain) return brain;
    }
    for (const unit of this.units.values()) {
      if (unit.agent_ids.includes(agentId as never)) {
        const brain = this.brains.get(unit.brain_id);
        if (brain) return brain;
      }
    }
    return undefined;
  }

  effectiveSkills(agentId: string): SkillDefinition[] {
    const ids = new Set<string>();
    const agent = this.agents.get(agentId);
    if (agent) for (const id of agent.skill_ids) ids.add(id);
    for (const team of this.teamsOfAgent(agentId)) {
      for (const id of team.shared_skill_ids) ids.add(id);
      const unit = this.units.get(team.unit_id);
      if (unit) {
        for (const id of unit.skill_ids) ids.add(id);
        for (const ancestor of this.unitAncestors(unit.unit_id)) {
          for (const id of ancestor.skill_ids) ids.add(id);
        }
      }
    }
    return [...ids]
      .map((id) => this.skills.get(id))
      .filter((skill): skill is SkillDefinition => skill !== undefined);
  }

  effectiveTools(agentId: string): ToolContract[] {
    const ids = new Set<string>();
    const agent = this.agents.get(agentId);
    if (agent) for (const id of agent.tool_ids) ids.add(id);
    for (const team of this.teamsOfAgent(agentId)) {
      for (const id of team.shared_tool_ids) ids.add(id);
    }
    for (const skill of this.effectiveSkills(agentId)) {
      for (const id of skill.tool_ids) ids.add(id);
    }
    return [...ids].map((id) => this.tools.get(id)).filter((tool): tool is ToolContract => tool !== undefined);
  }

  subagentsOf(agentId: string): SubAgentContract[] {
    return this.outbound(agentId, 'delegates')
      .map((id) => this.subagents.get(id))
      .filter((subagent): subagent is SubAgentContract => subagent !== undefined);
  }

  /**
   * Structural checks that only make sense across definitions: hierarchy
   * cycles, missing owners, ownership conflicts, dangling references.
   */
  validate(): void {
    const issues: IssueList = [];
    validateBrainHierarchy([...this.brains.values()]);
    for (const unit of this.units.values()) {
      if (unit.parent_unit_id) {
        const seen = new Set([unit.unit_id]);
        let current: OrganizationalUnit | undefined = unit;
        while (current?.parent_unit_id) {
          if (seen.has(current.parent_unit_id)) {
            issues.push({ path: unit.unit_id, message: 'unit hierarchy contains a cycle' });
            break;
          }
          seen.add(current.parent_unit_id);
          current = this.units.get(current.parent_unit_id);
          if (!current) {
            issues.push({ path: unit.unit_id, message: `unknown parent unit ${unit.parent_unit_id}` });
            break;
          }
        }
      }
      if (!this.brains.has(unit.brain_id)) issues.push({ path: unit.unit_id, message: `unknown brain ${unit.brain_id}` });
    }
    for (const team of this.teams.values()) {
      if (!this.units.has(team.unit_id)) issues.push({ path: team.team_id, message: `unknown unit ${team.unit_id}` });
      const brain = this.brains.get(team.brain_id);
      if (!brain) issues.push({ path: team.team_id, message: `unknown brain ${team.brain_id}` });
      else if (brain.type !== 'team') issues.push({ path: team.team_id, message: 'a team must be governed by a team brain' });
      for (const agentId of team.member_agent_ids) {
        if (!this.agents.has(agentId)) issues.push({ path: team.team_id, message: `unknown agent ${agentId}` });
      }
    }
    for (const agent of this.agents.values()) {
      for (const skillId of agent.skill_ids) {
        if (!this.skills.has(skillId)) issues.push({ path: agent.agent_id, message: `unknown skill ${skillId}` });
      }
      const owningBrains = new Set<string>();
      for (const brain of this.brains.values()) {
        if (brain.owned_agent_ids.includes(agent.agent_id)) owningBrains.add(brain.brain_id);
      }
      if (owningBrains.size > 1) {
        issues.push({ path: agent.agent_id, message: `owned by multiple brains: ${[...owningBrains].join(', ')}` });
      }
    }
    for (const subagent of this.subagents.values()) {
      if (!this.nodes.has(subagent.parent.id)) {
        issues.push({ path: subagent.subagent_id, message: `unknown parent ${subagent.parent.id}` });
      }
      for (const toolId of subagent.allowed_tool_ids) {
        if (!this.tools.has(toolId)) issues.push({ path: subagent.subagent_id, message: `unknown tool ${toolId}` });
      }
    }
    for (const skill of this.skills.values()) {
      for (const dependency of skill.dependency_ids) {
        if (!this.skills.has(dependency.skill_id)) {
          issues.push({ path: skill.skill_id, message: `unknown dependency ${dependency.skill_id}` });
        }
      }
    }
    finish('OrganizationGraph', issues);
  }
}
