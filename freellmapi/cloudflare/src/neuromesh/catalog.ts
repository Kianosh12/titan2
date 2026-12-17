/**
 * `GET /v1/neuromesh/catalog` — the facts Agent Pro's composer builds its
 * menus from.
 *
 * Team identities are the canonical eleven teams of the engineering organization
 * (`neuromesh/src/engineering-org/teams.ts`); this module never keeps a team
 * list of its own. Routes are the deployment's real model ids from D1 plus the
 * FreePi routes while the CLI bridge is connected. The FreePi provider is named
 * exactly "FreePi" and always lists its three composer models with their
 * labels; a disconnected CLI makes it `unavailable` (not runnable, not absent),
 * which is a different answer from "this provider has no models".
 */
import { TEAMS } from '../../../../neuromesh/src/engineering-org/teams.js';
import { SPECIALTIES } from '../../../../neuromesh/src/engineering-org/specialties/index.js';
import { AGENT_PRO_BUDGET } from '../agent-core/budget.js';
import { FREEPI_COMPOSER_MODELS, FREEPI_INTEGRATION, FREEPI_PROVIDER_ID } from '../providers/freepi.js';

export type AnalysisLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';

const LEVELS: readonly AnalysisLevel[] = ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'];
/**
 * Relative to the Agent Pro profile, so the default level (MEDIUM) is exactly
 * the long-mission budget and a higher level only ever asks for more.
 */
const LEVEL_SCALE: Record<AnalysisLevel, number> = { LOW: 0.25, MEDIUM: 1, HIGH: 2, XHIGH: 4 };
/** How many independent verifier samples each level asks for. */
const LEVEL_SAMPLES: Record<AnalysisLevel, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, XHIGH: 5 };

export function isAnalysisLevel(value: unknown): value is AnalysisLevel {
  return typeof value === 'string' && (LEVELS as readonly string[]).includes(value);
}

/**
 * The analysis levels the composer offers. A level's `token_budget` is the
 * run's `max_total_tokens`, so the choice reaches the engine as a real budget
 * and not only as a stored label.
 */
export const ANALYSIS_LEVELS: readonly {
  level: AnalysisLevel;
  token_budget: number;
  verification_samples: number;
}[] = LEVELS.map((level) => ({
  level,
  token_budget: Math.round(AGENT_PRO_BUDGET.max_total_tokens * LEVEL_SCALE[level]),
  verification_samples: LEVEL_SAMPLES[level],
}));

export function budgetForAnalysis(level: AnalysisLevel | null | undefined): Record<string, number> {
  const resolved = level ?? 'MEDIUM';
  const scale = LEVEL_SCALE[resolved];
  return {
    max_total_tokens: Math.round(AGENT_PRO_BUDGET.max_total_tokens * scale),
    max_model_calls: Math.max(4, Math.round(AGENT_PRO_BUDGET.max_model_calls * scale)),
    max_tool_calls: Math.max(8, Math.round(AGENT_PRO_BUDGET.max_tool_calls * scale)),
    max_retries_per_task: AGENT_PRO_BUDGET.max_retries_per_task,
    max_transport_failures: AGENT_PRO_BUDGET.max_transport_failures ?? 0,
  };
}

export interface CanonicalTeam {
  team_id: string;
  brain_id: string;
  key: string;
  domain: string;
  title: string;
  specialties: number;
}

/** The canonical engineering unit and its ten teams. */
export const UNIT_ID = 'unt_engineering';
export const UNIT_TITLE = 'NeuroMesh Engineering Unit';
export const CENTRAL_BRAIN_ID = 'brn_engineering';

export const TEAM_CATALOG: readonly CanonicalTeam[] = TEAMS.map((team) => ({
  team_id: `tm_${team.key}`,
  brain_id: `brn_team-${team.key}`,
  key: team.key,
  domain: team.domain,
  title: team.name,
  specialties: SPECIALTIES.filter((specialty) => specialty.team === team.key).length,
}));

export function canonicalDomain(domain: string): CanonicalTeam | null {
  return TEAM_CATALOG.find((team) => team.domain === domain) ?? null;
}

/**
 * Which canonical team owns each runtime specialist's work.
 *
 * The runtime registers eleven specialists, not the 119 catalog specialties, so
 * a per-team route needs an explicit owner per specialist: without it the
 * mission host's route table could never reach a specialist's turn (the defect
 * Stage 3 fixes). A specialist outside this table keeps the run-level model.
 */
export const SPECIALIST_TEAM: Readonly<Record<string, string>> = Object.freeze({
  project_manager: 'architecture',
  research_engineer: 'architecture',
  software_engineer: 'backend',
  backend_engineer: 'backend',
  database_engineer: 'backend',
  frontend_engineer: 'frontend',
  qa_engineer: 'test',
  security_reviewer: 'security',
  data_analyst: 'ai',
  documentation_engineer: 'quality',
  connector_engineer: 'connector',
});

for (const [agentId, teamKey] of Object.entries(SPECIALIST_TEAM)) {
  if (!TEAM_CATALOG.some((team) => team.key === teamKey)) {
    throw new Error(`specialist '${agentId}' maps to unknown canonical team '${teamKey}'`);
  }
}

/** The domain whose route governs a specialist, or null when it has no owner. */
export function routeDomainForSpecialist(agentId: string): string | null {
  const teamKey = SPECIALIST_TEAM[agentId];
  if (!teamKey) return null;
  return TEAM_CATALOG.find((team) => team.key === teamKey)?.domain ?? null;
}

/** The canonical team id that owns a specialist, or null when it has no owner. */
export function teamIdForSpecialist(agentId: string): string | null {
  const teamKey = SPECIALIST_TEAM[agentId];
  if (!teamKey) return null;
  return TEAM_CATALOG.find((team) => team.key === teamKey)?.team_id ?? null;
}

export interface CatalogProvider {
  id: string;
  name: string;
  integration: string;
  lifecycle: string;
  models: string[];
  models_known: boolean;
  /** Whether these models can run right now (FreePi CLI connected, or a usable key). */
  available: boolean;
  /** Human label per model id; the id stays the stored route. */
  labels: Record<string, string>;
  /** FreePi only: the probed CLI state, so a disabled menu can explain itself. */
  readiness?: string;
  checked_at?: string | null;
  diagnostic?: FreepiCliDiagnostic | null;
}

/** The Worker's own probe result, passed to the UI without reinterpreting it. */
export interface FreepiCliDiagnostic {
  code: string;
  message: string;
  retryable: boolean;
  elapsed_ms: number;
}

export interface FreepiCliState {
  ready: boolean;
  cli_running: boolean;
  tmux_session: boolean;
  /** ready | session_missing | cli_unavailable | probe_timeout | bridge_offline | probe_failed */
  status?: string;
  checked_at?: string;
  diagnostic?: FreepiCliDiagnostic | null;
}

export interface ModelFacts {
  providers: CatalogProvider[];
  routes: string[];
}

const PLATFORM_NAMES: Record<string, string> = {
  freemodel: 'FreeModel',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  cerebras: 'Cerebras',
  nvidia: 'NVIDIA',
  mistral: 'Mistral',
  moonshot: 'Moonshot',
  zhipu: 'Zhipu',
  sambanova: 'SambaNova',
  cohere: 'Cohere',
  google: 'Google',
  together: 'Together',
  huggingface: 'Hugging Face',
};

/**
 * Providers and routable model ids. The FreePi CLI entry always comes first
 * and carries the live bridge state, so "CLI disconnected" and "CLI has no
 * models" are two different answers for the UI.
 */
export async function loadModelFacts(
  db: D1Database | undefined,
  freepi: { connected: boolean; cli?: FreepiCliState | null },
): Promise<ModelFacts> {
  // Three separate facts, never collapsed: bridge transport, CLI session, and
  // (further down) per-model key usability. `ready` requires a proven CLI
  // session; a connected WebSocket alone stays `degraded`.
  const cliReady = freepi.cli?.ready === true;
  const lifecycle = !freepi.connected ? 'unavailable' : cliReady ? 'ready' : 'degraded';
  const freepiRoutes = FREEPI_COMPOSER_MODELS.map((model) => model.route);
  const providers: CatalogProvider[] = [
    {
      id: FREEPI_PROVIDER_ID,
      name: 'FreePi',
      integration: FREEPI_INTEGRATION,
      lifecycle,
      models: [...freepiRoutes],
      models_known: true,
      available: freepi.connected && cliReady,
      labels: Object.fromEntries(FREEPI_COMPOSER_MODELS.map((model) => [model.route, model.display_name])),
      // Why the group is or is not runnable, in the probe's own words.
      readiness: freepi.connected ? (freepi.cli?.status ?? (cliReady ? 'ready' : 'not_probed')) : 'bridge_offline',
      checked_at: freepi.cli?.checked_at ?? null,
      diagnostic: freepi.cli?.diagnostic ?? null,
    },
  ];
  // Only an executable route is offered for selection: with the CLI down the
  // FreePi group still lists its models (unavailable), never as runnable.
  const routes: string[] = freepi.connected && cliReady ? [...freepiRoutes] : [];
  if (!db) return { providers, routes };
  try {
    // A model is offered for selection only when its platform holds a key this
    // deployment can call right now; the composer must not present a route the
    // Worker will refuse (cerebras with no key was selectable and failed a run).
    const usablePlatforms = new Set<string>();
    try {
      const keys = await db
        .prepare(
          `SELECT DISTINCT platform FROM api_keys
           WHERE enabled = 1 AND status != 'disabled'
             AND NOT EXISTS (
               SELECT 1 FROM rate_limit_cooldowns c
               WHERE c.platform = api_keys.platform AND c.key_id = api_keys.id AND c.expires_at_ms > ?
             )`,
        )
        .bind(Date.now())
        .all<{ platform: string }>();
      for (const row of keys.results ?? []) {
        if (typeof row.platform === 'string') usablePlatforms.add(row.platform);
      }
    } catch {
      // Without a readable key table no HTTP platform can be proven usable.
    }
    const { results } = await db
      .prepare(
        'SELECT platform, model_id, display_name FROM models WHERE enabled = 1 ORDER BY platform, model_id LIMIT 1000',
      )
      .all<{ platform: string; model_id: string; display_name: string }>();
    const byPlatform = new Map<string, string[]>();
    const labelsByPlatform = new Map<string, Record<string, string>>();
    for (const row of results ?? []) {
      if (typeof row.model_id !== 'string' || row.model_id.length === 0) continue;
      const models = byPlatform.get(row.platform) ?? [];
      models.push(row.model_id);
      byPlatform.set(row.platform, models);
      const labels = labelsByPlatform.get(row.platform) ?? {};
      if (typeof row.display_name === 'string' && row.display_name.length > 0) labels[row.model_id] = row.display_name;
      labelsByPlatform.set(row.platform, labels);
    }
    for (const [platform, models] of byPlatform) {
      const usable = usablePlatforms.has(platform);
      if (usable) routes.push(...models);
      providers.push({
        id: platform,
        name: PLATFORM_NAMES[platform] ?? platform,
        integration: 'http',
        lifecycle: usable ? 'ready' : 'unavailable',
        models,
        models_known: true,
        available: usable,
        labels: labelsByPlatform.get(platform) ?? {},
      });
    }
  } catch {
    // An unreadable table is reported as unknown, never as an empty success.
    providers.push({
      id: 'models',
      name: 'Model catalog',
      integration: 'http',
      lifecycle: 'unavailable',
      models: [],
      models_known: false,
      available: false,
      labels: {},
    });
  }
  return { providers, routes };
}

/** The provider a model route runs on, whether or not it is usable right now. */
export function routeProvider(facts: ModelFacts, route: string): CatalogProvider | null {
  for (const provider of facts.providers) {
    if (provider.models.includes(route)) return provider;
  }
  return null;
}
