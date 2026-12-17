import type { AgentDefinition } from '../contracts/agent.js';
import { validateAgentDefinition } from '../contracts/agent.js';
import { ValidationError } from '../errors.js';
import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';
import { Registry } from './registry.js';
import type { SkillRegistry } from './skill-registry.js';
import type { ToolRegistry } from './tool-registry.js';
import type { ModelRegistry } from './model-registry.js';
import type { SubAgentRegistry } from './subagent-registry.js';
import type { ResourceRegistry } from './resource-registry.js';

export interface ReferenceRegistries {
  skills?: SkillRegistry;
  tools?: ToolRegistry;
  models?: ModelRegistry;
  subagents?: SubAgentRegistry;
  resources?: ResourceRegistry;
}

export class AgentRegistry extends Registry<AgentDefinition> {
  constructor() {
    super({
      collection: 'AgentRegistry',
      idOf: (agent) => agent.agent_id,
      validate: validateAgentDefinition,
    });
  }

  byDomain(domain: string): AgentDefinition[] {
    return this.list({ domain });
  }

  bySkill(skillId: string): AgentDefinition[] {
    return this.list().filter((agent) => agent.skill_ids.includes(skillId as never));
  }

  byCapability(capabilityId: string): AgentDefinition[] {
    return this.list().filter((agent) => agent.capability_ids.includes(capabilityId as never));
  }

  /** Cross-registry referential integrity: an agent may not point at a missing skill/tool/model. */
  linkReferences(agent: AgentDefinition, registries: ReferenceRegistries): void {
    const issues: IssueList = [];
    for (const skillId of agent.skill_ids) {
      if (registries.skills && !registries.skills.has(skillId)) {
        issues.push({ path: '$.skill_ids', message: `unknown skill ${skillId}` });
      }
    }
    for (const toolId of agent.tool_ids) {
      if (registries.tools && !registries.tools.has(toolId)) {
        issues.push({ path: '$.tool_ids', message: `unknown tool ${toolId}` });
      }
    }
    for (const modelId of agent.model_policy.preferred_model_ids) {
      if (registries.models && !registries.models.has(modelId)) {
        issues.push({ path: '$.model_policy.preferred_model_ids', message: `unknown model ${modelId}` });
      }
    }
    for (const subagentId of agent.subagent_ids) {
      if (registries.subagents && !registries.subagents.has(subagentId)) {
        issues.push({ path: '$.subagent_ids', message: `unknown subagent ${subagentId}` });
      }
    }
    for (const resourceId of agent.resource_ids) {
      if (registries.resources && !registries.resources.has(resourceId)) {
        issues.push({ path: '$.resource_ids', message: `unknown resource ${resourceId}` });
      }
    }
    finish(`AgentRegistry:${agent.agent_id}`, issues);
  }
}
