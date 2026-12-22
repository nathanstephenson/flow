import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it, beforeEach, afterEach } from "node:test";

import { resolveBackendRuntime } from "../src/daemon/backend-runtimes.ts";

function executable(path: string, body = "exit 0"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function piInstall(root: string, version: string): { bin: string; packageRoot: string } {
  const packageRoot = join(root, "lib/node_modules/@earendil-works/pi-coding-agent");
  executable(join(packageRoot, "dist/cli.js"));
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version,
    type: "module", exports: { ".": "./index.js" } }));
  writeFileSync(join(packageRoot, "index.js"), "export const marker = 'external-coding-agent';\n");
  const ai = join(packageRoot, "node_modules/@earendil-works/pi-ai");
  mkdirSync(join(ai, "providers"), { recursive: true });
  writeFileSync(join(ai, "package.json"), JSON.stringify({ name: "@earendil-works/pi-ai", version, type: "module",
    exports: { ".": "./index.js", "./providers/all": "./providers/all.js" } }));
  writeFileSync(join(ai, "index.js"), "export const marker = 'external-ai';\n");
  writeFileSync(join(ai, "providers/all.js"), "export const marker = 'external-ai-providers';\n");
  mkdirSync(join(root, "bin"), { recursive: true });
  const bin = join(root, "bin/pi");
  symlinkSync(join(packageRoot, "dist/cli.js"), bin);
  return { bin, packageRoot: realpathSync(packageRoot) };
}

describe("backend runtime resolution", () => {
  let root: string;
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "flow-backend-runtime-"))); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const claude = (path: string, version: string) => executable(path, `echo "${version} (Claude Code)"`);
  const floor = JSON.parse(readFileSync(new URL("../node_modules/@anthropic-ai/claude-agent-sdk/package.json", import.meta.url), "utf8")).claudeCodeVersion as string;
  const newer = floor.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  const older = floor.replace(/\d+$/, (patch) => String(Number(patch) - 1));
  const bundledPi = JSON.parse(readFileSync(new URL("../node_modules/@earendil-works/pi-coding-agent/package.json", import.meta.url), "utf8")).version as string;
  const piMajor = bundledPi.split(".")[0]!;

  it("prefers FLOW_CLAUDE_PATH, then the setting, then claude on PATH, then the bundled copy", () => {
    const env = claude(join(root, "env/claude"), older);
    const setting = claude(join(root, "setting/claude"), newer);
    const onPath = claude(join(root, "path/claude"), floor);
    const PATH = join(root, "path");
    assert.deepEqual(resolveBackendRuntime("claude", { claude: { path: setting } }, { PATH, FLOW_CLAUDE_PATH: env }),
      { path: env, source: "env", version: older, claudePath: env, key: `${env}@${older}` });
    assert.deepEqual(resolveBackendRuntime("claude", { claude: { path: setting } }, { PATH }),
      { path: setting, source: "setting", version: newer, claudePath: setting, key: `${setting}@${newer}` });
    assert.deepEqual(resolveBackendRuntime("claude", {}, { PATH }), { path: onPath, source: "path", version: floor, claudePath: onPath, key: `${onPath}@${floor}` });
    assert.deepEqual(resolveBackendRuntime("claude", {}, { PATH: join(root, "empty") }), { source: "bundled" });
  });

  it("reports but does not use a Claude Code older than the bundled one, and a new version changes the key", () => {
    const path = claude(join(root, "path/claude"), older);
    const runtime = resolveBackendRuntime("claude", {}, { PATH: join(root, "path") });
    assert.equal(runtime.claudePath, undefined);
    assert.equal(runtime.version, older);
    assert.match(runtime.warning ?? "", new RegExp(`older than ${floor.replaceAll(".", "\\.")}.*bundled copy`));
    claude(path, `${newer}   `);
    assert.equal(resolveBackendRuntime("claude", {}, { PATH: join(root, "path") }).key, `${path}@${newer}`);
  });

  it("treats Flow's own node_modules/.bin on PATH as the bundled copy, as npm start puts it there", () => {
    const ownBin = join(process.cwd(), "node_modules/.bin");
    assert.equal(realpathSync(join(ownBin, "pi")).includes("node_modules/@earendil-works/pi-coding-agent"), true);
    assert.deepEqual(resolveBackendRuntime("pi", {}, { PATH: ownBin }), { source: "bundled" });
  });

  it("ignores FLOW_CLAUDE_PATH for Pi and prefers the setting, then pi on PATH, then the bundled copy", () => {
    const setting = piInstall(join(root, "setting"), `${piMajor}.99.0`);
    const onPath = piInstall(join(root, "path"), bundledPi);
    const env = { PATH: join(root, "path/bin"), FLOW_CLAUDE_PATH: "/env/claude" };
    assert.deepEqual(resolveBackendRuntime("pi", { pi: { path: setting.bin } }, env),
      { path: setting.bin, source: "setting", version: `${piMajor}.99.0`, piPackage: setting.packageRoot, key: `${setting.packageRoot}@${piMajor}.99.0` });
    assert.deepEqual(resolveBackendRuntime("pi", {}, env),
      { path: onPath.bin, source: "path", version: bundledPi, piPackage: onPath.packageRoot, key: `${onPath.packageRoot}@${bundledPi}` });
    assert.deepEqual(resolveBackendRuntime("pi", {}, { PATH: join(root, "empty") }), { source: "bundled" });
  });

  it("uses the bundled Pi with a warning for another major version, an older version, or a binary outside an npm package", () => {
    for (const version of [`${Number(piMajor) + 1}.0.0`, `${piMajor}.0.0-old`]) {
      const install = piInstall(join(root, version), version);
      const runtime = resolveBackendRuntime("pi", {}, { PATH: join(root, version, "bin") });
      assert.equal(runtime.piPackage, undefined);
      assert.equal(runtime.path, install.bin);
      assert.match(runtime.warning ?? "", new RegExp(`Pi ${version.replaceAll(".", "\\.")}.*bundled Pi`));
    }
    const loose = executable(join(root, "loose/pi"));
    const looseRuntime = resolveBackendRuntime("pi", {}, { PATH: join(root, "loose") });
    assert.equal(looseRuntime.piPackage, undefined);
    assert.equal(looseRuntime.path, loose);
    assert.match(looseRuntime.warning ?? "", /not an npm install of Pi.*bundled Pi/);
  });

  it("loads Pi and its pi-ai from the external package once the resolve hook is registered", () => {
    const install = piInstall(join(root, "path"), "1.99.0");
    const script = `
      import { usePiPackage } from ${JSON.stringify(new URL("../src/backend/pi/package.ts", import.meta.url).href)};
      usePiPackage(${JSON.stringify(install.packageRoot)});
      const markers = await Promise.all(["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@earendil-works/pi-ai/providers/all"]
        .map(async (name) => (await import(name)).marker));
      console.log(JSON.stringify(markers));`;
    const output = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script],
      { cwd: dirname(new URL(import.meta.url).pathname), encoding: "utf8" });
    assert.deepEqual(JSON.parse(output), ["external-coding-agent", "external-ai", "external-ai-providers"]);
  });
});
