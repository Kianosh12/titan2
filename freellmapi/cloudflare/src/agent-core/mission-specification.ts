/**
 * Specification Generation (Phase C) — a validated Mission Brief becomes a
 * structured, checkable Specification: stable REQ-* ids, priority, the brief
 * goal each requirement serves, known dependencies, and at least one
 * measurable acceptance criterion with a verification method.
 *
 * The generated document passes the Phase C gate (`validateMissionDocuments`:
 * Phase B validators + goal coverage + contradictions + constraint coverage)
 * before it can be handed to the planner.
 */

import {
  validateMissionDocuments,
  type MissionBrief,
  type Requirement,
  type Specification,
} from './mission-contracts';
import {
  generateMissionJson,
  type MissionGeneration,
  type ParseOutcome,
} from './mission-model';
import type { PlannerModelCaller } from './planner';

const SPEC_SYSTEM = `You are the Specification Engineer of a Spec-Driven Supervisor. You receive a validated Mission Brief and produce its Specification — requirements only, no task graph, no agent assignment.

Respond with ONE JSON object and nothing else:
{
  "requirements": [
    {
      "id": "REQ-<short-kebab-slug>",          // stable, unique, starts with REQ-
      "statement": string,                      // precise, understandable requirement
      "priority": "must" | "should" | "could",
      "goal_ref": "goal" | "outcome:<n>",       // the Brief goal, or the 1-based expected outcome it serves
      "depends_on": string[],                   // ids of requirements that must be satisfied first; [] if none
      "constraints": string[],                  // Brief constraints this requirement is bound by (quote them)
      "source_refs": string[],                  // where it came from: request#n, brief:goal, brief:constraint:<n>
      "acceptance_criteria": [
        {
          "id": "REQ-<same-slug>.AC-<n>",       // must belong to this requirement
          "text": string,                       // measurable, observable outcome — not "it works"
          "verification": "test" | "manual" | "artifact"
        }
      ]
    }
  ]
}

Rules:
- Every requirement links to the Brief goal or to one of its expected outcomes; every expected outcome has at least one requirement.
- Every Brief constraint is recorded by at least one requirement's "constraints".
- Acceptance criteria must name an observable result: a status code, a rendered state, a file, a count, a returned value. "Works correctly" alone is invalid.
- Pick "verification" by what proving the criterion actually requires: "test" only when it is checked by running code or tests, "artifact" only when a file or deliverable must be produced, "manual" when a delivered answer (text) proves it. A request that asks only for an answer, an explanation or a specific string gets "manual" criteria — never claim a test for it.
- A criterion must be checkable with the capabilities listed below. Never require a capability no available tool has: in particular, a browser tool opens http(s) URLs only, so a local file is proven over HTTP (serve it with the workspace dev server, then open the URL it returns) — a criterion demanding a file:// URL, a native app window or a capability no tool provides is invalid and will be reported unverifiable.
- Requirement ids must match /^REQ-[a-z0-9]+(?:-[a-z0-9]+)*$/ and must be unique. Criterion ids must be "<requirement id>.AC-<n>".
- Do not assign agents, tools or tasks. Do not invent requirements the Brief does not imply.`;

export interface SpecificationContext {
  capabilities?: string;
}

export interface SpecificationResult {
  specification: Specification;
  warnings: string[];
  generation: MissionGeneration;
}

export function specificationUserMessage(brief: MissionBrief, ctx: SpecificationContext = {}): string {
  const caps = ctx.capabilities?.trim();
  return [
    'Mission Brief (validated):',
    JSON.stringify(brief, null, 2),
    caps ? `Runtime capability context (registry names — readiness is NOT established by a name):\n${caps}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n\n');
}

/**
 * Model output shape slips that carry the same meaning once corrected: a
 * single string where the schema asks for a list of strings. The value is
 * kept, not dropped — a requirement's provenance survives, so the
 * traceability gate still sees what the model claimed.
 */
function normalizeListFields(requirement: Record<string, unknown>): Record<string, unknown> {
  const out = { ...requirement };
  for (const key of ['source_refs', 'constraints', 'depends_on'] as const) {
    const value = out[key];
    if (typeof value === 'string' && value.trim().length > 0) out[key] = [value.trim()];
  }
  return out;
}

function parseSpecification(
  raw: unknown,
  brief: MissionBrief,
  now: Date,
): ParseOutcome<Specification> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'specification response must be a single JSON object' };
  }
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.requirements) || body.requirements.length === 0) {
    return { ok: false, reason: 'specification.requirements must be a non-empty array' };
  }
  const requirements = body.requirements.map((item) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? normalizeListFields(item as Record<string, unknown>)
      : item,
  );

  const missing: string[] = [];
  requirements.forEach((item, index) => {
    if (typeof item !== 'object' || item === null) {
      missing.push(`requirement #${index + 1} is not an object`);
      return;
    }
    const r = item as Record<string, unknown>;
    if (typeof r.priority !== 'string') missing.push(`requirement '${String(r.id ?? `#${index + 1}`)}' has no priority`);
    if (typeof r.goal_ref !== 'string') missing.push(`requirement '${String(r.id ?? `#${index + 1}`)}' has no goal_ref`);
  });
  if (missing.length > 0) return { ok: false, reason: missing.join('; ') };

  const specification: Specification = {
    mission_id: brief.mission_id,
    version: brief.version,
    created_at: now.toISOString(),
    requirements: requirements as Requirement[],
  };

  const gate = validateMissionDocuments(brief, specification);
  if (!gate.ok) return { ok: false, reason: gate.reasons.join('; ') };
  return { ok: true, value: gate.specification, warnings: gate.warnings };
}

/** Specification Engineer: one model call (bounded retries) → gated Specification. */
export class SpecificationGenerator {
  private readonly now: () => Date;

  constructor(
    private readonly model: PlannerModelCaller,
    private readonly opts: { requestedModel?: string | null; maxAttempts?: number; now?: () => Date } = {},
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  async generate(brief: MissionBrief, ctx: SpecificationContext = {}): Promise<SpecificationResult> {
    const result = await generateMissionJson({
      stage: 'specification',
      model: this.model,
      system: SPEC_SYSTEM,
      user: specificationUserMessage(brief, ctx),
      requestedModel: this.opts.requestedModel ?? null,
      maxAttempts: this.opts.maxAttempts ?? 3,
      parse: (raw) => parseSpecification(raw, brief, this.now()),
      corrective: (reason) => {
        const outcomes = (brief.expected_outcomes ?? []).map((text, i) => `outcome:${i + 1} = ${text}`);
        const uncovered = outcomes.filter((line) => reason.includes(`'${line.split(' = ')[0]!}'`));
        return [
          'Return ONLY one JSON object with a non-empty "requirements" array. Each requirement needs id, statement, priority, goal_ref, depends_on, constraints, source_refs and at least one acceptance_criteria entry whose text names an observable outcome and whose verification is test|manual|artifact.',
          `The Brief goal is "${brief.goal}" and its expected outcomes are:`,
          ...outcomes,
          uncovered.length > 0
            ? `These goal refs have no requirement yet: ${uncovered.join('; ')}. Add at least one requirement whose goal_ref is exactly that reference.`
            : 'Every expected outcome must be claimed by at least one requirement whose goal_ref is exactly "outcome:<n>".',
        ].join('\n');
      },
    });
    return {
      specification: result.value,
      warnings: result.warnings,
      generation: { usage: result.usage, model_id: result.model_id, platform: result.platform, attempts: result.attempts },
    };
  }
}
