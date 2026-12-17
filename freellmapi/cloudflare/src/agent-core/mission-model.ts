/**
 * Shared model plumbing for Phase C mission analysis and specification
 * generation: JSON extraction, a bounded retry loop and a typed error that
 * carries the validation reason.
 *
 * No second routing path: it calls the same PlannerModelCaller (the Shared
 * Gateway) the Task Planner already uses.
 */

import { extractJson } from './planner';
import type { PlannerModelCaller } from './planner';

export type MissionStage = 'brief' | 'specification';

export interface MissionGeneration {
  usage: { prompt_tokens: number; completion_tokens: number };
  model_id: string;
  platform: string;
  attempts: number;
}

export class MissionGenerationError extends Error {
  constructor(
    readonly stage: MissionStage,
    readonly attempts: number,
    readonly reason: string,
  ) {
    super(`mission ${stage} generation failed after ${attempts} attempt(s): ${reason}`);
    this.name = 'MissionGenerationError';
  }
}

export type ParseOutcome<T> = { ok: true; value: T; warnings?: string[] } | { ok: false; reason: string };

/**
 * Call the model until the response parses and validates, up to `maxAttempts`.
 * Each retry re-sends the same user message plus the exact rejection reason and
 * the caller's corrective instruction, so a malformed answer is corrected
 * instead of silently accepted. Usage accumulates across attempts.
 */
export async function generateMissionJson<T>(params: {
  stage: MissionStage;
  model: PlannerModelCaller;
  system: string;
  user: string;
  requestedModel: string | null;
  maxAttempts: number;
  parse: (raw: unknown) => ParseOutcome<T>;
  corrective: (reason: string) => string;
}): Promise<{ value: T; warnings: string[] } & MissionGeneration> {
  const attemptsLimit = Math.max(1, Math.trunc(params.maxAttempts));
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  let model_id = '';
  let platform = '';
  let lastReason = 'no attempt was made';
  let user = params.user;

  for (let attempt = 1; attempt <= attemptsLimit; attempt += 1) {
    let content: string;
    try {
      const res = await params.model.complete({ system: params.system, user, requestedModel: params.requestedModel });
      content = res.content;
      usage.prompt_tokens += res.usage.prompt_tokens;
      usage.completion_tokens += res.usage.completion_tokens;
      model_id = res.model_id;
      platform = res.platform;
    } catch (err) {
      lastReason = `model call failed: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }

    let raw: unknown;
    try {
      raw = extractJson(content);
    } catch (err) {
      lastReason = `response is not a JSON object: ${err instanceof Error ? err.message : String(err)}`;
      user = `${params.user}\n\nYour previous answer was rejected: ${lastReason}\n${params.corrective(lastReason)}`;
      continue;
    }

    const parsed = params.parse(raw);
    if (parsed.ok) {
      return { value: parsed.value, warnings: parsed.warnings ?? [], usage, model_id, platform, attempts: attempt };
    }
    lastReason = parsed.reason;
    user = `${params.user}\n\nYour previous answer was rejected: ${lastReason}\n${params.corrective(lastReason)}`;
  }

  throw new MissionGenerationError(params.stage, attemptsLimit, lastReason);
}

/** Trimmed, non-empty strings from an unknown model output value. */
export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

/** Lowercase word stems used for goal grounding checks. */
export function stemSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 4)
      .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w)),
  );
}

/**
 * Whether a restated goal shares wording with the request. A brief whose goal
 * shares nothing is reported as a warning (the user's goal may have been
 * replaced); it is not silently accepted as grounded.
 */
export function goalSharesRequestWording(goal: string, request: string): boolean {
  const goalStems = stemSet(goal);
  for (const stem of stemSet(request)) if (goalStems.has(stem)) return true;
  return false;
}
