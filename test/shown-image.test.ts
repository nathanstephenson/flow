import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeBackend } from "../src/backend/fake/index.ts";
import type { BackendCreateOptions } from "../src/backend/types.ts";
import type { SessionTools } from "../src/backend/session-tools.ts";
import { reduceAll } from "../src/client/reduce.ts";
import { readOrCreateToken } from "../src/daemon/auth.ts";
import { CommandRefused, SessionHost } from "../src/daemon/host.ts";
import { serve } from "../src/daemon/server.ts";
import { MAX_SHOWN_IMAGE_BYTES, sniffImage } from "../src/daemon/shown-images.ts";
import { TranscriptStore } from "../src/daemon/store.ts";
import { mediaTypeOf } from "../src/protocol/attachments.ts";
import type { AgentEvent, LoggedEvent } from "../src/protocol/events.ts";

/** Shown Images: files in the Scope an agent shows the human, copied beside the transcript (CONTEXT.md). */

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000000500010d0a2db40000000049454e44ae426082", "hex");
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");

class CaptureBackend extends FakeBackend {
  tools: SessionTools[] = [];
  override async create(options: BackendCreateOptions) {
    if (options.sessionTools) this.tools.push(options.sessionTools);
    return super.create(options);
  }
}

describe("Shown Images", () => {
  let root: string;
  let scope: string;
  let outside: string;
  let store: TranscriptStore;
  let backend: CaptureBackend;
  let host: SessionHost;
  let sessionId: string;
  let tools: SessionTools;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "flow-shown-"));
    scope = join(root, "scope");
    outside = join(root, "outside");
    mkdirSync(join(scope, "out"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(scope, "out", "chart.png"), PNG);
    writeFileSync(join(scope, "anim.gif"), GIF);
    writeFileSync(join(outside, "secret.png"), PNG);
    store = new TranscriptStore(join(root, "state"));
    backend = new CaptureBackend({ fork: true });
    host = new SessionHost({ store });
    host.registerBackend(backend);
    sessionId = await host.create({ scope, backend: "fake" });
    tools = backend.tools[0]!;
  });

  afterEach(async () => {
    await host.shutdown();
    rmSync(root, { recursive: true, force: true });
  });

  const events = (id = sessionId): AgentEvent[] => host.logFor(id).since(0).map(entry => entry.event);
  const shown = (id = sessionId) => events(id).filter(event => event.type === "shown_image");
  const stored = (id = sessionId) => existsSync(store.attachmentsDir(id)) ? readdirSync(store.attachmentsDir(id)).sort() : [];

  it("copies Scope files beside the transcript and logs only their ids", async () => {
    const result = await tools.showImage({ paths: ["out/chart.png", join(scope, "anim.gif")], caption: "Before and after" }, "call-1");
    assert.deepEqual(result, { shown: 2, note: "The human can see these images in the transcript. They are not in your context." });
    const [event] = shown();
    assert.ok(event?.type === "shown_image");
    assert.equal(event.callId, "call-1");
    assert.equal(event.caption, "Before and after");
    assert.deepEqual(event.images.map(mediaTypeOf), ["image/png", "image/gif"]);
    assert.deepEqual(stored(), [...event.images].sort());
    assert.deepEqual(store.readAttachment(sessionId, event.images[0]!), PNG);
    assert.ok(!JSON.stringify(event).includes(scope), "the transcript names ids, never Scope paths");
  });

  it("mints a row id when the backend did not name its call", async () => {
    await tools.showImage({ paths: ["out/chart.png"] });
    const [event] = shown();
    assert.match(event?.type === "shown_image" ? event.callId : "", /^shown-/);
  });

  describe("what it refuses, writing nothing", () => {
    const refuses = async (paths: string[], expected: RegExp) => {
      await assert.rejects(tools.showImage({ paths }, "call"), (error: unknown) => error instanceof CommandRefused && expected.test(error.message));
      assert.deepEqual(shown(), []);
      assert.deepEqual(stored(), []);
    };

    it("refuses a path outside the Scope", async () => {
      await refuses(["out/chart.png", join(outside, "secret.png")], /outside your Scope/);
      await refuses(["../outside/secret.png"], /outside your Scope/);
    });

    it("refuses a symlink inside the Scope that escapes it", async () => {
      symlinkSync(join(outside, "secret.png"), join(scope, "link.png"));
      await refuses(["link.png"], /outside your Scope/);
    });

    it("refuses a missing file with a hint about where to write it", async () => {
      await refuses(["/tmp/definitely-not-here-flow.png"], /not found.*inside your Scope/);
    });

    it("refuses a file that is not a supported image, whatever its extension", async () => {
      writeFileSync(join(scope, "fake.png"), "<svg/>");
      await refuses(["fake.png"], /not a PNG, JPEG, GIF or WebP/);
      await refuses(["out"], /not a file/);
    });

    it("refuses a file over 5 MB", async () => {
      writeFileSync(join(scope, "big.png"), Buffer.concat([PNG, Buffer.alloc(MAX_SHOWN_IMAGE_BYTES)]));
      await refuses(["big.png"], /5 MB/);
    });

    it("refuses more than ten images", async () => {
      await assert.rejects(tools.showImage({ paths: Array(11).fill("out/chart.png") }));
      assert.deepEqual(stored(), []);
    });
  });

  it("puts the images on the tool row, whichever is logged first", async () => {
    const log = (events: AgentEvent[]): LoggedEvent[] => events.map((event, index) => ({ seq: index + 1, sessionId, at: "2026-12-03T00:00:00.000Z", event }));
    const started: AgentEvent = { type: "tool_started", callId: "c", name: "mcp__flow_sessions__show_image", input: { paths: ["a.png"] } };
    const image: AgentEvent = { type: "shown_image", callId: "c", images: ["00000000-0000-0000-0000-000000000000.png"], caption: "Chart" };
    const ended: AgentEvent = { type: "tool_ended", callId: "c", result: "ok", isError: false };
    for (const order of [[started, image, ended], [image, started, ended]]) {
      const rows = reduceAll(log(order)).entries;
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.ok(row?.kind === "tool");
      assert.equal(row.name, "mcp__flow_sessions__show_image");
      assert.equal(row.status, "complete");
      assert.deepEqual(row.shown, { images: ["00000000-0000-0000-0000-000000000000.png"], caption: "Chart" });
    }
    const alone = reduceAll(log([{ type: "shown_image", callId: "shown-1", images: [] }])).entries[0];
    assert.ok(alone?.kind === "tool" && alone.name === "show_image" && alone.status === "complete");
  });

  it("serves the images through the attachments route", async () => {
    await tools.showImage({ paths: ["out/chart.png"] }, "call");
    const [event] = shown();
    const id = event?.type === "shown_image" ? event.images[0]! : "";
    const token = readOrCreateToken(join(root, "state"));
    const running = await serve({ host, token, store, assets: {} });
    try {
      const url = `${running.url}/api/sessions/${sessionId}/attachments/${id}`;
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/png");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
      assert.equal((await fetch(url)).status, 401);
    } finally {
      await running.close();
    }
  });

  it("copies the images a Fork's prefix shows, and a Reap takes them away", async () => {
    await host.send(sessionId, "first", "now");
    const callId = backend.latest.useTool("show_image", {}, "ok");
    await tools.showImage({ paths: ["out/chart.png"] }, callId);
    backend.latest.completeTurn();
    await host.send(sessionId, "second", "now");
    backend.latest.completeTurn();
    const second = events().findLast(event => event.type === "user_message");
    const forkId = await host.fork(sessionId, second?.type === "user_message" ? second.id : "");
    const [copied] = shown(forkId);
    assert.ok(copied?.type === "shown_image");
    assert.deepEqual(store.readAttachment(forkId, copied.images[0]!), PNG);
    const forked = reduceAll(host.logFor(forkId).since(0) as LoggedEvent[]).entries.find(entry => entry.kind === "tool" && entry.id === callId);
    assert.ok(forked?.kind === "tool" && forked.shown?.images[0] === copied.images[0]);

    store.deleteSession(sessionId);
    assert.equal(existsSync(store.attachmentsDir(sessionId)), false);
    assert.deepEqual(store.readAttachment(forkId, copied.images[0]!), PNG, "the Fork's copy is its own");
  });
});

describe("sniffImage", () => {
  it("names the four media types by content", () => {
    assert.equal(sniffImage(PNG), "image/png");
    assert.equal(sniffImage(GIF), "image/gif");
    assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
    assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1")), "image/webp");
    assert.equal(sniffImage(Buffer.from("<svg/>")), undefined);
    assert.equal(sniffImage(Buffer.alloc(0)), undefined);
  });
});
