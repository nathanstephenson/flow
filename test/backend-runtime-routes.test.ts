import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { BackendRuntimeService } from "../src/daemon/backend-runtimes.ts";
import { ConfigStore } from "../src/daemon/config-store.ts";
import { SessionHost } from "../src/daemon/host.ts";
import { serve } from "../src/daemon/server.ts";
import type { BackendRuntimeName, BackendRuntimeStatus } from "../src/protocol/settings.ts";

function script(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

async function fixture(t: TestContext, npm: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flow-backend-runtime-routes-")));
  const tools = join(root, "tools"), prefix = join(root, "prefix");
  mkdirSync(tools);
  mkdirSync(join(prefix, "bin"), { recursive: true });
  script(join(tools, "npm"), npm.replaceAll("$PREFIX", prefix));
  const path = process.env.PATH;
  process.env.PATH = `${tools}:/usr/bin:/bin`;
  const config = new ConfigStore(join(root, "state"));
  const changed: BackendRuntimeName[] = [];
  const runtimes = new BackendRuntimeService({
    settings: config.backendRuntimes, save: (settings) => config.update({ backendRuntimes: settings }),
    changed: (name) => changed.push(name), fetch: async () => Response.json({ version: "9.9.9" }),
  });
  const running = await serve({ host: new SessionHost(), token: "secret", assets: {}, config, backendRuntimes: runtimes });
  t.after(async () => { process.env.PATH = path; await running.close(); rmSync(root, { recursive: true, force: true }); });
  const post = (backend: string, action: string) => fetch(`${running.url}/api/backend-runtimes/${backend}/${action}`,
    { method: "POST", headers: { cookie: "flow=secret" } });
  const status = async (name: BackendRuntimeName): Promise<BackendRuntimeStatus> =>
    ((await (await fetch(`${running.url}/api/config`, { headers: { cookie: "flow=secret" } })).json()) as { backendRuntimeStatus: Record<string, BackendRuntimeStatus> }).backendRuntimeStatus[name]!;
  const settled = async (name: BackendRuntimeName) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const current = await status(name);
      if (current.job.state !== "installing" && current.job.state !== "updating" && (current.job.state === "failed" || current.version)) return current;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail("backend runtime job did not settle");
  };
  return { url: running.url, prefix, config, changed, post, status, settled };
}

const installing = `case "$1" in
  install) printf '#!/bin/sh\\nif [ "$1" = update ]; then echo updated > "$0.updated"; else echo "2.1.400 (Claude Code)"; fi\\n' > "$PREFIX/bin/claude"; chmod 755 "$PREFIX/bin/claude";;
  prefix) echo "$PREFIX";;
esac`;

test("Install runs npm, saves the installed path when PATH does not reach it, and clears the model probes", async (t) => {
  const f = await fixture(t, installing);
  assert.deepEqual(await f.status("claude"), { source: "bundled", job: { state: "idle" } });
  const accepted = await f.post("claude", "install");
  assert.equal(accepted.status, 202);
  assert.equal(((await accepted.json()) as BackendRuntimeStatus).job.state, "installing");
  const done = await f.settled("claude");
  assert.deepEqual(done, { path: join(f.prefix, "bin/claude"), source: "setting", version: "2.1.400", latest: "9.9.9", job: { state: "idle" } });
  assert.deepEqual(f.config.backendRuntimes(), { claude: { path: join(f.prefix, "bin/claude") } });
  assert.deepEqual(f.changed, ["claude"]);
  assert.equal((await f.post("claude", "install")).status, 409);
});

test("Update runs the binary's own updater, and is refused for the bundled copy", async (t) => {
  const f = await fixture(t, installing);
  assert.equal((await f.post("claude", "update")).status, 409);
  await f.post("claude", "install");
  await f.settled("claude");
  assert.equal((await f.post("claude", "update")).status, 202);
  await f.settled("claude");
  assert.deepEqual(f.changed, ["claude", "claude"]);
  assert.ok(existsSync(`${join(f.prefix, "bin/claude")}.updated`));
});

test("a failed install keeps npm's error text and saves nothing", async (t) => {
  const f = await fixture(t, `echo "npm error code EACCES" >&2; echo "npm error path /usr/lib/node_modules" >&2; exit 243`);
  await f.post("pi", "install");
  const failed = await f.settled("pi");
  assert.deepEqual(failed.job, { state: "failed", reason: "npm error code EACCES\nnpm error path /usr/lib/node_modules" });
  assert.deepEqual(f.config.backendRuntimes(), {});
  assert.equal((await f.post("codex", "install")).status, 404);
});

test("saving a backend runtime path resets that backend", async (t) => {
  const f = await fixture(t, installing);
  const response = await fetch(`${f.url}/api/config`, {
    method: "PUT", headers: { cookie: "flow=secret", "content-type": "application/json" },
    body: JSON.stringify({ backendRuntimes: { pi: { path: "/opt/pi" } } }),
  });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { backendRuntimeStatus: Record<string, BackendRuntimeStatus> }).backendRuntimeStatus.pi!.source, "setting");
  assert.deepEqual(f.changed, ["pi"]);
});
