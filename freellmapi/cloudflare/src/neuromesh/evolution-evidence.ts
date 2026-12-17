/**
 * Stage 5 P2 — mission evidence → evolution observations (Worker side).
 *
 * The Library derives observations from `MissionTaskRecord`s; this file is the
 * only place that knows how those records are stored. It reads what exists —
 * `mission_task_state`, `mission_attempts`, `mission_evidence` — and nothing is
 * invented to fill a gap: a signal the schema cannot support stays at zero and is
 * absent from the diagnosis rather than guessed.
 */
import { SPECIALTIES, buildToolCatalog } from '../../../../neuromesh/src/engineering-org/index.js';
import type { MissionTaskRecord } from '../../../../neuromesh/src/evolution/index.js';
import type { D1DatabaseLike } from './evolution-store.js';

const SPECIALTY_TEAM = new Map<string, string>(SPECIALTIES.map((profile) => [String(profile.id), String(profile.team)]));
const TEAM_KEYS = new Set([...SPECIALTY_TEAM.values()]);
const TOOL_IDS = new Set<string>(buildToolCatalog().map((tool) => String(tool.tool_id)));

interface TaskRow {
  mission_id: string;
  plan_version: number;
  task_id: string;
  agent_id: string | null;
  status: string;
  attempts: number;
  tools_used: string;
  duration_ms: number | null;
  updated_at: string | null;
}

interface EvidenceRow {
  id: number;
  mission_id: string;
  plan_version: number;
  task_id: string;
  kind: string;
  tool_id: string | null;
  detail: string;
  created_at: string;
}

const EVIDENCE_LEVEL: Readonly<Record<string, MissionTaskRecord['evidence'][number]['level']>> = Object.freeze({
  tool_execution: 'executed',
  artifact: 'executed',
  review: 'verified',
});

function firstTool(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  const tool = raw.find((entry) => typeof entry === 'string');
  return typeof tool === 'string' ? tool : null;
}

function isQuarantined(detail: string): boolean {
  try {
    const parsed = JSON.parse(detail) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      && (parsed as { quarantined?: unknown }).quarantined === true;
  } catch {
    return false;
  }
}

export interface EvidenceQuery {
  mission_ids?: readonly string[];
  limit?: number;
}

/**
 * Read a bounded window of mission tasks as evolution records.
 *
 * `root_id` is the attempt chain of one task: a retried task keeps its root, so
 * the Library counts it once. Help requests and failed handoffs are not persisted
 * on these rows, and are reported as zero rather than fabricated.
 */
export async function readMissionEvidence(db: D1DatabaseLike, query: EvidenceQuery = {}): Promise<MissionTaskRecord[]> {
  const limit = Math.min(Math.max(query.limit ?? 500, 1), 2000);
  const missionIds = query.mission_ids ?? [];
  const where = missionIds.length > 0 ? `WHERE ts.mission_id IN (${missionIds.map(() => '?').join(', ')})` : '';
  const tasks = await db
    .prepare(`SELECT ts.mission_id, ts.plan_version, ts.task_id, ts.agent_id, ts.status, ts.attempts, ts.tools_used,
        ts.updated_at,
        COALESCE((SELECT SUM(a.duration_ms) FROM mission_attempts a
          WHERE a.mission_id = ts.mission_id AND a.plan_version = ts.plan_version AND a.task_id = ts.task_id), 0) AS duration_ms
      FROM mission_task_state ts
      ${where}
      ORDER BY ts.updated_at DESC, ts.mission_id ASC, ts.task_id ASC
      LIMIT ?`)
    .bind(...missionIds, limit)
    .all<TaskRow>();

  const rows = tasks.results ?? [];
  if (rows.length === 0) return [];

  const evidence = await db
    .prepare(`SELECT id, mission_id, plan_version, task_id, kind, tool_id, detail, created_at
      FROM mission_evidence
      ${missionIds.length > 0 ? `WHERE mission_id IN (${missionIds.map(() => '?').join(', ')})` : ''}
      ORDER BY id ASC
      LIMIT ?`)
    .bind(...missionIds, limit * 20)
    .all<EvidenceRow>();

  const byTask = new Map<string, EvidenceRow[]>();
  for (const row of evidence.results ?? []) {
    const key = `${row.mission_id}|${row.plan_version}|${row.task_id}`;
    const bucket = byTask.get(key) ?? [];
    bucket.push(row);
    byTask.set(key, bucket);
  }

  return rows.map((row) => {
    const capability = firstTool(JSON.parse(row.tools_used || '[]') as unknown);
    const agentId = row.agent_id;
    const specialty = agentId !== null && SPECIALTY_TEAM.has(agentId) ? agentId : null;
    const team = (specialty !== null ? SPECIALTY_TEAM.get(specialty) : null)
      ?? (agentId !== null && TEAM_KEYS.has(agentId) ? agentId : null);
    const evidenceRows = byTask.get(`${row.mission_id}|${row.plan_version}|${row.task_id}`) ?? [];
    const status = (['pending', 'ready', 'running', 'blocked', 'completed', 'failed', 'cancelled', 'unknown'] as const)
      .find((candidate) => candidate === row.status) ?? 'unknown';
    return {
      mission_id: row.mission_id,
      task_id: row.task_id,
      plan_version: row.plan_version,
      agent_id: agentId,
      team,
      specialty,
      capability,
      status,
      attempts: row.attempts,
      duration_ms: Number(row.duration_ms ?? 0),
      evidence: evidenceRows.map((entry) => ({
        kind: 'mission_evidence' as const,
        id: String(entry.id),
        mission_id: entry.mission_id,
        task_id: entry.task_id,
        level: EVIDENCE_LEVEL[entry.kind] ?? 'executed',
        quarantined: isQuarantined(entry.detail),
        recorded_at: entry.created_at,
      })),
      specialty_known: agentId === null ? true : isKnownAgent(agentId),
      capability_known: capability === null ? true : TOOL_IDS.has(capability),
      help_requests: 0,
      failed_handoffs: 0,
      root_id: `${row.mission_id}:${row.plan_version}:${row.task_id}`,
      recorded_at: row.updated_at ?? row.mission_id,
    } satisfies MissionTaskRecord;
  });
}

/**
 * An agent id that names nothing in the catalog is a real observation (the task
 * ran under an agent the organization does not declare). Team keys are agents of
 * their own, so they count as known.
 */
function isKnownAgent(agentId: string): boolean {
  return SPECIALTY_TEAM.has(agentId) || TEAM_KEYS.has(agentId) || TOOL_IDS.has(agentId);
}
