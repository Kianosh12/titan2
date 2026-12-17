/**
 * Phase 5 strategy intelligence.
 *
 * A strategy is a replaceable, versioned contract. It returns a score with a
 * reason and a small set of structural directives; it never builds the plan
 * itself, so new strategies do not need access to planning internals.
 */
import type { ResourceBudget, RiskLevel } from './contracts.js';
import { PLAN_LIMITS } from './contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const STRATEGY_CONTRACT_VERSION = '1.0.0' as const;

export interface StrategyContext {
  complexity: number;
  risk: RiskLevel;
  outcomes: number;
  capabilities: number;
  unresolved_uncertainties: number;
  calibrated_uncertainties: number;
  has_contradictions: boolean;
  requires_verification: boolean;
  prior_failures: number;
  resource_limits: ResourceBudget;
}

export interface StrategyDirectives {
  parallel_investigation: boolean;
  independent_replication: number;
  verification_nodes: number;
  critique_cycle: boolean;
  hypothesis_testing: boolean;
  risk_first: boolean;
  recovery_nodes: number;
}

export interface StrategyAdvice {
  score: number;
  reason: string;
  directives: StrategyDirectives;
}

export interface PlanningStrategy {
  strategy_id: string;
  version: string;
  description: string;
  recommend(context: StrategyContext): StrategyAdvice;
}

export const DEFAULT_DIRECTIVES: StrategyDirectives = {
  parallel_investigation: false,
  independent_replication: 0,
  verification_nodes: 1,
  critique_cycle: false,
  hypothesis_testing: false,
  risk_first: false,
  recovery_nodes: 0,
};

function advice(score: number, reason: string, directives: Partial<StrategyDirectives> = {}): StrategyAdvice {
  return {
    score: Math.round(Math.max(0, Math.min(1, score)) * 100) / 100,
    reason,
    directives: { ...DEFAULT_DIRECTIVES, ...directives },
  };
}

export function builtinStrategies(): PlanningStrategy[] {
  return [
    {
      strategy_id: 'sequential',
      version: '1.0.0',
      description: 'one ordered chain of work; lowest coordination cost',
      recommend: (context) => advice(0.55 + (1 - context.complexity) * 0.3, 'low coordination cost suits simple missions'),
    },
    {
      strategy_id: 'parallel_investigation',
      version: '1.0.0',
      description: 'independent investigation streams that meet at synthesis',
      recommend: (context) =>
        advice(0.4 + Math.min(0.5, context.outcomes * 0.12) + (context.unresolved_uncertainties > 1 ? 0.15 : 0), 'several outcome streams can run independently', {
          parallel_investigation: true,
          independent_replication: Math.min(2, context.unresolved_uncertainties),
        }),
    },
    {
      strategy_id: 'divide_and_conquer',
      version: '1.0.0',
      description: 'split a complex objective into capability-bound subtrees',
      recommend: (context) => advice(0.35 + context.complexity * 0.55, 'complexity rewards decomposition', { parallel_investigation: context.complexity > 0.6 }),
    },
    {
      strategy_id: 'hypothesis_testing',
      version: '1.0.0',
      description: 'competing hypotheses with explicit tests',
      recommend: (context) =>
        advice(context.has_contradictions ? 0.9 : 0.3 + context.unresolved_uncertainties * 0.15, 'uncertainty benefits from explicit hypotheses', {
          hypothesis_testing: true,
          verification_nodes: 2,
        }),
    },
    {
      strategy_id: 'evidence_first',
      version: '1.0.0',
      description: 'gather original evidence before committing to a solution',
      recommend: (context) => advice(0.35 + context.unresolved_uncertainties * 0.2 + (context.risk === 'high' ? 0.2 : 0), 'risk and uncertainty call for evidence before action', { risk_first: true }),
    },
    {
      strategy_id: 'critique_revision',
      version: '1.0.0',
      description: 'produce, critique, then revise before acceptance',
      recommend: (context) => advice(context.requires_verification ? 0.8 : 0.4, 'verification criteria justify a critique cycle', { critique_cycle: true, verification_nodes: 2 }),
    },
    {
      strategy_id: 'consensus_contradiction',
      version: '1.0.0',
      description: 'independent findings kept even when they conflict',
      recommend: (context) =>
        advice(context.has_contradictions ? 0.95 : 0.25, 'active contradictions require independent replication', {
          parallel_investigation: true,
          independent_replication: 2,
          verification_nodes: 2,
        }),
    },
    {
      strategy_id: 'specialist_delegation',
      version: '1.0.0',
      description: 'hand bounded work to capability-matched specialists',
      recommend: (context) => advice(0.3 + context.capabilities * 0.15, 'many capability needs reward delegation'),
    },
    {
      strategy_id: 'risk_first',
      version: '1.0.0',
      description: 'resolve the highest-risk unknowns before anything else',
      recommend: (context) => advice(context.risk === 'high' ? 0.9 : 0.3, 'high risk requires risk-first ordering', { risk_first: true, recovery_nodes: context.risk === 'high' ? 1 : 0 }),
    },
    {
      strategy_id: 'incremental_verification',
      version: '1.0.0',
      description: 'verify each increment instead of one final gate',
      recommend: (context) => advice(context.requires_verification ? 0.75 : 0.45, 'verification applies per increment', { verification_nodes: Math.min(3, 1 + context.outcomes) }),
    },
    {
      strategy_id: 'recovery_oriented',
      version: '1.0.0',
      description: 'assume failures and keep explicit recovery paths',
      recommend: (context) => advice(0.3 + context.prior_failures * 0.2 + (context.risk === 'high' ? 0.25 : 0), 'prior failures and risk justify recovery nodes', { recovery_nodes: 1 }),
    },
  ];
}

function validateStrategy(strategy: PlanningStrategy): PlanningStrategy {
  if (typeof strategy.strategy_id !== 'string' || !/^[a-z][a-z0-9_]{1,40}$/.test(strategy.strategy_id)) throw new HierarchyError('invalid_contract', 'strategy_id must be snake_case');
  if (typeof strategy.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(strategy.version)) throw new HierarchyError('invalid_contract', 'strategy version must be semver');
  if (typeof strategy.recommend !== 'function') throw new HierarchyError('invalid_contract', 'strategy must implement recommend');
  return strategy;
}

export class StrategyRegistry {
  readonly #strategies = new Map<string, PlanningStrategy>();

  constructor(initial: readonly PlanningStrategy[] = []) {
    for (const strategy of initial) this.register(strategy);
  }

  register(strategy: PlanningStrategy): void {
    validateStrategy(strategy);
    const existing = this.#strategies.get(strategy.strategy_id);
    if (existing !== undefined) throw new HierarchyError('invalid_contract', `strategy ${strategy.strategy_id} is already registered`);
    if (this.#strategies.size >= 64) throw new HierarchyError('limit_exceeded', 'strategy registry is full');
    this.#strategies.set(strategy.strategy_id, strategy);
  }

  get(strategyId: string): PlanningStrategy | null {
    return this.#strategies.get(strategyId) ?? null;
  }

  list(): PlanningStrategy[] {
    return [...this.#strategies.values()].sort((a, b) => (a.strategy_id < b.strategy_id ? -1 : 1));
  }
}

export interface RankedStrategy {
  strategy_id: string;
  version: string;
  score: number;
  reason: string;
  directives: StrategyDirectives;
}

export function rankStrategies(registry: StrategyRegistry, context: StrategyContext, max = PLAN_LIMITS.max_candidates - 1): RankedStrategy[] {
  const limit = Math.max(1, Math.min(PLAN_LIMITS.max_candidates - 1, max));
  return registry
    .list()
    .map((strategy) => {
      const result = strategy.recommend(context);
      const score = Math.round(Math.max(0, Math.min(1, result.score)) * 100) / 100;
      return { strategy_id: strategy.strategy_id, version: strategy.version, score, reason: result.reason, directives: result.directives };
    })
    .sort((a, b) => (b.score === a.score ? (a.strategy_id < b.strategy_id ? -1 : 1) : b.score - a.score))
    .slice(0, limit);
}

export function contextFromBrief(input: {
  complexity: number;
  risk: RiskLevel;
  outcomes: number;
  capabilities: number;
  unresolved_uncertainties: number;
  calibrated_uncertainties: number;
  has_contradictions: boolean;
  requires_verification: boolean;
  prior_failures: number;
  resource_limits: ResourceBudget;
}): StrategyContext {
  return { ...input };
}
