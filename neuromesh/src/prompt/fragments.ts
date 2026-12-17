import type { PromptDirective, PromptLayer, PromptLayerKey } from './layers.js';
import { PROMPT_LAYERS } from './layers.js';
import { NotFoundError, ValidationError } from '../errors.js';
import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';

export interface PromptFragment {
  fragment_id: string;
  layer: PromptLayerKey;
  version: string;
  content: string;
  directives?: PromptDirective[];
}

export interface FragmentBinding {
  fragment_id: string;
  version: string;
  layer?: PromptLayerKey;
  required?: boolean;
}

const SOURCE_KIND: Record<PromptLayerKey, PromptLayer['source']['kind']> = {
  global_constitution: 'constitution',
  cognitive_runtime: 'runtime',
  unit_policy: 'unit',
  team_instructions: 'team',
  agent_identity: 'agent',
  task_instructions: 'mission',
  skill_instructions: 'skill',
  tool_policy: 'tool',
  output_contract: 'contract',
  evaluation_criteria: 'contract',
};

/**
 * Skill and tool fragments are authored once and referenced by bindings, so the
 * same instruction never appears twice in a rendered prompt.
 */
export class FragmentRegistry {
  readonly #fragments = new Map<string, PromptFragment>();

  register(fragment: PromptFragment): void {
    const issues: IssueList = [];
    if (!fragment.fragment_id.trim()) issues.push({ path: '$.fragment_id', message: 'must be non-empty' });
    if (!PROMPT_LAYERS[fragment.layer]) issues.push({ path: '$.layer', message: 'unknown prompt layer' });
    if (!fragment.version.trim()) issues.push({ path: '$.version', message: 'must be non-empty' });
    if (!fragment.content.trim()) issues.push({ path: '$.content', message: 'must be non-empty' });
    finish(`PromptFragment ${fragment.fragment_id}`, issues);

    const key = `${fragment.fragment_id}@${fragment.version}`;
    if (this.#fragments.has(key)) {
      throw new ValidationError(`PromptFragment ${key}`, [{ path: '$.fragment_id', message: 'duplicate fragment version' }]);
    }
    this.#fragments.set(key, { ...fragment, directives: fragment.directives ?? [] });
  }

  get(fragmentId: string, version: string): PromptFragment {
    const fragment = this.#fragments.get(`${fragmentId}@${version}`);
    if (!fragment) throw new NotFoundError('PromptFragment', `${fragmentId}@${version}`);
    return fragment;
  }

  has(fragmentId: string, version: string): boolean {
    return this.#fragments.has(`${fragmentId}@${version}`);
  }

  size(): number {
    return this.#fragments.size;
  }

  /**
   * Expands bindings into layers, merging fragments that share a layer while
   * preserving binding order. A required binding with no fragment fails closed.
   */
  resolve(bindings: readonly FragmentBinding[]): PromptLayer[] {
    const merged = new Map<PromptLayerKey, { contents: string[]; directives: PromptDirective[]; sources: Set<string> }>();
    for (const [index, binding] of bindings.entries()) {
      const exists = this.has(binding.fragment_id, binding.version);
      if (!exists && binding.required === false) continue;
      const fragment = this.get(binding.fragment_id, binding.version);
      if (!exists) {
        throw new ValidationError('FragmentBinding', [
          { path: `$[${index}]`, message: `required fragment ${binding.fragment_id}@${binding.version} is missing` },
        ]);
      }
      if (binding.layer && binding.layer !== fragment.layer) {
        throw new ValidationError('FragmentBinding', [
          {
            path: `$[${index}].layer`,
            message: `binding declares "${binding.layer}" but fragment ${fragment.fragment_id} is layer "${fragment.layer}"`,
          },
        ]);
      }
      const bucket = merged.get(fragment.layer) ?? { contents: [], directives: [], sources: new Set<string>() };
      bucket.contents.push(fragment.content);
      bucket.directives.push(...(fragment.directives ?? []));
      bucket.sources.add(`${fragment.fragment_id}@${fragment.version}`);
      merged.set(fragment.layer, bucket);
    }
    return [...merged.entries()].map(([layer, bucket]) => ({
      key: layer,
      source: {
        kind: SOURCE_KIND[layer],
        id: [...bucket.sources].sort().join(','),
        version: '1',
      },
      trust: PROMPT_LAYERS[layer].trust,
      content: bucket.contents.join('\n\n'),
      directives: bucket.directives,
    }));
  }
}
