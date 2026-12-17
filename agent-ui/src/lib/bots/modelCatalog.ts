/**
 * Shared FreePi-only model catalog state for the Agent Max screens. The
 * catalog is the real `GET /models` list; every selector reads from it and
 * a backend failure is reported instead of falling back to a static list.
 */
import { useEffect, useState } from "react";
import { botClient } from "./botClient";

export type CatalogState = "loading" | "available" | "unavailable";

export interface ModelCatalog {
  readonly models: readonly string[];
  readonly state: CatalogState;
  readonly message: string | null;
}

const LOADING: ModelCatalog = { models: [], state: "loading", message: null };

export function useModelCatalog(): ModelCatalog {
  const [catalog, setCatalog] = useState<ModelCatalog>(LOADING);
  useEffect(() => {
    let cancelled = false;
    botClient()
      .getModelCatalog()
      .then((result) => {
        if (!cancelled) {
          setCatalog({
            models: result.models,
            state: result.state,
            message: result.message ?? null,
          });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setCatalog({
            models: [],
            state: "unavailable",
            message: error instanceof Error ? error.message : "کاتالوگ مدل در دسترس نیست",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return catalog;
}

/** First usable model of the real catalog, preferring the particle default. */
export function defaultModelOf(models: readonly string[]): string {
  if (models.includes("freepi:particle")) return "freepi:particle";
  return models[0] ?? "";
}
