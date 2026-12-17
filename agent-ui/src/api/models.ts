/**
 * The deployment's model catalog (`GET /v1/models`).
 *
 * The Worker answers with the D1-backed rows the gateway can route to:
 * `{ object: "list", data: [{ id, object, owned_by, display_name }] }`.
 * This is the canonical list; the composer falls back to it when the NeuroMesh
 * mission host (organization + mission catalog) is not part of the deployment.
 */
import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

export interface CatalogModel {
  id: string;
  provider: string;
  display_name: string;
}

interface ModelsResponse {
  object?: string;
  data?: { id?: unknown; owned_by?: unknown; display_name?: unknown }[];
  error?: { code?: string; message?: string };
}

export class ModelsApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ModelsApiError";
    this.status = status;
  }
}

function parse(body: ModelsResponse): CatalogModel[] {
  const seen = new Set<string>();
  const models: CatalogModel[] = [];
  for (const entry of body.data ?? []) {
    if (typeof entry?.id !== "string" || entry.id.length === 0) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const provider = typeof entry.owned_by === "string" && entry.owned_by ? entry.owned_by : "unknown";
    const display = typeof entry.display_name === "string" && entry.display_name ? entry.display_name : entry.id;
    models.push({ id: entry.id, provider, display_name: display });
  }
  return models;
}

export async function listModels(): Promise<CatalogModel[]> {
  const response = await fetch(`${ORCHESTRATOR_URL}/v1/models`, {
    headers: UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {},
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as ModelsResponse;
      if (body.error?.message) message = body.error.message;
    } catch {
      // Non-JSON error body: keep the status line.
    }
    throw new ModelsApiError(message, response.status);
  }
  return parse((await response.json()) as ModelsResponse);
}
