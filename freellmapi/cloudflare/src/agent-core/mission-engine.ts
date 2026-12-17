/**
 * Mission Engine (Phase C) — the single entry point that runs
 * Request → Mission Analysis → Brief → Validation → Specification →
 * Validation, and returns documents ready for the existing planner.
 *
 * It composes the Brief and Specification generators; validators stay in the
 * Phase B contracts. Brief/Spec failure surfaces as a typed error with the
 * exact reasons — an incomplete specification is never handed to planning.
 *
 * Out of scope here (later phases): task graph design (D), full supervisor
 * lifecycle (E), persistence/evidence (F), UI (G), adaptive replanning (H).
 */

import { BriefGenerator } from './mission-analysis';
import { SpecificationGenerator } from './mission-specification';
import { MissionGenerationError, type MissionGeneration } from './mission-model';
import { validateMissionDocuments, type MissionBrief, type Specification } from './mission-contracts';
import type { PlannerModelCaller } from './planner';

export interface MissionEngineOptions {
  /** Model used for both stages unless a stage-specific one is given (existing routing). */
  requestedModel?: string | null;
  analysisModel?: string | null;
  specificationModel?: string | null;
  maxAttempts?: number;
  now?: () => Date;
  missionId?: () => string;
  /** What the mission's tools can actually do, stated to the brief and specification stages. */
  capabilities?: string;
}

export interface MissionPreparation {
  mission_id: string;
  brief: MissionBrief;
  specification: Specification;
  warnings: string[];
  usage: { prompt_tokens: number; completion_tokens: number };
  generations: { brief: MissionGeneration; specification: MissionGeneration };
}

export class MissionPreparationError extends Error {
  constructor(
    message: string,
    readonly stage: 'brief' | 'specification',
    readonly reasons: string[],
    readonly brief: MissionBrief | null,
  ) {
    super(message);
    this.name = 'MissionPreparationError';
  }
}

export class MissionEngine {
  private readonly briefs: BriefGenerator;
  private readonly specifications: SpecificationGenerator;
  private readonly missionId: () => string;

  constructor(
    model: PlannerModelCaller,
    private readonly opts: MissionEngineOptions = {},
  ) {
    this.briefs = new BriefGenerator(model, {
      requestedModel: opts.analysisModel ?? opts.requestedModel ?? null,
      maxAttempts: opts.maxAttempts,
      now: opts.now,
    });
    this.specifications = new SpecificationGenerator(model, {
      requestedModel: opts.specificationModel ?? opts.requestedModel ?? null,
      maxAttempts: opts.maxAttempts,
      now: opts.now,
    });
    this.missionId = opts.missionId ?? (() => `mission-${crypto.randomUUID()}`);
  }

  /**
   * Prepare validated Brief + Specification for one request. Throws
   * `MissionPreparationError` when either stage cannot be validated; the
   * caller decides whether to fall back to legacy planning.
   */
  async prepare(
    request: string,
    opts: { mission_id?: string; version?: number; capabilities?: string } = {},
  ): Promise<MissionPreparation> {
    const mission_id = opts.mission_id ?? this.missionId();
    // The engine's own contract is the floor; a per-call one still wins.
    const capabilities = opts.capabilities ?? this.opts.capabilities;

    let briefResult;
    try {
      briefResult = await this.briefs.generate(request, {
        mission_id,
        version: opts.version,
        capabilities,
      });
    } catch (err) {
      throw toPreparationError(err, 'brief', null);
    }

    let specResult;
    try {
      specResult = await this.specifications.generate(briefResult.brief, { capabilities });
    } catch (err) {
      throw toPreparationError(err, 'specification', briefResult.brief);
    }

    // Final gate: the exact documents the planner will receive.
    const gate = validateMissionDocuments(briefResult.brief, specResult.specification);
    if (!gate.ok) {
      throw new MissionPreparationError(
        `mission documents rejected before planning: ${gate.reasons.join('; ')}`,
        'specification',
        gate.reasons,
        briefResult.brief,
      );
    }

    const usage = {
      prompt_tokens: briefResult.generation.usage.prompt_tokens + specResult.generation.usage.prompt_tokens,
      completion_tokens: briefResult.generation.usage.completion_tokens + specResult.generation.usage.completion_tokens,
    };
    return {
      mission_id,
      brief: briefResult.brief,
      specification: gate.specification,
      warnings: [...new Set([...briefResult.warnings, ...specResult.warnings])],
      usage,
      generations: { brief: briefResult.generation, specification: specResult.generation },
    };
  }
}

function toPreparationError(err: unknown, stage: 'brief' | 'specification', brief: MissionBrief | null): MissionPreparationError {
  if (err instanceof MissionGenerationError) {
    return new MissionPreparationError(err.message, stage, [err.reason], brief);
  }
  return new MissionPreparationError(err instanceof Error ? err.message : String(err), stage, [String(err)], brief);
}
