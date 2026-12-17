/**
 * Re-exports the role helpers the scenario builder needs, keeping the
 * evaluation module's import graph acyclic and its catalog access explicit.
 */
import { SUB_AGENT_SCOPES } from '../roles.js';

export { CORE_ROLES, coreAgentId, coreInputs, coreOutputs, coreProcess, specialtySlug } from '../roles.js';

export function subAgentScopes() {
  return SUB_AGENT_SCOPES;
}
