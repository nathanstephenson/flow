import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeBackend } from "../src/backend/fake/index.ts";
import { readOrCreateToken } from "../src/daemon/auth.ts";
import { ConfigStore } from "../src/daemon/config-store.ts";
import { SessionHost } from "../src/daemon/host.ts";
import { serve, type RunningServer } from "../src/daemon/server.ts";
import { WhisperService } from "../src/daemon/whisper.ts";

const fakeWhisperServer = `#!${process.execPath}
const { createServer } = require("node:http");
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const model = require("node:fs").readFileSync(option("-m"), "utf8");
createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("latin1");
    const prompt = /name="prompt"\\r\\n\\r\\n([^\\r]*)/.exec(body);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ text: " " + model + " heard " + (body.includes("spoken words") ? "speech" : "nothing") + (prompt ? " after " + prompt[1] : "") + "\\n" }));
  });
}).listen(Number(option("--port")), option("--host"));
`;

describe("whisper dictation", () => {
  let root: string;
  let bin: string;
  let models: Server;
  let modelUrl: string;
  let service: WhisperService;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "flow-whisper-"));
    bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    executable(join(bin, "whisper-server"), fakeWhisperServer);
    models = createServer((request, response) => {
      if (request.url === "/base") response.end("base-model");
      else { response.statusCode = 404; response.end(); }
    });
    await new Promise<void>((resolve) => models.listen(0, "127.0.0.1", resolve));
    modelUrl = `http://127.0.0.1:${(models.address() as AddressInfo).port}`;
    service = new WhisperService({ stateRoot: root, path: bin, modelUrl: (model) => `${modelUrl}/${model}`, readyTimeoutMs: 10_000 });
  });

  afterEach(async () => {
    service.stop();
    await new Promise((resolve) => models.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  it("downloads the model, starts whisper-server and transcribes through it", async () => {
    await service.restart({ engine: "whisper" });
    assert.deepEqual(service.status(), { state: "ready" });
    assert.equal(readFileSync(join(root, "whisper", "ggml-base.en-q5_1.bin"), "utf8"), "base-model");
    assert.equal(await service.transcribe(Buffer.from("spoken words"), "audio/wav"), "base-model heard speech");
    assert.equal(await service.transcribe(Buffer.from("spoken words"), "audio/wav", "earlier text"), "base-model heard speech after earlier text");
    service.stop();
    assert.deepEqual(service.status(), { state: "stopped" });
    await assert.rejects(service.transcribe(Buffer.from("x"), "audio/wav"), /not ready/);
  });

  it("fails with a reason when a binary or the model is missing", async () => {
    rmSync(join(bin, "whisper-server"));
    await service.restart({ engine: "whisper" });
    assert.deepEqual(service.status(), { state: "failed", reason: "whisper-server was not found on PATH" });

    executable(join(bin, "whisper-server"), fakeWhisperServer);
    await service.restart({ engine: "whisper", model: "tiny" });
    assert.deepEqual(service.status(), { state: "failed", reason: "Model download failed (404)" });
    assert.equal(existsSync(join(root, "whisper", "ggml-tiny.en-q5_1.bin")), false);

    await service.restart({ engine: "whisper", whisperServer: join(root, "missing") });
    assert.equal(service.status().state, "failed");
  });

  it("removes models that are no longer in the model list", async () => {
    const models = join(root, "whisper");
    mkdirSync(models, { recursive: true });
    writeFileSync(join(models, "ggml-base.en.bin"), "old");
    writeFileSync(join(models, "ggml-small.en-q5_1.bin"), "small-model");
    await service.restart({ engine: "whisper" });
    assert.deepEqual(service.status(), { state: "ready" });
    assert.equal(existsSync(join(models, "ggml-base.en.bin")), false);
    assert.equal(existsSync(join(models, "ggml-small.en-q5_1.bin")), true);
  });

  it("does nothing unless the engine is whisper", async () => {
    await service.restart({ engine: "browser" });
    assert.deepEqual(service.status(), { state: "stopped" });
  });

  describe("over the wire", () => {
    let running: RunningServer;
    let token: string;
    let config: ConfigStore;

    beforeEach(async () => {
      token = readOrCreateToken(root);
      config = new ConfigStore(root);
      const host = new SessionHost();
      host.registerBackend(new FakeBackend());
      running = await serve({ host, token, config, dictation: service, assets: {} });
    });

    afterEach(() => running.close());

    const dictate = (body: string, headers: Record<string, string> = { authorization: `Bearer ${token}` }, query = "") =>
      fetch(`${running.url}/api/dictation${query}`, { method: "POST", headers: { ...headers, "content-type": "audio/wav" }, body });

    it("refuses without a token, refuses while not ready, and transcribes once whisper is selected", async () => {
      assert.equal((await dictate("spoken words", {})).status, 401);

      const early = await dictate("spoken words");
      assert.equal(early.status, 409);
      assert.match(((await early.json()) as { error: string }).error, /not ready/);

      const saved = await fetch(`${running.url}/api/config`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ dictation: { engine: "whisper" } }),
      });
      assert.equal(saved.status, 200);
      const deadline = Date.now() + 10_000;
      while (service.status().state !== "ready" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));

      const configured = await (await fetch(`${running.url}/api/config`, { headers: { authorization: `Bearer ${token}` } })).json() as Record<string, unknown>;
      assert.deepEqual(configured["dictationStatus"], { state: "ready" });

      const heard = await dictate("spoken words");
      assert.equal(heard.status, 200);
      assert.deepEqual(await heard.json(), { text: "base-model heard speech" });
      const prompted = await dictate("spoken words", undefined, "?prompt=earlier%20text");
      assert.deepEqual(await prompted.json(), { text: "base-model heard speech after earlier text" });
    });

    it("refuses a recording over the limit", async () => {
      assert.equal((await dictate("x".repeat(10_000_001))).status, 413);
    });
  });
});

function executable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}
