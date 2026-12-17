import { describe, it, expect } from 'vitest';
import { buildUpstreamRequest } from '../src/providers/adapter';

describe('buildUpstreamRequest', () => {
  const messages = [{ role: 'user', content: 'hi' }];

  it('omits tools and tool_choice when no tools are available', () => {
    const { body, usedFallback } = buildUpstreamRequest(messages, [], 'auto', 'deepseek-v4.1-flash');
    expect(usedFallback).toBe(false);
    expect('tools' in body).toBe(false);
    expect('tool_choice' in body).toBe(false);
  });

  it('still includes tools and tool_choice when tools exist', () => {
    const { body } = buildUpstreamRequest(messages, [{ id: 'hash', description: 'hash text', parameters: {}, permission: 'open', allowed_agents: [] }], 'auto', null);
    expect(body.tools).toHaveLength(1);
    expect(body.tool_choice).toBe('auto');
  });
});
