import type { ModelContract } from '../contracts/model.js';
import { validateModel } from '../contracts/model.js';
import { Registry } from './registry.js';

export class ModelRegistry extends Registry<ModelContract> {
  constructor() {
    super({
      collection: 'ModelRegistry',
      idOf: (model) => model.model_id,
      validate: validateModel,
    });
  }

  /** Models that may be selected now: availability is part of the contract. */
  selectable(): ModelContract[] {
    return this.list().filter((model) => model.availability === 'available' || model.availability === 'degraded');
  }

  withCapability(capability: string): ModelContract[] {
    return this.selectable().filter((model) => model.capabilities.analysis_levels.includes(capability));
  }
}
