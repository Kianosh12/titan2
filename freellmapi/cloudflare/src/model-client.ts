/**
 * Model client for the orchestrator — routes one non-streaming chat completion
 * over the same D1 pool and provider endpoints as /v1/chat/completions, with
 * the tool-calling mode applied by the universal adapter.
 */

import { candidateModels, keyForPlatform, recordRequest, recordCooldown } from './chat';
import { unsealKey } from './crypto';
import { endpointFor } from './providers';
import {
  buildUpstreamRequest,
  parseNativeResponse,
  parseFallbackResponse,
  type AdapterParseResult,
  type NativeToolCall,
  type ToolCallMode,
} from './providers/adapter';
import type { ToolDefinition } from './tools/protocol';

export interface CallModelOptions {
  db: D1Database;
  env: { ENCRYPTION_KEY?: string; CLOUDFLARE_ACCOUNT_ID?: string };
  messages: unknown[];
  tools: ToolDefinition[];
  mode: ToolCallMode;
  requestedModel: string | null;
  timeoutMs?: number;
  /** Injectable transport (tests pass a fake; production uses global fetch). */
  fetchImpl?: typeof fetch;
  /**
   * Run cancellation. Combined with the per-request timeout so an aborted run
   * stops the in-flight provider fetch instead of waiting it out.
   */
  signal?: AbortSignal;
}

export interface CallModelResult {
  platform: string;
  model_id: string;
  parse: AdapterParseResult;
  rawContent: string | null;
  usage: { prompt_tokens: number; completion_tokens: number };
  usedFallback: boolean;
}

export class ModelCallError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Completion ceiling applied when the caller does not set one. It must match
 * what the Free Chat path allows upstream — a lower cap here makes reasoning
 * models spend the entire budget on hidden reasoning tokens and return a
 * truncated (`finish_reason: "length"`) response with empty content, which
 * surfaced as "specialist returned an empty response".
 */
const DEFAULT_MAX_TOKENS = 32768;

export async function callModelWithTools(opts: CallModelOptions): Promise<CallModelResult> {
  const { db, env } = opts;
  const candidates = await candidateModels(db, opts.requestedModel);
  if (candidates.length === 0) {
    throw new ModelCallError('No enabled model with a usable key matched the request', 404);
  }

  let lastError: ModelCallError = new ModelCallError('No candidate model could be called', 502);

  for (const candidate of candidates.slice(0, 3)) {
    if (opts.signal?.aborted) throw new ModelCallError('cancelled: run aborted before a provider call', 499);
    const keyRow = await keyForPlatform(db, candidate.platform);
    if (!keyRow) {
      lastError = new ModelCallError(`No usable key for platform '${candidate.platform}' (missing, disabled or in rate-limit cooldown)`, 503);
      continue;
    }
    let providerKey: string;
    try {
      providerKey = await unsealKey(keyRow, env.ENCRYPTION_KEY);
    } catch {
      lastError = new ModelCallError('Stored provider key could not be decrypted (check ENCRYPTION_KEY)', 503);
      continue;
    }
    const endpoint = endpointFor(candidate.platform, env.CLOUDFLARE_ACCOUNT_ID);
    if (!endpoint) {
      lastError = new ModelCallError(`Platform '${candidate.platform}' has no endpoint mapping`, 503);
      continue;
    }

    const { body, usedFallback } = buildUpstreamRequest(opts.messages, opts.tools, opts.mode, candidate.model_id);
    const doFetch = opts.fetchImpl ?? fetch;
    const started = Date.now();
    // Run cancellation and the per-request timeout both have to stop the
    // transport; either one aborting ends this fetch for real.
    const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 120_000);
    const fetchSignal = opts.signal ? anySignal([opts.signal, timeoutSignal]) : timeoutSignal;
    let upstream: Response | null = null;
    let detail = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        upstream = await doFetch(`${endpoint.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${providerKey}`,
            ...(endpoint.extraHeaders ?? {}),
          },
          body: JSON.stringify({ max_tokens: DEFAULT_MAX_TOKENS, ...body }),
          signal: fetchSignal,
        });
      } catch (err) {
        // An aborted run must not be retried on the next candidate.
        if (opts.signal?.aborted) throw new ModelCallError('cancelled: run aborted during the provider call', 499);
        lastError = new ModelCallError(`Upstream fetch failed for ${candidate.model_id}: ${err instanceof Error ? err.message : 'network error'}`, 502);
        upstream = null;
        // Timeouts and connection resets are usually transient — one bounded
        // retry on the same candidate before falling through to the next one.
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          continue;
        }
        break;
      }
      if (upstream.ok) break;
      detail = (await upstream.text()).slice(0, 300);
      // freemodel's engine answers transient congestion with a 400 whose body
      // asks the client to "retry shortly" — one bounded retry on the same
      // candidate resolves it without burning the candidate list.
      if (attempt < 2 && upstream.status === 400 && /retry shortly/i.test(detail)) {
        await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        continue;
      }
      break;
    }
    if (upstream === null) continue;

    if (!upstream.ok) {
      if (upstream.status === 429 || upstream.status >= 500) {
        await recordCooldown(db, candidate.platform, candidate.model_id, keyRow.id);
      }
      await recordRequest(db, candidate.platform, candidate.model_id, keyRow.id, upstream.status === 429 ? 'rate_limited' : 'upstream_error', { input: 0, output: 0 }, Date.now() - started, `HTTP ${upstream.status}: ${detail}`);
      lastError = new ModelCallError(`Provider returned HTTP ${upstream.status}: ${detail}`, upstream.status === 429 ? 502 : upstream.status);
      continue;
    }

    const json = (await upstream.json()) as {
      choices?: { finish_reason?: string | null; message?: { tool_calls?: { id: string; function: { name: string; arguments: string } }[]; content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = json.choices?.[0];
    const message = choice?.message ?? { content: null as string | null };
    const nativeCalls: NativeToolCall[] = (message.tool_calls ?? []).map((c) => ({
      id: c.id,
      name: c.function.name,
      arguments: c.function.arguments,
    }));
    const usage = { prompt_tokens: json.usage?.prompt_tokens ?? 0, completion_tokens: json.usage?.completion_tokens ?? 0 };
    await recordRequest(db, candidate.platform, candidate.model_id, keyRow.id, 'ok', { input: usage.prompt_tokens, output: usage.completion_tokens }, Date.now() - started, null);

    // A truncated response (finish_reason "length") with neither content nor
    // tool calls means the provider spent the budget without emitting usable
    // output (typically hidden reasoning tokens). That is retryable
    // congestion-like behaviour, not a legitimate empty answer: report it as
    // an HTTP-level failure so the normal bounded retry / candidate rotation
    // runs, instead of bubbling up as an empty specialist response.
    const hasToolCalls = nativeCalls.length > 0;
    const hasContent = typeof message.content === 'string' && message.content.length > 0;
    if (choice?.finish_reason === 'length' && !hasToolCalls && !hasContent) {
      const reason = `Provider returned a truncated response with no usable output (finish_reason=length, completion_tokens=${usage.completion_tokens})`;
      lastError = new ModelCallError(reason, 502);
      continue;
    }

    if (usedFallback) {
      const text = message.content ?? '';
      const parsed = parseFallbackResponse(text);
      if (!parsed.ok) {
        throw new ModelCallError(`Fallback tool-call response failed validation: ${parsed.error}`, 502);
      }
      return { platform: candidate.platform, model_id: candidate.model_id, parse: parsed.result, rawContent: text, usage, usedFallback };
    }
    return {
      platform: candidate.platform,
      model_id: candidate.model_id,
      parse: parseNativeResponse({ tool_calls: nativeCalls, content: message.content ?? null }),
      rawContent: message.content ?? null,
      usage,
      usedFallback: false,
    };
  }

  throw lastError;
}

/** One signal that aborts as soon as any input does (no AbortSignal.any dependency). */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const listeners = new Map<AbortSignal, () => void>();
  const forward = (signal: AbortSignal) => {
    for (const [s, listener] of listeners) s.removeEventListener('abort', listener);
    listeners.clear();
    controller.abort(signal.reason);
  };
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
    const listener = () => forward(signal);
    listeners.set(signal, listener);
    signal.addEventListener('abort', listener, { once: true });
  }
  return controller.signal;
}
