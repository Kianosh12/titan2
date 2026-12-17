/**
 * The NeuroMesh organization behind the three composer menus.
 *
 * The stored document is the only source: this hook reads it, writes whole
 * documents back with the revision it read (so two windows never overwrite each
 * other), and keeps the last write visible until the server answers. Nothing is
 * mirrored in localStorage — a refresh re-reads the server and shows the same
 * teams, toggles and pins.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  NeuromeshApiError,
  getCatalog,
  getOrganization,
  putOrganization,
  type AnalysisLevel,
  type NeuromeshOrganization,
  type NeuromeshOrganizationTeam,
  type NeuromeshProvider,
} from "../api/neuromesh";
import { listModels, type CatalogModel } from "../api/models";

/** Chat-side model pick, used only while the mission host has no organization document. */
const PREFERRED_ROUTE_KEY = "agent-ui.model";

function loadPreferredRoute(): string | null {
  if (typeof localStorage === "undefined") return null;
  return localStorage.getItem(PREFERRED_ROUTE_KEY);
}

export interface TeamPatch {
  route?: string | null;
  analysis_level?: AnalysisLevel | null;
}

export interface OrganizationController {
  organization: NeuromeshOrganization | null;
  /** Routes this deployment can actually execute, from the mission catalog. */
  routes: string[];
  /** Catalog models behind `routes` when the list comes from `/v1/models`. */
  models: CatalogModel[];
  /** Providers of the mission catalog, FreePi first, with their live state. */
  providers: NeuromeshProvider[];
  /** Human label per route; the stored value is always the route itself. */
  modelLabels: Record<string, string>;
  /** Where `routes` came from: the mission host or the D1 model catalog. */
  routeSource: "mission" | "catalog" | "none";
  /** The route the composer shows as selected, host document first. */
  preferredRoute: string | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  reload: () => Promise<void>;
  setDefaultRoute: (route: string | null) => Promise<void>;
  setUnitEnabled: (unitId: string, enabled: boolean) => Promise<void>;
  setTeamEnabled: (domain: string, enabled: boolean) => Promise<void>;
  setTeamSettings: (domain: string, patch: TeamPatch) => Promise<void>;
}

function messageOf(error: unknown): string {
  if (error instanceof NeuromeshApiError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

function mapTeam(
  document: NeuromeshOrganization,
  domain: string,
  patch: (team: NeuromeshOrganizationTeam) => NeuromeshOrganizationTeam,
) {
  return {
    ...document,
    units: document.units.map((unit) => ({
      ...unit,
      teams: unit.teams.map((team) => (team.domain === domain ? patch(team) : team)),
    })),
  };
}

export function useNeuromeshOrganization(): OrganizationController {
  const [organization, setOrganization] = useState<NeuromeshOrganization | null>(null);
  const [routes, setRoutes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [providers, setProviders] = useState<NeuromeshProvider[]>([]);
  const [routeSource, setRouteSource] = useState<"mission" | "catalog" | "none">("none");
  const [preferredRoute, setPreferredRoute] = useState<string | null>(loadPreferredRoute);
  const alive = useRef(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [document, catalog] = await Promise.all([getOrganization(), getCatalog().catch(() => null)]);
      if (!alive.current) return;
      setOrganization(document);
      // Only routes the catalog lists are offered; a route that left the
      // deployment is never shown as selectable.
      if (catalog) {
        setRoutes(catalog.routes);
        setProviders(catalog.providers ?? []);
        setRouteSource(catalog.routes.length > 0 ? "mission" : "none");
        setModels([]);
      }
      setError(null);
    } catch (failure) {
      if (!alive.current) return;
      // The mission host is not part of every deployment (Agent Lite and Chat
      // run without it). The model menu then shows the deployment's real
      // catalog from /v1/models instead of an empty list.
      try {
        const catalog = await listModels();
        if (!alive.current) return;
        setModels(catalog);
        setProviders([]);
        setRoutes(catalog.map((model) => model.id));
        setRouteSource(catalog.length > 0 ? "catalog" : "none");
        setError(catalog.length > 0 ? null : "کاتالوگ مدل‌ها خالی است");
      } catch (catalogFailure) {
        if (!alive.current) return;
        setModels([]);
        setProviders([]);
        setRoutes([]);
        setRouteSource("none");
        setError(`${messageOf(failure)} — ${messageOf(catalogFailure)}`);
      }
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  const commit = useCallback(
    async (next: NeuromeshOrganization) => {
      const previous = organization;
      setOrganization(next);
      setSaving(true);
      try {
        const stored = await putOrganization({ revision: next.revision, default_route: next.default_route, units: next.units });
        if (!alive.current) return;
        setOrganization(stored);
        setError(null);
      } catch (failure) {
        if (!alive.current) return;
        setOrganization(previous);
        // A stale revision means another window wrote: show what is stored now.
        if (failure instanceof NeuromeshApiError && failure.code === "revision_conflict") await reload();
        setError(messageOf(failure));
      } finally {
        if (alive.current) setSaving(false);
      }
    },
    [organization, reload],
  );

  const setDefaultRoute = useCallback(
    async (route: string | null) => {
      setPreferredRoute(route);
      if (typeof localStorage !== "undefined") {
        if (route) localStorage.setItem(PREFERRED_ROUTE_KEY, route);
        else localStorage.removeItem(PREFERRED_ROUTE_KEY);
      }
      if (!organization) return;
      await commit({ ...organization, default_route: route });
    },
    [organization, commit],
  );

  const setUnitEnabled = useCallback(
    async (unitId: string, enabled: boolean) => {
      if (!organization) return;
      await commit({
        ...organization,
        units: organization.units.map((unit) =>
          unit.unit_id === unitId ? { ...unit, enabled, teams: unit.teams.map((team) => ({ ...team, enabled })) } : unit,
        ),
      });
    },
    [organization, commit],
  );

  const setTeamEnabled = useCallback(
    async (domain: string, enabled: boolean) => {
      if (!organization) return;
      await commit(mapTeam(organization, domain, (team) => ({ ...team, enabled })));
    },
    [organization, commit],
  );

  const setTeamSettings = useCallback(
    async (domain: string, patch: TeamPatch) => {
      if (!organization) return;
      await commit(
        mapTeam(organization, domain, (team) => ({
          ...team,
          ...(patch.route !== undefined ? { route: patch.route } : {}),
          ...(patch.analysis_level !== undefined ? { analysis_level: patch.analysis_level } : {}),
        })),
      );
    },
    [organization, commit],
  );

  // The stored default route is only offered while the catalog can execute it;
  // a stale route (a provider that lost its key) must never be sent as-is.
  const storedRoute = organization?.default_route ?? preferredRoute;
  const runnableRoute =
    storedRoute && (routes.length === 0 || routes.includes(storedRoute))
      ? storedRoute
      : (routes[0] ?? storedRoute);

  return {
    organization,
    routes,
    models,
    providers,
    modelLabels: providers.reduce<Record<string, string>>(
      (all, provider) => ({ ...all, ...(provider.labels ?? {}) }),
      {},
    ),
    routeSource,
    preferredRoute: runnableRoute,
    loading,
    saving,
    error,
    reload,
    setDefaultRoute,
    setUnitEnabled,
    setTeamEnabled,
    setTeamSettings,
  };
}
