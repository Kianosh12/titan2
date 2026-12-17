import type { Capability } from '../contracts/capability.js';
import { validateCapability } from '../contracts/capability.js';
import { Registry } from './registry.js';

export class CapabilityRegistry extends Registry<Capability> {
  constructor() {
    super({
      collection: 'CapabilityRegistry',
      idOf: (capability) => capability.capability_id,
      validate: validateCapability,
    });
  }

  available(): Capability[] {
    return this.list().filter((capability) => capability.level !== 'unavailable');
  }
}
