import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

import type { BackendModels } from "../src/protocol/events.ts";

type Answer = { ok: boolean; status?: number; json?: () => Promise<BackendModels[]> };

it("shows each backend's models as it answers, and keeps a failure to its own backend", async () => {
  const asked = new Map<string, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>();
  let listings: Record<string, BackendModels | undefined> = {};
  let mounted = false;
  const module = { exports: {} as { useBackendModels: (backends: string[]) => { catalogue: BackendModels[]; refresh: (backend: string) => Promise<void> } } };
  const code = transformSync(readFileSync(new URL("../web/src/models.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" }).code;
  runInNewContext(code, { module, exports: module.exports, encodeURIComponent, require: (name: string) => name === "react" ? {
    useState: () => [listings, (update: (current: typeof listings) => typeof listings) => { listings = update(listings); }],
    useMemo: (factory: () => unknown) => factory(),
    useEffect: (effect: () => void) => { if (!mounted) { mounted = true; effect(); } },
  } : { authenticatedFetch: (path: string) => new Promise((resolve, reject) => { asked.set(path, { resolve, reject }); }) } });
  const render = () => module.exports.useBackendModels(["claude", "pi", "fake"]);
  const shown = () => JSON.parse(JSON.stringify(render().catalogue)) as BackendModels[];
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const claude: BackendModels = { backend: "claude", models: [{ id: "opus" }] };
  const pi: BackendModels = { backend: "pi", models: [{ id: "gpt" }] };

  assert.deepEqual(shown(), []);
  assert.deepEqual([...asked.keys()], ["/api/models?backend=claude", "/api/models?backend=pi", "/api/models?backend=fake"]);

  asked.get("/api/models?backend=claude")!.resolve({ ok: true, json: async () => [claude] });
  await settle();
  assert.deepEqual(shown(), [claude]);

  asked.get("/api/models?backend=pi")!.resolve({ ok: false, status: 500 });
  asked.get("/api/models?backend=fake")!.reject(new Error("offline"));
  await settle();
  const failed = shown();
  assert.deepEqual(failed[0], claude);
  assert.match(failed[1]!.problem!, /failed \(500\)/);
  assert.match(failed[2]!.problem!, /Could not reach/);

  void render().refresh("pi");
  assert.deepEqual(shown().map((entry) => entry.backend), ["claude", "fake"]);
  asked.get("/api/models?backend=pi&refresh=1")!.resolve({ ok: true, json: async () => [pi] });
  await settle();
  assert.deepEqual(shown().slice(0, 2), [claude, pi]);
});
