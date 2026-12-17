/**
 * Universal Tool Calling Adapter — isolates provider differences from the
 * orchestrator. Every FreeLLM platform is served through its OpenAI-compatible
 * endpoint, so native function calling maps to the standard format here; models
 * without native FC go through the structured JSON fallback, which is strictly
 * validated before anything executes.
 */

import { listTools } from '../tools/registry';
import type { ToolDefinition, ToolCallRequest } from '../tools/protocol';

export type ToolCallMode = 'auto' | 'native' | 'json';

/** OpenAI wire format for a requested tool. */
export interface ProviderTool {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}

export function toolsToProviderFormat(tools: ToolDefinition[]): ProviderTool[] {
  return tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.id,
      description: t.description,
      parameters: { type: 'object', properties: t.parameters, required: Object.entries(t.parameters).filter(([, p]) => p.required).map(([n]) => n) },
    },
  }));
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface AdapterParseResult {
  toolCalls: { call_id: string; tool_id: string; arguments: Record<string, unknown> }[];
  content: string | null;
}

/** Maps a native OpenAI-compatible response to the standard format. */
export function parseNativeResponse(message: { tool_calls?: NativeToolCall[]; content?: string | null }): AdapterParseResult {
  const toolCalls = (message.tool_calls ?? []).map((c) => {
    let args: Record<string, unknown> = {};
    try {
      const parsed = c.arguments ? JSON.parse(c.arguments) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
    } catch {
      args = { __unparsed_arguments: c.arguments ?? '' };
    }
    return { call_id: c.id, tool_id: c.name, arguments: args };
  });
  return { toolCalls, content: message.content ?? null };
}

const FALLBACK_INSTRUCTIONS = `You can use tools. When you need a tool, respond with ONLY a JSON object (no prose, no code fences) of the shape:
{"tool_calls":[{"tool_id":"<tool id>","arguments":{<structured arguments>}}]}
When you have enough information to answer, respond with ONLY: {"final":"<your answer>"}.
Available tools:
`;

/** Structured fallback prompt for models without native function calling. */
export function buildFallbackPrompt(tools: ToolDefinition[]): string {
  return (
    FALLBACK_INSTRUCTIONS +
    tools.map((t) => `- ${t.id}: ${t.description} args: ${JSON.stringify(t.parameters)}`).join('\n')
  );
}

/** Validates and maps a fallback-model text response into the standard format. */
export function parseFallbackResponse(text: string): { ok: true; result: AdapterParseResult } | { ok: false; error: string } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return { ok: false, error: 'No JSON object found in fallback response' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    return { ok: false, error: `Fallback response is not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (typeof parsed !== 'object' || parsed === null) return { ok: false, error: 'Fallback response must be a JSON object' };
  const obj = parsed as Record<string, unknown>;

  if (typeof obj.final === 'string') {
    return { ok: true, result: { toolCalls: [], content: obj.final } };
  }

  if (!Array.isArray(obj.tool_calls)) {
    return { ok: false, error: 'Fallback response must contain either "final" or "tool_calls"' };
  }
  const toolCalls: AdapterParseResult['toolCalls'] = [];
  for (const [i, raw] of obj.tool_calls.entries()) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: `tool_calls[${i}] must be an object` };
    const call = raw as Record<string, unknown>;
    if (typeof call.tool_id !== 'string' || call.tool_id.length === 0) {
      return { ok: false, error: `tool_calls[${i}].tool_id must be a non-empty string` };
    }
    let args: Record<string, unknown> = {};
    if (call.arguments !== undefined) {
      if (typeof call.arguments !== 'object' || call.arguments === null || Array.isArray(call.arguments)) {
        return { ok: false, error: `tool_calls[${i}].arguments must be an object` };
      }
      args = call.arguments as Record<string, unknown>;
    }
    toolCalls.push({ call_id: `fallback-${crypto.randomUUID()}`, tool_id: call.tool_id, arguments: args });
  }
  return { ok: true, result: { toolCalls, content: typeof obj.content === 'string' ? obj.content : null } };
}

/** Request shape passed to the upstream /chat/completions call. */
export interface UpstreamChatRequest {
  messages: unknown[];
  tools?: ProviderTool[];
  tool_choice?: 'auto';
}

export function buildUpstreamRequest(
  baseMessages: unknown[],
  tools: ToolDefinition[],
  mode: ToolCallMode,
  requestedModel: string | null,
): { body: UpstreamChatRequest; usedFallback: boolean } {
  const withModel = requestedModel ? { model: requestedModel } : {};
  if (mode === 'json') {
    return {
      body: { messages: [...baseMessages, { role: 'system', content: buildFallbackPrompt(tools) }], ...withModel },
      usedFallback: true,
    };
  }
  return {
    body: {
      messages: baseMessages,
      ...(tools.length > 0 ? { tools: toolsToProviderFormat(tools), tool_choice: 'auto' as const } : {}),
      ...withModel,
    },
    usedFallback: false,
  };
}

/** Standard assistant tool-call messages appended to the conversation. */
export function toolResultMessages(calls: ToolCallRequest[], results: { call_id: string; record: unknown }[]): unknown[] {
  const assistantMsg = {
    role: 'assistant' as const,
    content: null,
    tool_calls: calls.map((c) => ({
      id: c.call_id,
      type: 'function' as const,
      function: { name: c.tool_id, arguments: JSON.stringify(c.arguments) },
    })),
  };
  const resultMsgs = results.map((r) => ({
    role: 'tool' as const,
    tool_call_id: r.call_id,
    content: JSON.stringify(r.record),
  }));
  return [assistantMsg, ...resultMsgs];
}

export { listTools };
