/**
 * The ten prompt layers, in precedence order (1 = highest). Lower numbers win
 * conflicts; untrusted content can never override a trusted policy layer.
 * This file is data only — rendering lives in prompt/render.ts.
 */
export const PROMPT_LAYER_KEYS = [
  'global_constitution',
  'cognitive_runtime',
  'unit_policy',
  'team_instructions',
  'agent_identity',
  'task_instructions',
  'skill_instructions',
  'tool_policy',
  'output_contract',
  'evaluation_criteria',
] as const;
export type PromptLayerKey = (typeof PROMPT_LAYER_KEYS)[number];

export const TRUST_LEVELS = ['trusted', 'semi_trusted', 'untrusted'] as const;
export type TrustLevel = (typeof TRUST_LEVELS)[number];

export interface PromptLayerMeta {
  readonly key: PromptLayerKey;
  readonly precedence: number;
  readonly trust: TrustLevel;
  readonly protected: boolean;
  readonly budget_share: number;
}

export const PROMPT_LAYERS: Readonly<Record<PromptLayerKey, PromptLayerMeta>> = {
  global_constitution: { key: 'global_constitution', precedence: 1, trust: 'trusted', protected: true, budget_share: 0.1 },
  cognitive_runtime: { key: 'cognitive_runtime', precedence: 2, trust: 'trusted', protected: true, budget_share: 0.08 },
  unit_policy: { key: 'unit_policy', precedence: 3, trust: 'trusted', protected: false, budget_share: 0.08 },
  team_instructions: { key: 'team_instructions', precedence: 4, trust: 'semi_trusted', protected: false, budget_share: 0.1 },
  agent_identity: { key: 'agent_identity', precedence: 5, trust: 'trusted', protected: false, budget_share: 0.2 },
  task_instructions: { key: 'task_instructions', precedence: 6, trust: 'untrusted', protected: false, budget_share: 0.12 },
  skill_instructions: { key: 'skill_instructions', precedence: 7, trust: 'semi_trusted', protected: false, budget_share: 0.12 },
  tool_policy: { key: 'tool_policy', precedence: 8, trust: 'trusted', protected: false, budget_share: 0.06 },
  output_contract: { key: 'output_contract', precedence: 9, trust: 'trusted', protected: false, budget_share: 0.09 },
  evaluation_criteria: { key: 'evaluation_criteria', precedence: 10, trust: 'trusted', protected: false, budget_share: 0.05 },
};

export const MANDATORY_AGENT_LAYERS: readonly PromptLayerKey[] = [
  'agent_identity',
  'output_contract',
  'evaluation_criteria',
];

export interface LayerSource {
  kind: 'constitution' | 'runtime' | 'unit' | 'team' | 'agent' | 'mission' | 'skill' | 'tool' | 'contract';
  id: string;
  version: string;
}

export interface PromptDirective {
  key: string;
  value: string;
}

export interface PromptLayer {
  key: PromptLayerKey;
  source: LayerSource;
  trust: TrustLevel;
  content: string;
  directives?: PromptDirective[];
}

export function isPromptLayerKey(value: string): value is PromptLayerKey {
  return (PROMPT_LAYER_KEYS as readonly string[]).includes(value);
}

export function trustRank(trust: TrustLevel): number {
  return trust === 'trusted' ? 2 : trust === 'semi_trusted' ? 1 : 0;
}
