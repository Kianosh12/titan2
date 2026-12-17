/**
 * Engine registry: engines are looked up by id and version and can be replaced
 * without touching the runtime. Capability gates live here, not in the runtime.
 */
import type { CognitiveEngine, CognitiveEngineId, EngineContract } from './contracts.js';
import { cognitiveError, validateEngineContract } from './contracts.js';
import { CognitiveRuntimeError } from './errors.js';

export interface RegisterOptions {
  /** Register an engine that declares `uses_model_inference`. M2.2 core refuses these. */
  allowModelInference?: boolean;
  /** Register a non-deterministic engine. M2.2 core refuses these. */
  allowNondeterministic?: boolean;
  /** Register an engine with external side effects. M2.2 core refuses these. */
  allowExternalSideEffects?: boolean;
  /** Replace an existing engine with the same id and version instead of failing. */
  replace?: boolean;
}

export class CognitiveEngineRegistry {
  readonly #engines = new Map<string, CognitiveEngine<any, any>>();

  static key(engineId: CognitiveEngineId, version: string): string {
    return `${engineId}@${version}`;
  }

  register(engine: CognitiveEngine<any, any>, options: RegisterOptions = {}): this {
    const contract = validateEngineContract(engine.contract);
    if (contract.capabilities.uses_model_inference && !options.allowModelInference) {
      throw new CognitiveRuntimeError(
        cognitiveError(
          'model_inference_unavailable',
          `${contract.engine_id} declares model inference; M2.2 core runs deterministic engines only`,
        ),
      );
    }
    if (!contract.capabilities.deterministic && !options.allowNondeterministic) {
      throw new CognitiveRuntimeError(
        cognitiveError('nondeterministic_engine_rejected', `${contract.engine_id} does not declare deterministic behavior`),
      );
    }
    if (contract.capabilities.side_effects === 'declared_external' && !options.allowExternalSideEffects) {
      throw new CognitiveRuntimeError(
        cognitiveError('capability_unavailable', `${contract.engine_id} declares external side effects; M2.2 has no execution boundary for them`),
      );
    }
    const key = CognitiveEngineRegistry.key(contract.engine_id, contract.engine_version);
    if (this.#engines.has(key) && !options.replace) {
      throw new CognitiveRuntimeError(cognitiveError('engine_contract_invalid', `engine ${key} is already registered`));
    }
    this.#engines.set(key, engine);
    return this;
  }

  has(engineId: CognitiveEngineId): boolean {
    return [...this.#engines.values()].some((engine) => engine.contract.engine_id === engineId);
  }

  versions(engineId: CognitiveEngineId): string[] {
    return [...this.#engines.values()]
      .filter((engine) => engine.contract.engine_id === engineId)
      .map((engine) => engine.contract.engine_version)
      .sort();
  }

  get(engineId: CognitiveEngineId, version?: string): CognitiveEngine<any, any> | null {
    if (version) return this.#engines.get(CognitiveEngineRegistry.key(engineId, version)) ?? null;
    const candidates = [...this.#engines.values()].filter((engine) => engine.contract.engine_id === engineId);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.contract.engine_version < b.contract.engine_version ? 1 : -1));
    return candidates[0] ?? null;
  }

  require(engineId: CognitiveEngineId, version?: string): CognitiveEngine<any, any> {
    const engine = this.get(engineId, version);
    if (!engine) {
      throw new CognitiveRuntimeError(
        cognitiveError('engine_unavailable', `no ${engineId} engine registered${version ? ` at version ${version}` : ''}`),
      );
    }
    return engine;
  }

  contracts(): EngineContract[] {
    return [...this.#engines.values()].map((engine) => engine.contract).sort((a, b) => a.engine_id.localeCompare(b.engine_id));
  }

  /** A copy without the given engine ids; used to prove a missing engine fails loudly. */
  without(...engineIds: CognitiveEngineId[]): CognitiveEngineRegistry {
    const copy = new CognitiveEngineRegistry();
    for (const engine of this.#engines.values()) {
      if (!engineIds.includes(engine.contract.engine_id)) copy.register(engine, { replace: true });
    }
    return copy;
  }

  /** A copy that shares nothing mutable with this registry; used for substitution in one cycle. */
  clone(): CognitiveEngineRegistry {
    const copy = new CognitiveEngineRegistry();
    for (const engine of this.#engines.values()) copy.register(engine, { replace: true });
    return copy;
  }
}
