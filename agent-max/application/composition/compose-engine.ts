/**
 * Composition root (spec 5.9). Builds a fully wired NoraEngine from a
 * configuration and injected adapters. Nothing else in the module wires
 * concrete implementations together.
 */

import type { EventBus } from '../../engine/events/event-bus.js'
import type { AgentStore, EventRecordStore, ExecutionStore, PersonalBotStore } from '../../engine/contracts/stores.js'
import type { AgentRuntime } from '../../engine/contracts/runtime.js'
import type { ModelProvider } from '../../engine/contracts/model-provider.js'
import type { ToolProvider } from '../../engine/contracts/tool-provider.js'
import type { EngineConfiguration } from '../../engine/contracts/engine-configuration.js'
import { DEFAULT_ENGINE_CONFIGURATION, validateEngineConfiguration } from '../../engine/contracts/engine-configuration.js'
import type { NoraEngineDependencies } from '../../engine/core/engine-core.js'
import { NoraEngine } from '../../engine/core/engine-core.js'
import { PersonalBotService } from '../bots/personal-bot-service.js'

export interface CompositionRequest {
  readonly configuration?: Partial<EngineConfiguration>
  readonly eventBus: EventBus
  readonly agentStore: AgentStore
  readonly executionStore: ExecutionStore
  readonly eventRecordStore?: EventRecordStore
  readonly personalBotStore?: PersonalBotStore
  readonly runtime?: AgentRuntime
  readonly modelProvider?: ModelProvider
  readonly toolProvider?: ToolProvider
}

export interface ComposedEngine {
  readonly engine: NoraEngine
  readonly configuration: EngineConfiguration
  /** Present only when a PersonalBotStore was injected (Phase 2). */
  readonly personalBots?: PersonalBotService
}

/**
 * Merges configuration, validates it and returns the composed engine.
 * Adapters stay swappable: swapping a store never touches the engine.
 */
export function composeEngine(request: CompositionRequest): ComposedEngine {
  const configuration: EngineConfiguration = {
    ...DEFAULT_ENGINE_CONFIGURATION,
    ...(request.configuration ?? {}),
  }
  validateEngineConfiguration(configuration)
  const deps: NoraEngineDependencies = {
    eventBus: request.eventBus,
    agentStore: request.agentStore,
    executionStore: request.executionStore,
    ...(request.eventRecordStore !== undefined && { eventRecordStore: request.eventRecordStore }),
    ...(request.runtime !== undefined && { runtime: request.runtime }),
    ...(request.modelProvider !== undefined && { modelProvider: request.modelProvider }),
    ...(request.toolProvider !== undefined && { toolProvider: request.toolProvider }),
  }
  const engine = NoraEngine.create(configuration, deps)
  return {
    engine,
    configuration,
    ...(request.personalBotStore !== undefined && {
      personalBots: new PersonalBotService({ engine, agentStore: request.agentStore, botStore: request.personalBotStore }),
    }),
  }
}
