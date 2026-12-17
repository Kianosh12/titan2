/**
 * The stored NeuroMesh organization (`GET`/`PUT /v1/neuromesh/organization`).
 *
 * The document is what the composer's team and unit menus read and write: one
 * engineering unit with the canonical ten teams, each carrying the team's
 * model route and analysis level. Teams are matched against the canonical
 * catalog by domain; a document can enable, disable or reconfigure them but
 * can never introduce a team the organization does not have.
 */
import {
  ANALYSIS_LEVELS,
  TEAM_CATALOG,
  UNIT_ID,
  UNIT_TITLE,
  canonicalDomain,
  isAnalysisLevel,
  type AnalysisLevel,
} from './catalog.js';

export interface OrganizationTeam {
  domain: string;
  title: string;
  enabled: boolean;
  route: string | null;
  analysis_level: AnalysisLevel | null;
}

export interface OrganizationUnit {
  unit_id: string;
  title: string;
  enabled: boolean;
  teams: OrganizationTeam[];
}

export interface OrganizationDocument {
  object: 'neuromesh.organization';
  revision: number;
  updated_at: string;
  default_route: string | null;
  units: OrganizationUnit[];
}

export interface OrganizationWrite {
  revision: number;
  default_route?: string | null;
  units: OrganizationUnit[];
}

export class OrganizationError extends Error {
  constructor(
    readonly code: 'revision_conflict' | 'invalid_request',
    message: string,
  ) {
    super(message);
  }
}

export function defaultOrganization(routes: readonly string[], now = new Date()): OrganizationDocument {
  const preferred = routes.find((route) => route.startsWith('freepi:')) ?? routes[0] ?? null;
  return {
    object: 'neuromesh.organization',
    revision: 1,
    updated_at: now.toISOString(),
    default_route: preferred,
    units: [
      {
        unit_id: UNIT_ID,
        title: UNIT_TITLE,
        enabled: true,
        teams: TEAM_CATALOG.map((team) => ({
          domain: team.domain,
          title: team.title,
          enabled: true,
          route: null,
          analysis_level: null,
        })),
      },
    ],
  };
}

function routeIsKnown(route: string, routes: readonly string[]): boolean {
  return route.startsWith('freepi:') || routes.includes(route);
}

/**
 * Validate a whole-document write against the canonical organization and the
 * routes the catalog actually offers. Unknown fields are rejected rather than
 * silently dropped, so a stale client cannot mask a contract drift.
 */
export function validateWrite(
  input: unknown,
  routes: readonly string[],
): OrganizationWrite {
  if (typeof input !== 'object' || input === null) {
    throw new OrganizationError('invalid_request', 'the organization document must be an object');
  }
  const body = input as Record<string, unknown>;
  if (typeof body.revision !== 'number' || !Number.isInteger(body.revision) || body.revision < 1) {
    throw new OrganizationError('invalid_request', "'revision' must be a positive integer");
  }
  const defaultRoute = body.default_route;
  if (defaultRoute !== undefined && defaultRoute !== null) {
    if (typeof defaultRoute !== 'string' || !routeIsKnown(defaultRoute, routes)) {
      throw new OrganizationError('invalid_request', `unknown model route '${String(defaultRoute)}'`);
    }
  }
  if (!Array.isArray(body.units) || body.units.length === 0) {
    throw new OrganizationError('invalid_request', "'units' must be a non-empty array");
  }
  const seenDomains = new Set<string>();
  const units = body.units.map((raw): OrganizationUnit => {
    if (typeof raw !== 'object' || raw === null) {
      throw new OrganizationError('invalid_request', 'each unit must be an object');
    }
    const unit = raw as Record<string, unknown>;
    if (unit.unit_id !== UNIT_ID) {
      throw new OrganizationError('invalid_request', `unknown unit '${String(unit.unit_id)}'`);
    }
    if (typeof unit.enabled !== 'boolean') {
      throw new OrganizationError('invalid_request', "'enabled' must be a boolean");
    }
    if (!Array.isArray(unit.teams)) {
      throw new OrganizationError('invalid_request', "'teams' must be an array");
    }
    const teams = unit.teams.map((rawTeam): OrganizationTeam => {
      if (typeof rawTeam !== 'object' || rawTeam === null) {
        throw new OrganizationError('invalid_request', 'each team must be an object');
      }
      const team = rawTeam as Record<string, unknown>;
      const domain = String(team.domain ?? '');
      const canonical = canonicalDomain(domain);
      if (!canonical) {
        throw new OrganizationError('invalid_request', `unknown engineering team '${domain}'`);
      }
      if (seenDomains.has(domain)) {
        throw new OrganizationError('invalid_request', `team '${domain}' appears twice`);
      }
      seenDomains.add(domain);
      if (typeof team.enabled !== 'boolean') {
        throw new OrganizationError('invalid_request', `team '${domain}' needs a boolean 'enabled'`);
      }
      const route = team.route ?? null;
      if (route !== null && (typeof route !== 'string' || !routeIsKnown(route, routes))) {
        throw new OrganizationError('invalid_request', `unknown model route '${String(route)}'`);
      }
      const level = team.analysis_level ?? null;
      if (level !== null && !isAnalysisLevel(level)) {
        throw new OrganizationError(
          'invalid_request',
          `unknown analysis level '${String(level)}' (expected ${ANALYSIS_LEVELS.map((l) => l.level).join(', ')})`,
        );
      }
      return {
        domain,
        title: typeof team.title === 'string' && team.title.length > 0 ? team.title : canonical.title,
        enabled: team.enabled,
        route,
        analysis_level: level,
      };
    });
    return {
      unit_id: UNIT_ID,
      title: typeof unit.title === 'string' && unit.title.length > 0 ? unit.title : UNIT_TITLE,
      enabled: unit.enabled,
      teams,
    };
  });
  const unit = units[0];
  if (!unit) throw new OrganizationError('invalid_request', "'units' must be a non-empty array");
  // Every canonical team stays present (enabled or not): disabling is a state
  // of a team, not a deletion, so the mission config can always name all ten.
  for (const team of TEAM_CATALOG) {
    if (!seenDomains.has(team.domain)) {
      unit.teams.push({
        domain: team.domain,
        title: team.title,
        enabled: false,
        route: null,
        analysis_level: null,
      });
    }
  }
  return {
    revision: body.revision,
    default_route: typeof defaultRoute === 'string' ? defaultRoute : null,
    units,
  };
}

interface OrganizationRow {
  revision: number;
  document: string;
  updated_at: string;
}

/**
 * Single-source repair of a stored default that no longer exists in the live
 * catalog (the stale `gpt-oss-120b` default): the organization document keeps
 * its revision and units, but the default becomes the first FreePi route the
 * catalog actually offers, so a request without `model_route` reaches a valid
 * route. A route that is still in the catalog but cannot run (keyless
 * provider, disconnected CLI) is NOT healed here — creation refuses it with a
 * named error instead of switching models silently.
 */
function healDefaultRoute(
  document: OrganizationDocument,
  routes: readonly string[],
  catalogRoutes: readonly string[] = routes,
): OrganizationDocument {
  const current = document.default_route;
  if (typeof current !== 'string' || current.startsWith('freepi:') || catalogRoutes.includes(current)) {
    return document;
  }
  const preferred = routes.find((route) => route.startsWith('freepi:')) ?? routes[0] ?? null;
  return { ...document, default_route: preferred };
}

export class OrganizationStore {
  constructor(private readonly db: D1Database) {}

  async load(routes: readonly string[], catalogRoutes: readonly string[] = routes): Promise<OrganizationDocument> {
    const row = await this.db
      .prepare('SELECT revision, document, updated_at FROM neuromesh_organization WHERE id = 1')
      .first<OrganizationRow>();
    if (!row) {
      const document = defaultOrganization(routes);
      await this.db
        .prepare(
          `INSERT INTO neuromesh_organization (id, revision, document, updated_at)
           VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`,
        )
        .bind(document.revision, JSON.stringify(document), document.updated_at)
        .run();
      const stored = await this.db
        .prepare('SELECT revision, document, updated_at FROM neuromesh_organization WHERE id = 1')
        .first<OrganizationRow>();
      if (stored) return healDefaultRoute(JSON.parse(stored.document) as OrganizationDocument, routes);
    return healDefaultRoute(document, routes);
  }
  return healDefaultRoute(JSON.parse(row.document) as OrganizationDocument, routes, catalogRoutes);
}

  /**
   * Whole-document write at the caller's revision. The `revision = ?` guard in
   * the UPDATE makes the compare-and-set atomic: two clients that read
   * revision N cannot both write it.
   */
  async save(input: unknown, routes: readonly string[], catalogRoutes: readonly string[] = routes): Promise<OrganizationDocument> {
    const write = validateWrite(input, routes);
    const updatedAt = new Date().toISOString();
    const next: OrganizationDocument = {
      object: 'neuromesh.organization',
      revision: write.revision + 1,
      updated_at: updatedAt,
      default_route: write.default_route ?? null,
      units: write.units,
    };
    const result = await this.db
      .prepare('UPDATE neuromesh_organization SET revision = ?, document = ?, updated_at = ? WHERE id = 1 AND revision = ?')
      .bind(next.revision, JSON.stringify(next), updatedAt, write.revision)
      .run();
    if (!result.meta || result.meta.changes === 0) {
      const current = await this.load(routes, catalogRoutes);
      throw new OrganizationError(
        'revision_conflict',
        `the organization was changed elsewhere (revision ${current.revision} is current)`,
      );
    }
    return next;
  }
}

/** Teams a mission may run with: enabled teams of the enabled unit. */
export function enabledTeams(document: OrganizationDocument): OrganizationTeam[] {
  const unit = document.units.find((candidate) => candidate.unit_id === UNIT_ID);
  if (!unit || !unit.enabled) return [];
  return unit.teams.filter((team) => team.enabled);
}
