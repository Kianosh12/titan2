import type { PromptLayer, PromptLayerKey, TrustLevel } from './layers.js';
import { PROMPT_LAYER_KEYS, PROMPT_LAYERS, trustRank } from './layers.js';
import { ValidationError } from '../errors.js';

export class PromptBudgetError extends Error {
  readonly code = 'prompt_budget_exceeded';

  constructor(protectedChars: number, maxChars: number) {
    super(
      `protected prompt layers need ${protectedChars} characters but the budget is ${maxChars}; ` +
        'a constitution may never be truncated',
    );
    this.name = 'PromptBudgetError';
  }
}

export interface RenderOptions {
  max_chars: number;
  include_provenance?: boolean;
}

export interface RenderedSection {
  key: PromptLayerKey;
  trust: TrustLevel;
  chars: number;
  source: string;
  truncated: boolean;
}

export interface IgnoredDirective {
  layer: PromptLayerKey;
  key: string;
  value: string;
  reason: 'lower_trust' | 'lower_precedence' | 'duplicate';
}

export interface RenderedPrompt {
  text: string;
  fingerprint: string;
  sections: RenderedSection[];
  omitted_layers: PromptLayerKey[];
  ignored_directives: IgnoredDirective[];
  directives: Record<string, string>;
  total_chars: number;
}

function neutralizeUntrusted(content: string): string {
  return content
    .split('\n')
    .map((line) => `| ${line}`)
    .join('\n')
    .replace(/<\/untrusted>/gi, '<\\/untrusted>');
}

function resolveDirectives(layers: readonly PromptLayer[]): {
  directives: Record<string, string>;
  ignored: IgnoredDirective[];
} {
  const winners = new Map<string, { value: string; trust: TrustLevel; layer: PromptLayerKey }>();
  const ignored: IgnoredDirective[] = [];
  const ordered = [...layers].sort((a, b) => PROMPT_LAYERS[a.key].precedence - PROMPT_LAYERS[b.key].precedence);
  for (const layer of ordered) {
    for (const directive of layer.directives ?? []) {
      if (layer.trust === 'untrusted' && !directive.key.startsWith('context.')) {
        ignored.push({ layer: layer.key, key: directive.key, value: directive.value, reason: 'lower_trust' });
        continue;
      }
      const current = winners.get(directive.key);
      if (!current) {
        winners.set(directive.key, { value: directive.value, trust: layer.trust, layer: layer.key });
        continue;
      }
      const sameLayer = current.layer === layer.key;
      if (sameLayer) {
        if (current.value !== directive.value) {
          ignored.push({ layer: layer.key, key: directive.key, value: directive.value, reason: 'duplicate' });
        }
        continue;
      }
      const challengerRank = trustRank(layer.trust);
      const winnerRank = trustRank(current.trust);
      if (challengerRank > winnerRank) {
        ignored.push({ layer: current.layer, key: directive.key, value: current.value, reason: 'lower_trust' });
        winners.set(directive.key, { value: directive.value, trust: layer.trust, layer: layer.key });
      } else {
        ignored.push({
          layer: layer.key,
          key: directive.key,
          value: directive.value,
          reason: challengerRank < winnerRank ? 'lower_trust' : 'lower_precedence',
        });
      }
    }
  }
  const directives: Record<string, string> = {};
  for (const key of [...winners.keys()].sort()) directives[key] = winners.get(key)!.value;
  return { directives, ignored };
}

function fingerprint(text: string): string {
  // FNV-1a 64-bit: a deterministic, dependency-free content fingerprint
  // (not a cryptographic digest; prompts are not signed in Phase 1).
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function validateLayers(layers: readonly PromptLayer[]): void {
  const issues: { path: string; message: string }[] = [];
  const seen = new Set<string>();
  for (const [index, layer] of layers.entries()) {
    const meta = PROMPT_LAYERS[layer.key];
    if (!meta) {
      issues.push({ path: `$[${index}].key`, message: `unknown layer "${String(layer.key)}"` });
      continue;
    }
    if (seen.has(layer.key)) issues.push({ path: `$[${index}].key`, message: `layer "${layer.key}" appears twice` });
    seen.add(layer.key);
    if (layer.trust !== meta.trust) {
      issues.push({
        path: `$[${index}].trust`,
        message: `layer "${layer.key}" must be "${meta.trust}", received "${layer.trust}"`,
      });
    }
    if (typeof layer.content !== 'string' || layer.content.trim().length === 0) {
      issues.push({ path: `$[${index}].content`, message: 'must be non-empty' });
    }
  }
  if (issues.length > 0) throw new ValidationError('PromptLayers', issues);
}

/**
 * Deterministic renderer. Identical inputs always produce identical text and
 * fingerprint. Order is fixed by PROMPT_LAYER_KEYS, directives resolve by trust
 * then precedence, protected layers are never truncated, and when the budget is
 * tight the lowest-precedence unprotected layers are dropped first.
 */
export function renderPrompt(layers: readonly PromptLayer[], options: RenderOptions): RenderedPrompt {
  validateLayers(layers);
  if (!Number.isInteger(options.max_chars) || options.max_chars < 1) {
    throw new ValidationError('RenderOptions', [{ path: '$.max_chars', message: 'must be a positive integer' }]);
  }

  const ordered = [...layers].sort((a, b) => PROMPT_LAYERS[a.key].precedence - PROMPT_LAYERS[b.key].precedence);
  const { directives, ignored } = resolveDirectives(ordered);

  const header = [
    '# NeuroMesh prompt',
    ...Object.entries(directives).map(([key, value]) => `directive:${key}=${value}`),
  ].join('\n');

  const protectedChars = ordered
    .filter((layer) => PROMPT_LAYERS[layer.key].protected)
    .reduce((sum, layer) => sum + layer.content.length + 80, 0);
  if (protectedChars + header.length > options.max_chars) {
    throw new PromptBudgetError(protectedChars + header.length, options.max_chars);
  }

  const candidateLayers = [...ordered];
  const omitted: PromptLayerKey[] = [];
  const sections: RenderedSection[] = [];
  const budgetFor = (layer: PromptLayer) => PROMPT_LAYERS[layer.key].protected;

  const build = (candidates: PromptLayer[]): { text: string; sections: RenderedSection[] } => {
    const body = candidates
      .map((layer) => {
        const content =
          layer.trust === 'untrusted'
            ? `<untrusted source="${layer.source.kind}:${layer.source.id}">\n${neutralizeUntrusted(layer.content)}\n</untrusted>`
            : layer.content;
        return `\n## ${PROMPT_LAYERS[layer.key].precedence}. ${layer.key}\nsource: ${layer.source.kind}:${layer.source.id}@${layer.source.version}\ntrust: ${layer.trust}\n\n${content}`;
      })
      .join('\n');
    return { text: `${header}${body}`, sections: bodySections(candidates) };
  };

  let rendered = build(candidateLayers);
  while (rendered.text.length > options.max_chars) {
    let dropIndex = -1;
    for (let index = candidateLayers.length - 1; index >= 0; index -= 1) {
      const candidate = candidateLayers[index]!;
      if (!budgetFor(candidate)) {
        dropIndex = index;
        break;
      }
    }
    if (dropIndex === -1) throw new PromptBudgetError(rendered.text.length, options.max_chars);
    const [dropped] = candidateLayers.splice(dropIndex, 1);
    omitted.unshift(dropped!.key);
    rendered = build(candidateLayers);
  }
  sections.push(...rendered.sections);

  return {
    text: rendered.text,
    fingerprint: fingerprint(rendered.text),
    sections,
    omitted_layers: omitted,
    ignored_directives: ignored,
    directives,
    total_chars: rendered.text.length,
  };
}

function bodySections(layers: readonly PromptLayer[]): RenderedSection[] {
  return layers.map((layer) => ({
    key: layer.key,
    trust: layer.trust,
    chars: layer.content.length,
    source: `${layer.source.kind}:${layer.source.id}@${layer.source.version}`,
    truncated: false,
  }));
}

export { PROMPT_LAYER_KEYS };
