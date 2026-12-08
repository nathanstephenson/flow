import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import type { DictationSettings, DictationStatus, WhisperModel } from "../protocol/settings.ts";
import { findExecutable } from "../workflows/runtime-settings.ts";

export type WhisperOptions = {
  stateRoot: string;
  path?: string;
  modelUrl?: (model: WhisperModel) => string;
  readyTimeoutMs?: number;
};

export class WhisperNotReady extends Error {}

const QUANTIZED: Record<WhisperModel, string> = {
  tiny: "ggml-tiny.en-q5_1.bin",
  base: "ggml-base.en-q5_1.bin",
  small: "ggml-small.en-q5_1.bin",
  medium: "ggml-medium.en-q5_0.bin",
};

const huggingFace = (model: WhisperModel) => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${QUANTIZED[model]}`;

export class WhisperService {
  private readonly options: WhisperOptions;
  private state: DictationStatus = { state: "stopped" };
  private child: ChildProcess | undefined;
  private port: number | undefined;
  private generation = 0;

  constructor(options: WhisperOptions) {
    this.options = options;
  }

  readonly status = (): DictationStatus => this.state;

  async restart(settings: DictationSettings): Promise<void> {
    const generation = ++this.generation;
    this.kill();
    this.state = { state: "stopped" };
    if (settings.engine !== "whisper") return;
    try {
      await this.launch(settings, () => generation === this.generation);
    } catch (error) {
      if (generation !== this.generation) return;
      this.kill();
      this.state = { state: "failed", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  stop(): void {
    this.generation++;
    this.kill();
    this.state = { state: "stopped" };
  }

  async transcribe(audio: Buffer, mediaType: string, prompt = ""): Promise<string> {
    if (this.state.state !== "ready" || this.port === undefined) throw new WhisperNotReady("Whisper dictation is not ready");
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(audio)], { type: mediaType }), "dictation");
    form.append("response_format", "json");
    if (prompt) form.append("prompt", prompt);
    const response = await fetch(`http://127.0.0.1:${this.port}/inference`, { method: "POST", body: form });
    if (!response.ok) throw new Error(`whisper-server answered ${response.status}`);
    const { text } = await response.json() as { text?: unknown };
    return typeof text === "string" ? text.trim() : "";
  }

  private async launch(settings: DictationSettings, current: () => boolean): Promise<void> {
    const search = this.options.path ?? process.env.PATH ?? "";
    const binary = settings.whisperServer ?? findExecutable("whisper-server", search);
    if (!binary) throw new Error("whisper-server was not found on PATH");

    const name = settings.model ?? "base";
    const models = join(this.options.stateRoot, "whisper");
    removeStaleModels(models);
    const model = join(models, QUANTIZED[name]);
    if (!existsSync(model)) {
      this.state = { state: "downloading" };
      await download((this.options.modelUrl ?? huggingFace)(name), model);
      if (!current()) return;
    }

    this.state = { state: "starting" };
    const port = await freePort();
    if (!current()) return;
    const child = spawn(binary, ["-m", model, "-l", "en", "--host", "127.0.0.1", "--port", String(port)], {
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, PATH: search },
    });
    this.child = child;
    let output = "";
    child.stderr!.on("data", (chunk: Buffer) => { output = (output + chunk.toString()).slice(-500); });
    const exited = (detail: string) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.state = { state: "failed", reason: `whisper-server ${detail}${output.trim() ? `: ${output.trim()}` : ""}` };
    };
    child.once("error", (error) => exited(`could not start (${error.message})`));
    child.once("exit", (code, signal) => exited(`exited (${signal ?? code})`));

    const deadline = Date.now() + (this.options.readyTimeoutMs ?? 120_000);
    for (;;) {
      if (this.child !== child) {
        const state = this.status();
        if (state.state === "failed") throw new Error(state.reason);
        return;
      }
      if (await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) break;
      if (Date.now() > deadline) throw new Error("whisper-server did not start in time");
      await delay(250);
    }
    this.port = port;
    this.state = { state: "ready" };
  }

  private kill(): void {
    const child = this.child;
    this.child = undefined;
    this.port = undefined;
    if (!child?.pid) return;
    try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL"); } catch {}
  }
}

function removeStaleModels(directory: string): void {
  if (!existsSync(directory)) return;
  const current = new Set(Object.values(QUANTIZED));
  for (const file of readdirSync(directory)) if (!current.has(file)) rmSync(join(directory, file), { force: true });
}

async function download(url: string, target: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Model download failed (${response.status})`);
  mkdirSync(dirname(target), { recursive: true });
  const partial = `${target}.${process.pid}.${Date.now()}.part`;
  try {
    await pipeline(Readable.fromWeb(response.body as WebReadableStream), createWriteStream(partial));
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}
