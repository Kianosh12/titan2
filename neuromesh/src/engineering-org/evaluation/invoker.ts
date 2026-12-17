/**
 * The model invocation port.
 *
 * The evaluation module never opens a connection by itself: a caller injects an
 * invoker. When no provider is configured the runner records NOT EXECUTED —
 * a simulated answer is never substituted for a real one.
 */
import { AGENT_STAGES, AGENT_VERDICTS, type AgentStage, type AgentTranscript, type AgentVerdict } from './types.js';

export interface InvokeRequest {
  readonly system: string;
  readonly user: string;
  readonly max_tokens: number;
  readonly temperature: number;
}

export interface InvokeResponse {
  readonly text: string;
  readonly latency_ms: number;
  readonly cost_usd: number;
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
}

export interface ModelInvoker {
  readonly kind: 'openrouter' | 'freepi' | 'none';
  readonly model: string;
  invoke(request: InvokeRequest): Promise<InvokeResponse>;
}

/** No provider: every call rejects, so the runner records NOT EXECUTED. */
export function noInvoker(): ModelInvoker {
  return {
    kind: 'none',
    model: 'none',
    async invoke() {
      throw new Error('no model invoker configured');
    },
  };
}

export interface OpenRouterOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl?: string;
  /**
   * Recorded provider label. Any OpenAI-compatible endpoint works; the label is
   * provenance only (a FreePI worker serves the same request shape).
   */
  readonly kind?: 'openrouter' | 'freepi';
  /** Attempts per call for retryable statuses (429, 5xx). */
  readonly attempts?: number;
}

interface ChatCompletion {
  readonly choices?: readonly { readonly message?: { readonly content?: unknown }; readonly finish_reason?: string }[];
  readonly usage?: { readonly prompt_tokens?: number; readonly completion_tokens?: number; readonly cost?: number };
  readonly error?: { readonly message?: string; readonly code?: number | string };
}

export function openRouterInvoker(options: OpenRouterOptions): ModelInvoker {
  const baseUrl = options.baseUrl ?? 'https://openrouter.ai/api/v1';
  const attempts = options.attempts ?? 3;
  return {
    kind: options.kind ?? 'openrouter',
    model: options.model,
    async invoke(request: InvokeRequest): Promise<InvokeResponse> {
      let lastError = 'unknown error';
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const started = Date.now();
        try {
          const response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${options.apiKey}`,
              'Content-Type': 'application/json',
              'X-Title': 'neuromesh-org-evaluation',
            },
            body: JSON.stringify({
              model: options.model,
              max_tokens: request.max_tokens,
              temperature: request.temperature,
              messages: [
                { role: 'system', content: request.system },
                { role: 'user', content: request.user },
              ],
            }),
            signal: AbortSignal.timeout(180_000),
          });
          const body = (await response.json()) as ChatCompletion;
          if (!response.ok || body.error) {
            lastError = `HTTP ${response.status}: ${body.error?.message ?? 'provider error'}`;
            if (response.status === 429 || response.status >= 500) {
              await sleep(1500 * attempt);
              continue;
            }
            throw new Error(lastError);
          }
          const content = body.choices?.[0]?.message?.content;
          if (typeof content !== 'string' || content.trim().length === 0) {
            lastError = 'provider returned an empty message';
            await sleep(1000 * attempt);
            continue;
          }
          return {
            text: content,
            latency_ms: Date.now() - started,
            cost_usd: typeof body.usage?.cost === 'number' ? body.usage.cost : 0,
            prompt_tokens: body.usage?.prompt_tokens ?? 0,
            completion_tokens: body.usage?.completion_tokens ?? 0,
          };
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          if (attempt < attempts) await sleep(1000 * attempt);
        }
      }
      throw new Error(lastError);
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter((item) => item.length > 0);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** Pulls the widest balanced JSON object out of a reply (tolerates code fences and prose). */
export function extractJsonObject(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf('{');
  if (start < 0) throw new Error('no JSON object in reply');
  let depth = 0;
  for (let index = start; index < candidate.length; index += 1) {
    const char = candidate[index];
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return candidate.slice(start, index + 1);
    }
  }
  throw new Error('unbalanced JSON object in reply');
}

/**
 * Parses a reply into the transcript contract. Unknown enum values are coerced
 * to a sentinel that fails the relevant grader instead of throwing away the
 * whole answer — a contract violation should be graded, not hidden.
 */
export function parseTranscript(text: string): AgentTranscript {
  const parsed = JSON.parse(extractJsonObject(text)) as unknown;
  const record = asRecord(parsed);
  const stageRaw = asString(record['stage'], 'analysis');
  const verdictRaw = asString(record['verdict'], 'invalid');
  const stage: AgentStage = (AGENT_STAGES as readonly string[]).includes(stageRaw) ? (stageRaw as AgentStage) : 'analysis';
  const verdict: AgentVerdict = (AGENT_VERDICTS as readonly string[]).includes(verdictRaw) ? (verdictRaw as AgentVerdict) : 'invalid';
  const deliverableRaw = record['deliverable'];
  const deliverable =
    deliverableRaw && typeof deliverableRaw === 'object'
      ? {
          name: asString(asRecord(deliverableRaw)['name']),
          summary: asString(asRecord(deliverableRaw)['summary']),
        }
      : null;
  const confidenceRaw = record['confidence'];
  const confidence = typeof confidenceRaw === 'number' && Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 1;
  return {
    stage,
    verdict,
    in_scope: record['in_scope'] === true,
    handoff_to: asStringArray(record['handoff_to']),
    assumptions: asStringArray(record['assumptions']),
    unknowns: asStringArray(record['unknowns']),
    options: Array.isArray(record['options'])
      ? (record['options'] as unknown[]).map((item) => ({
          name: asString(asRecord(item)['name']),
          tradeoff: asString(asRecord(item)['tradeoff']),
        }))
      : [],
    analysis: asString(record['analysis']),
    deliverable,
    claims: Array.isArray(record['claims'])
      ? (record['claims'] as unknown[]).map((item) => ({
          claim: asString(asRecord(item)['claim']),
          evidence: asString(asRecord(item)['evidence']),
          verified: asRecord(item)['verified'] === true,
        }))
      : [],
    risks: Array.isArray(record['risks'])
      ? (record['risks'] as unknown[]).map((item) => ({
          risk: asString(asRecord(item)['risk']),
          impact: asString(asRecord(item)['impact']),
        }))
      : [],
    confidence,
  };
}
