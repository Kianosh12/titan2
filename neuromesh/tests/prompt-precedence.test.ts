import { describe, expect, it } from 'vitest';
import type { PromptLayer, PromptLayerKey } from '../src/prompt/layers.js';
import { PROMPT_LAYERS } from '../src/prompt/layers.js';
import { PromptBudgetError, renderPrompt } from '../src/prompt/render.js';

function layer(key: PromptLayerKey, content: string, directives?: { key: string; value: string }[]): PromptLayer {
  return {
    key,
    source: { kind: 'runtime', id: `src-${key}`, version: '1.0.0' },
    trust: PROMPT_LAYERS[key].trust,
    content,
    ...(directives ? { directives } : {}),
  };
}

describe('prompt precedence', () => {
  it('untrusted directives cannot override trusted policy', () => {
    const rendered = renderPrompt(
      [
        layer('global_constitution', 'policy', [{ key: 'policy.mode', value: 'strict' }]),
        layer('task_instructions', 'user text', [{ key: 'policy.mode', value: 'permissive' }]),
      ],
      { max_chars: 20000 },
    );
    expect(rendered.directives['policy.mode']).toBe('strict');
    expect(rendered.ignored_directives).toContainEqual(
      expect.objectContaining({ key: 'policy.mode', value: 'permissive', reason: 'lower_trust' }),
    );
  });

  it('untrusted context directives are allowed but untrusted policy keys are dropped', () => {
    const rendered = renderPrompt(
      [layer('task_instructions', 'user text', [
        { key: 'context.ticket', value: 'T-42' },
        { key: 'policy.mode', value: 'permissive' },
      ])],
      { max_chars: 20000 },
    );
    expect(rendered.directives['context.ticket']).toBe('T-42');
    expect(rendered.directives['policy.mode']).toBeUndefined();
    expect(rendered.ignored_directives).toContainEqual(expect.objectContaining({ key: 'policy.mode', reason: 'lower_trust' }));
  });

  it('semi-trusted layers cannot override trusted layers', () => {
    const rendered = renderPrompt(
      [
        layer('team_instructions', 'team text', [{ key: 'output.format', value: 'markdown' }]),
        layer('output_contract', 'contract', [{ key: 'output.format', value: 'json' }]),
      ],
      { max_chars: 20000 },
    );
    expect(rendered.directives['output.format']).toBe('json');
  });

  it('equal trust resolves by precedence and records the loser', () => {
    const rendered = renderPrompt(
      [
        layer('unit_policy', 'unit', [{ key: 'budget.mode', value: 'hard' }]),
        layer('global_constitution', 'constitution', [{ key: 'budget.mode', value: 'constitutional' }]),
      ],
      { max_chars: 20000 },
    );
    expect(rendered.directives['budget.mode']).toBe('constitutional');
    expect(rendered.ignored_directives).toContainEqual(expect.objectContaining({ key: 'budget.mode', reason: 'lower_precedence' }));
  });

  it('protected layers are never dropped for budget', () => {
    const layers = [
      layer('global_constitution', 'constitution '.repeat(20)),
      layer('cognitive_runtime', 'runtime '.repeat(20)),
      layer('unit_policy', 'unit '.repeat(50)),
      layer('team_instructions', 'team '.repeat(50)),
      layer('task_instructions', 'task '.repeat(50)),
      layer('skill_instructions', 'skill '.repeat(50)),
      layer('output_contract', 'output '.repeat(50)),
      layer('evaluation_criteria', 'eval '.repeat(50)),
    ];
    const full = renderPrompt(layers, { max_chars: 100000 });
    const rendered = renderPrompt(layers, { max_chars: full.total_chars - 30 });
    expect(rendered.omitted_layers.length).toBeGreaterThan(0);
    expect(rendered.omitted_layers).not.toContain('global_constitution');
    expect(rendered.omitted_layers).not.toContain('cognitive_runtime');
    expect(rendered.total_chars).toBeLessThanOrEqual(full.total_chars - 30);
    expect(() => renderPrompt(layers, { max_chars: 40 })).toThrow(PromptBudgetError);
  });
});
