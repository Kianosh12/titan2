import type { ToolContract } from '../contracts/tool.js';
import { validateTool } from '../contracts/tool.js';
import { Registry } from './registry.js';

export class ToolRegistry extends Registry<ToolContract> {
  constructor() {
    super({
      collection: 'ToolRegistry',
      idOf: (tool) => tool.tool_id,
      validate: validateTool,
    });
  }

  available(): ToolContract[] {
    return this.list().filter((tool) => tool.availability === 'available' || tool.availability === 'degraded');
  }

  requiresApproval(toolId: string): boolean {
    return this.get(toolId).access.requires_approval;
  }
}
