import type { Resource } from '../contracts/resource.js';
import { resourceAvailable, validateResource } from '../contracts/resource.js';
import { Registry } from './registry.js';

export class ResourceRegistry extends Registry<Resource> {
  constructor() {
    super({
      collection: 'ResourceRegistry',
      idOf: (resource) => resource.resource_id,
      validate: validateResource,
    });
  }

  available(): Resource[] {
    return this.list().filter(resourceAvailable);
  }

  byKind(kind: Resource['kind']): Resource[] {
    return this.list().filter((resource) => resource.kind === kind);
  }
}
