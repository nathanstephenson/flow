import { useEffect, useMemo, useState } from "react";

import type { BackendModels } from "../../src/protocol/events.ts";
import { authenticatedFetch } from "@/authentication.ts";

/**
 * What each Backend Adapter can reach, from `GET /api/models`.
 *
 * Two callers now — the Providers section, which needs a list to configure a Default Model against,
 * and the New Agent Session view, which needs one to preselect a model and to know whether that
 * model can be shown an Attachment. Moved out of `settings-providers.tsx` rather than copied,
 * because a second copy of this fetch would be a second answer to "which models exist" able to
 * disagree with the first.
 *
 * Answering spawns a process per backend, so the Session Host memoises it for its own life
 * (ADR 0020) — which is what makes a fetch on every arrival at either view acceptable, and why
 * `refresh` exists as the deliberate way to re-ask.
 */
export function useModelCatalogue(): {
  catalogue: BackendModels[] | undefined;
  loading: boolean;
  refresh: () => Promise<void>;
  problem: string | undefined;
} {
  const [catalogue, setCatalogue] = useState<BackendModels[] | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const load = async (refresh: boolean): Promise<void> => {
    setLoading(true);
    setProblem(undefined);
    try {
      const response = await authenticatedFetch(`/api/models${refresh ? "?refresh=1" : ""}`);
      if (!response.ok) {
        setProblem(`Model capability discovery failed (${response.status}).`);
        return;
      }
      setCatalogue((await response.json()) as BackendModels[]);
    } catch {
      setProblem("Could not reach the Session Host to confirm model Effort support.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(false);
    // On mount only: the host caches the answer, so re-asking on every render would be a request
    // per keystroke for a list that cannot have moved. "Check again" is the way to re-ask.
  }, []);

  return { catalogue, loading, problem, refresh: () => load(true) };
}

export function useBackendModels(backends: readonly string[]): {
  catalogue: BackendModels[];
  refresh: (backend: string) => Promise<void>;
} {
  const [listings, setListings] = useState<Record<string, BackendModels | undefined>>({});

  const load = async (backend: string, refresh: boolean): Promise<void> => {
    setListings((current) => ({ ...current, [backend]: undefined }));
    const listing = await fetchBackendModels(backend, refresh);
    setListings((current) => ({ ...current, [backend]: listing }));
  };

  useEffect(() => {
    for (const backend of backends) void load(backend, false);
  }, [backends.join("\n")]);

  const catalogue = useMemo(() => backends.flatMap((backend) => listings[backend] ?? []), [backends.join("\n"), listings]);
  return { catalogue, refresh: (backend) => load(backend, true) };
}

async function fetchBackendModels(backend: string, refresh: boolean): Promise<BackendModels> {
  const failure = (problem: string): BackendModels => ({ backend, models: [], problem });
  try {
    const response = await authenticatedFetch(`/api/models?backend=${encodeURIComponent(backend)}${refresh ? "&refresh=1" : ""}`);
    if (!response.ok) return failure(`Model capability discovery failed (${response.status}).`);
    const [listing] = (await response.json()) as BackendModels[];
    return listing ?? failure(`${backend} did not answer.`);
  } catch {
    return failure("Could not reach the Session Host to confirm model Effort support.");
  }
}
