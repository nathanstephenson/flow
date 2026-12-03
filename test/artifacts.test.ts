import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeBackend } from "../src/backend/fake/index.ts";
import type { BackendCreateOptions } from "../src/backend/types.ts";
import type { SessionTools } from "../src/backend/session-tools.ts";
import { reduceAll } from "../src/client/reduce.ts";
import { entryMatches } from "../src/client/search.ts";
import { readOrCreateToken } from "../src/daemon/auth.ts";
import { ArtifactComments, ArtifactRefused, readArtifactBundle, renderArtifactDocument, scanCss, scanHtml } from "../src/daemon/artifacts.ts";
import { CommandRefused, SessionHost } from "../src/daemon/host.ts";
import { serve } from "../src/daemon/server.ts";
import { TranscriptStore } from "../src/daemon/store.ts";
import { MAX_ARTIFACT_ASSETS, MAX_ARTIFACT_HTML_BYTES, type ArtifactCommentsChanged, type ArtifactThread } from "../src/protocol/artifacts.ts";
import type { AgentEvent, LoggedEvent } from "../src/protocol/events.ts";

/** Artifacts: interactive HTML an agent shows the human, revised by id and commented on (CONTEXT.md, ADR 0051). */

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000000500010d0a2db40000000049454e44ae426082", "hex");

class CaptureBackend extends FakeBackend {
  tools: SessionTools[] = [];
  override async create(options: BackendCreateOptions) {
    if (options.sessionTools) this.tools.push(options.sessionTools);
    return super.create(options);
  }
}

const PLAN = `<!DOCTYPE html>
<html><head><title>Plan</title>
<link rel="stylesheet" href="style.css">
<style>.hero { background: url('img/bg.png') }</style>
</head><body>
<h1 id="top">The plan</h1>
<p>First we do one thing. Then we do another thing.</p>
<img src="img/chart.png" srcset="img/chart.png 1x, img/chart@2x.png 2x" alt="chart">
<img src="data:image/png;base64,AAAA">
<img src="https://example.com/remote.png">
<a href="other.html">not bundled</a>
<script src="app.js"></script>
<script>if (1 < 2) document.body.dataset.ran = "yes";</script>
</body></html>`;

function writeScope(scope: string): void {
  mkdirSync(join(scope, "img"), { recursive: true });
  writeFileSync(join(scope, "plan.html"), PLAN);
  writeFileSync(join(scope, "style.css"), "@font-face { src: url(fonts/a.woff2) } body { color: red }");
  mkdirSync(join(scope, "fonts"));
  writeFileSync(join(scope, "fonts", "a.woff2"), "wOF2-font");
  writeFileSync(join(scope, "img", "bg.png"), PNG);
  writeFileSync(join(scope, "img", "chart.png"), PNG);
  writeFileSync(join(scope, "img", "chart@2x.png"), Buffer.concat([PNG, Buffer.from([0])]));
  writeFileSync(join(scope, "app.js"), "window.appLoaded = true;");
}

describe("scanning an Artifact's references", () => {
  it("finds src, srcset, stylesheet hrefs and CSS urls, and skips scripts' text and anchors", () => {
    const values = scanHtml(PLAN).map(span => span.value);
    assert.deepEqual(values, ["style.css", "img/bg.png", "img/chart.png", "img/chart.png 1x, img/chart@2x.png 2x", "data:image/png;base64,AAAA", "https://example.com/remote.png", "app.js"]);
    assert.deepEqual(scanCss(`a{background:url( "x.png" )} @import 'b.css'; b{src:url(c.woff)}`).map(span => span.value), ["x.png", "b.css", "c.woff"]);
    const html = `<div style="background:url(s.png)"></div><!-- <img src="commented.png"> --><svg><image href="i.png"/></svg>`;
    assert.deepEqual(scanHtml(html).map(span => [span.value, html.slice(span.start, span.end)]), [["s.png", "s.png"], ["i.png", "i.png"]]);
  });
});

describe("Artifacts", () => {
  let root: string;
  let scope: string;
  let outside: string;
  let store: TranscriptStore;
  let backend: CaptureBackend;
  let host: SessionHost;
  let sessionId: string;
  let tools: SessionTools;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "flow-artifact-"));
    scope = join(root, "scope");
    outside = join(root, "outside");
    mkdirSync(scope, { recursive: true });
    mkdirSync(outside);
    writeScope(scope);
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
  const shown = (id = sessionId) => events(id).filter((event): event is Extract<AgentEvent, { type: "shown_artifact" }> => event.type === "shown_artifact");
  const stored = (id = sessionId) => existsSync(store.artifactsDir(id)) ? readdirSync(store.artifactsDir(id), { recursive: true }).map(String).sort() : [];

  it("copies the HTML and its assets beside the transcript and returns an artifactId and revision 1", async () => {
    const result = await tools.showArtifact({ path: "plan.html", title: "The plan" }, "call-1") as { artifactId: string; revision: number; assets: number; skipped: string[] };
    assert.equal(result.revision, 1);
    assert.equal(result.assets, 5, "stylesheet, font, two distinct images and the script: identical bytes are stored once");
    assert.deepEqual(result.skipped, ["https://example.com/remote.png"]);
    const [event] = shown();
    assert.ok(event);
    assert.equal(event.callId, "call-1");
    assert.equal(event.artifactId, result.artifactId);
    assert.equal(event.title, "The plan");
    assert.equal(event.files.html, "index.html");
    assert.equal(event.files.assets.length, 5);
    assert.ok(!JSON.stringify(event).includes(scope), "the transcript never names Scope paths");
    const dir = join(store.artifactsDir(sessionId), result.artifactId, "r1");
    assert.equal(readFileSync(join(dir, "index.html"), "utf8"), PLAN);
  });

  it("adds a revision by id, and earlier revisions stay as they were", async () => {
    const first = await tools.showArtifact({ path: "plan.html", title: "Plan" }, "c1") as { artifactId: string };
    writeFileSync(join(scope, "plan.html"), "<p>Version two</p>");
    const second = await tools.showArtifact({ path: "plan.html", title: "Plan v2", artifact: first.artifactId }, "c2") as { artifactId: string; revision: number };
    assert.equal(second.artifactId, first.artifactId);
    assert.equal(second.revision, 2);
    const other = await tools.showArtifact({ path: "plan.html", title: "Another" }, "c3") as { artifactId: string; revision: number };
    assert.notEqual(other.artifactId, first.artifactId, "never matched by path");
    assert.equal(other.revision, 1);
    assert.match(host.artifacts.document(sessionId, first.artifactId, 1).html, /The plan/);
    assert.match(host.artifacts.document(sessionId, first.artifactId, 2).html, /Version two/);
    const list = host.artifacts.list(sessionId);
    assert.deepEqual(list.map(item => [item.title, item.revisions]), [["Plan v2", [1, 2]], ["Another", [1]]]);
  });

  describe("what it refuses, writing nothing", () => {
    const refuses = async (input: Parameters<SessionTools["showArtifact"]>[0], expected: RegExp) => {
      await assert.rejects(tools.showArtifact(input, "call"), (error: unknown) => error instanceof CommandRefused && expected.test(error.message));
      assert.deepEqual(shown(), []);
      assert.deepEqual(stored().filter(path => !path.startsWith(".")), []);
    };

    it("refuses an unknown artifactId", async () => {
      await refuses({ path: "plan.html", title: "T", artifact: "3f0e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f" }, /No Artifact/);
    });

    it("refuses an HTML file outside the Scope, a symlink escape, a missing file or a non-HTML file", async () => {
      writeFileSync(join(outside, "x.html"), "<p>x</p>");
      await refuses({ path: join(outside, "x.html"), title: "T" }, /outside your Scope/);
      symlinkSync(join(outside, "x.html"), join(scope, "link.html"));
      await refuses({ path: "link.html", title: "T" }, /outside your Scope/);
      await refuses({ path: "missing.html", title: "T" }, /not found/);
      await refuses({ path: "style.css", title: "T" }, /not an \.html file/);
    });

    it("refuses an asset outside the Scope or missing, listing every one", async () => {
      writeFileSync(join(scope, "bad.html"), `<img src="../outside/secret.png"><img src="nope.png">`);
      await refuses({ path: "bad.html", title: "T" }, /secret\.png: outside your Scope[\s\S]*nope\.png: not found/);
      symlinkSync(join(outside, "secret.png"), join(scope, "escape.png"));
      writeFileSync(join(scope, "escape.html"), `<img src="escape.png">`);
      await refuses({ path: "escape.html", title: "T" }, /outside your Scope/);
    });

    it("refuses an oversized HTML file, too many assets, and an image that is not one", async () => {
      writeFileSync(join(scope, "big.html"), Buffer.alloc(MAX_ARTIFACT_HTML_BYTES + 1, 32));
      await refuses({ path: "big.html", title: "T" }, /5 MB/);
      const many = Array.from({ length: MAX_ARTIFACT_ASSETS + 1 }, (_, index) => {
        writeFileSync(join(scope, `a${index}.js`), `// ${index}`);
        return `<script src="a${index}.js"></script>`;
      }).join("");
      writeFileSync(join(scope, "many.html"), many);
      await refuses({ path: "many.html", title: "T" }, /more than 100 assets/);
      writeFileSync(join(scope, "fake.png"), "<svg/>");
      writeFileSync(join(scope, "fake.html"), `<img src="fake.png">`);
      await refuses({ path: "fake.html", title: "T" }, /not a PNG/);
    });
  });

  describe("the rendered document", () => {
    it("puts the CSP first and once, inlines every stored reference, and adds the bridge", async () => {
      const { artifactId } = await tools.showArtifact({ path: "plan.html", title: "Plan" }, "c") as { artifactId: string };
      const { html, nonce } = host.artifacts.document(sessionId, artifactId, 1);
      assert.ok(html.startsWith(`<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none';`));
      assert.equal(html.match(/Content-Security-Policy/g)?.length, 1);
      assert.match(html, /connect-src 'none'/);
      assert.equal(html.match(/<!DOCTYPE/gi)?.length, 1, "the agent's doctype is dropped");
      assert.ok(html.includes(JSON.stringify(nonce)), "the bridge carries this render's nonce");
      assert.match(html, /<link rel="stylesheet" href="data:text\/css;base64,/);
      assert.match(html, /url\('data:image\/png;base64,/);
      assert.match(html, /<img src="data:image\/png;base64,[^"]+" srcset="data:image\/png;base64,[^ ]+ 1x, data:image\/png;base64,[^ ]+ 2x"/);
      assert.match(html, /<script src="data:text\/javascript;base64,/);
      assert.match(html, /https:\/\/example\.com\/remote\.png/, "a remote reference is left for the CSP to block");
      assert.match(html, /<a href="other\.html">/);
      const css = Buffer.from(/href="data:text\/css;base64,([^"]+)"/.exec(html)![1]!, "base64").toString();
      assert.match(css, /url\(data:font\/woff2;base64,/, "a stylesheet's own urls are inlined too");
      assert.notEqual(host.artifacts.document(sessionId, artifactId, 1).nonce, nonce, "each render has its own nonce");
    });

    it("keeps hostile HTML behind the CSP", async () => {
      writeFileSync(join(scope, "hostile.html"), `<script>alert(1)</script><!doctype html><html><head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example"><meta http-equiv="Content-Security-Policy" content="script-src *"></head><body>x</body></html>`);
      const { artifactId } = await tools.showArtifact({ path: "hostile.html", title: "Hostile" }, "c") as { artifactId: string };
      const { html } = host.artifacts.document(sessionId, artifactId, 1);
      assert.ok(html.indexOf("default-src 'none'") < html.indexOf("<script>alert(1)"), "the CSP precedes agent content");
      assert.match(html, /base-uri 'none'/);
      assert.doesNotMatch(html, /http-equiv="refresh"/);
      assert.match(html, /x-refresh-disabled/);
    });

    it("adds the Artifact Kit after the bridge only when the HTML asks for it", async () => {
      const kit = `window.kitRan = "</script>";`;
      writeFileSync(join(scope, "kit.html"), `<meta name="flow-kit"><div class="grid-cols-7">x</div>`);
      const asked = await tools.showArtifact({ path: "kit.html", title: "Kit" }, "c") as { artifactId: string };
      const plain = await tools.showArtifact({ path: "plan.html", title: "Plan" }, "c") as { artifactId: string };

      const { html } = host.artifacts.document(sessionId, asked.artifactId, 1, kit);
      assert.ok(html.includes(`<script>window.kitRan = "<\\/script>";</script>`), "the kit is inlined with </script escaped");
      assert.ok(html.indexOf("window.kitRan") < html.indexOf(`<meta name="flow-kit">`), "the kit runs before the agent's content");
      assert.ok(html.indexOf("default-src 'none'") < html.indexOf("window.kitRan"));
      assert.doesNotMatch(host.artifacts.document(sessionId, plain.artifactId, 1, kit).html, /kitRan/);
      assert.match(host.artifacts.document(sessionId, asked.artifactId, 1).html, /grid-cols-7/, "a host without a kit build still renders");
    });
  });

  it("reduces the revision onto the tool row whichever is logged first, and finds it by title", () => {
    const log = (events: AgentEvent[]): LoggedEvent[] => events.map((event, index) => ({ seq: index + 1, sessionId, at: "2026-12-03T00:00:00.000Z", event }));
    const started: AgentEvent = { type: "tool_started", callId: "c", name: "mcp__flow_sessions__show_artifact", input: { path: "plan.html" } };
    const artifact: AgentEvent = { type: "shown_artifact", callId: "c", artifactId: "a", revision: 2, title: "Roadmap", files: { html: "index.html", assets: [] } };
    const ended: AgentEvent = { type: "tool_ended", callId: "c", result: "ok", isError: false };
    for (const order of [[started, artifact, ended], [artifact, started, ended]]) {
      const rows = reduceAll(log(order)).entries;
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.ok(row?.kind === "tool");
      assert.equal(row.status, "complete");
      assert.deepEqual(row.artifact, { artifactId: "a", revision: 2, title: "Roadmap" });
      assert.equal(entryMatches(row, "roadmap"), true);
    }
  });

  describe("comments", () => {
    let artifactId: string;
    beforeEach(async () => {
      ({ artifactId } = await tools.showArtifact({ path: "plan.html", title: "Plan" }, "c") as { artifactId: string });
    });

    it("threads, replies, resolves and reopens, and the agent reads and answers them", async () => {
      const general = host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "Looks good overall" });
      const quoted = host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "Why this?", anchor: { kind: "text", quote: "another thing", prefix: "Then we do ", suffix: "." } });
      host.artifacts.reply(sessionId, artifactId, general.id, { author: "human", resolved: true });
      const read = await tools.artifactComments({ unresolvedOnly: true }) as { artifacts: { artifactId: string; threads: { thread: string; anchor: unknown; revision: number; resolved: boolean }[] }[] };
      assert.deepEqual(read.artifacts[0]!.threads.map(thread => [thread.thread, thread.anchor, thread.revision, thread.resolved]),
        [[quoted.id, { quote: "another thing", before: "Then we do ", after: "." }, 1, false]]);
      const all = await tools.artifactComments({ artifact: artifactId }) as typeof read;
      assert.equal(all.artifacts[0]!.threads.length, 2);
      await tools.artifactReply({ artifact: artifactId, thread: quoted.id, body: "Because of X", resolved: true });
      const [, answered] = host.artifacts.threads(sessionId, artifactId);
      assert.equal(answered!.resolved, true);
      assert.deepEqual(answered!.comments.map(comment => [comment.author, comment.body]), [["human", "Why this?"], ["agent", "Because of X"]]);
      await tools.artifactReply({ artifact: artifactId, thread: quoted.id, resolved: false });
      assert.equal(host.artifacts.threads(sessionId, artifactId)[1]!.resolved, false);
      await assert.rejects(tools.artifactReply({ artifact: artifactId, thread: "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d", body: "x" }), CommandRefused);
      assert.equal(events().some(event => JSON.stringify(event).includes("Because of X")), false, "comments are never transcript");
    });

    it("records the revision a comment was made on, and only the author can delete it", async () => {
      writeFileSync(join(scope, "plan.html"), "<p>Two</p>");
      await tools.showArtifact({ path: "plan.html", title: "Plan", artifact: artifactId }, "c2");
      const thread = host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "On one", revision: 1 });
      const replied = host.artifacts.reply(sessionId, artifactId, thread.id, { author: "agent", body: "Answered on two" });
      assert.deepEqual(replied.comments.map(comment => comment.revision), [1, 2]);
      assert.throws(() => host.artifacts.deleteComment(sessionId, artifactId, thread.id, replied.comments[1]!.id, "human"), ArtifactRefused);
      host.artifacts.deleteComment(sessionId, artifactId, thread.id, thread.comments[0]!.id, "human");
      assert.deepEqual(host.artifacts.threads(sessionId, artifactId)[0]!.comments.map(comment => comment.body), ["Answered on two"]);
      assert.throws(() => host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "x", revision: 9 }), ArtifactRefused);
    });

    it("persists across a Session Host restart and announces every change", async () => {
      const seen: ArtifactCommentsChanged[] = [];
      const stop = host.artifacts.subscribe(sessionId, change => seen.push(change));
      host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "Keep me" });
      stop();
      host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "Unheard" });
      assert.equal(seen.length, 1);
      assert.equal(seen[0]!.threads[0]!.comments[0]!.body, "Keep me");
      await host.shutdown();
      host = new SessionHost({ store });
      host.registerBackend(backend);
      await host.load();
      const restored = host.artifacts.threads(sessionId, artifactId);
      assert.deepEqual(restored.map(thread => thread.comments[0]!.body), ["Keep me", "Unheard"]);
    });

    it("bounds bodies and writes atomically", () => {
      assert.throws(() => host.artifacts.startThread(sessionId, artifactId, { author: "human", body: " " }), ArtifactRefused);
      assert.throws(() => host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "x".repeat(10_001) }), ArtifactRefused);
      const dir = join(store.artifactsDir(sessionId), artifactId);
      const comments = new ArtifactComments(dir);
      for (let index = 0; index < 20; index++) comments.change(threads => [...threads, { id: String(index), revision: 1, resolved: false, comments: [] } as ArtifactThread]);
      assert.equal(comments.read().length, 20);
      assert.deepEqual(readdirSync(dir).filter(name => name.endsWith(".tmp")), []);
    });
  });

  describe("routes", () => {
    let artifactId: string;
    let token: string;
    let running: Awaited<ReturnType<typeof serve>>;
    beforeEach(async () => {
      ({ artifactId } = await tools.showArtifact({ path: "plan.html", title: "Plan" }, "c") as { artifactId: string });
      token = readOrCreateToken(join(root, "state"));
      running = await serve({ host, token, store, assets: {} });
    });
    afterEach(async () => { await running.close(); });

    const call = (path: string, init: RequestInit = {}) => fetch(`${running.url}/api/sessions/${sessionId}/artifacts${path}`, {
      ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    });

    it("needs auth, validates ids and serves the document as JSON that is never cached", async () => {
      assert.equal((await fetch(`${running.url}/api/sessions/${sessionId}/artifacts`)).status, 401);
      const listed = await (await call("")).json() as { artifacts: { artifactId: string; revisions: number[] }[] };
      assert.deepEqual(listed.artifacts.map(item => [item.artifactId, item.revisions]), [[artifactId, [1]]]);
      const document = await call(`/${artifactId}/revisions/1/document`);
      assert.equal(document.status, 200);
      assert.equal(document.headers.get("content-type"), "application/json");
      assert.equal(document.headers.get("x-content-type-options"), "nosniff");
      assert.equal(document.headers.get("cache-control"), "private, no-store");
      const body = await document.json() as { html: string; nonce: string };
      assert.match(body.html, /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy"/);
      for (const bad of [`/${artifactId}/revisions/2/document`, `/${artifactId}/revisions/r1/document`, `/..%2F..%2Fmeta.json/revisions/1/document`,
        `/not-an-id/comments`, `/${artifactId}/revisions/0/document`]) {
        assert.equal((await call(bad)).status, 404, bad);
      }
      const traversal = await fetch(`${running.url}/api/sessions/..%2F..%2Fetc/artifacts`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(traversal.status, 404);
    });

    it("runs the comment lifecycle and streams each change", async () => {
      const controller = new AbortController();
      const stream = await call("/events", { signal: controller.signal });
      assert.equal(stream.headers.get("content-type"), "text/event-stream");
      const reader = stream.body!.getReader();
      const changes: ArtifactCommentsChanged[] = [];
      let buffered = "";
      const next = async () => {
        while (!buffered.includes("\n\n")) buffered += new TextDecoder().decode((await reader.read()).value);
        const [frame, ...rest] = buffered.split("\n\n");
        buffered = rest.join("\n\n");
        changes.push(JSON.parse(frame!.replace(/^data: /, "")) as ArtifactCommentsChanged);
      };

      const created = await call(`/${artifactId}/comments`, { method: "POST", body: JSON.stringify({ body: "On the heading", anchor: { kind: "element", selector: "#top", text: "The plan" } }) });
      assert.equal(created.status, 201);
      const { thread } = await created.json() as { thread: ArtifactThread };
      await next();
      assert.equal(changes[0]!.threads[0]!.anchor?.kind, "element");
      assert.equal((await call(`/${artifactId}/comments/${thread.id}/replies`, { method: "POST", body: JSON.stringify({ body: "And more" }) })).status, 201);
      await next();
      assert.equal((await call(`/${artifactId}/comments/${thread.id}`, { method: "PATCH", body: JSON.stringify({ resolved: true }) })).status, 200);
      await next();
      assert.equal(changes[2]!.threads[0]!.resolved, true);
      const { threads } = await (await call(`/${artifactId}/comments`)).json() as { threads: ArtifactThread[] };
      const reply = threads[0]!.comments[1]!;
      assert.equal((await call(`/${artifactId}/comments/${thread.id}/replies/${reply.id}`, { method: "DELETE" })).status, 200);
      await next();
      assert.equal(changes[3]!.threads[0]!.comments.length, 1);
      assert.equal((await call(`/${artifactId}/comments`, { method: "POST", body: JSON.stringify({ body: "x", anchor: { kind: "bogus" } }) })).status, 409);
      assert.equal((await call(`/${artifactId}/comments`, { method: "POST", body: "not json" })).status, 400);
      assert.equal((await call(`/${artifactId}/comments/${thread.id}`, { method: "PATCH", body: JSON.stringify({ resolved: "yes" }) })).status, 409);
      controller.abort();
      assert.equal(events().some(event => JSON.stringify(event).includes("On the heading")), false, "comments are never transcript");
    });
  });

  it("copies the Artifacts a Fork's prefix shows with their comments, and a Reap takes them away", async () => {
    await host.send(sessionId, "first", "now");
    const callId = backend.latest.useTool("show_artifact", {}, "ok");
    const { artifactId } = await tools.showArtifact({ path: "plan.html", title: "Plan" }, callId) as { artifactId: string };
    host.artifacts.startThread(sessionId, artifactId, { author: "human", body: "Carry me" });
    backend.latest.completeTurn();
    await host.send(sessionId, "second", "now");
    backend.latest.completeTurn();
    const second = events().findLast(event => event.type === "user_message");
    const forkId = await host.fork(sessionId, second?.type === "user_message" ? second.id : "");
    assert.equal(shown(forkId)[0]?.artifactId, artifactId);
    assert.match(host.artifacts.document(forkId, artifactId, 1).html, /The plan/);
    assert.equal(host.artifacts.threads(forkId, artifactId)[0]!.comments[0]!.body, "Carry me");
    host.artifacts.startThread(forkId, artifactId, { author: "human", body: "Fork only" });
    assert.equal(host.artifacts.threads(sessionId, artifactId).length, 1, "the Fork's comments are its own");

    store.deleteSession(sessionId);
    assert.equal(existsSync(store.artifactsDir(sessionId)), false);
    assert.match(host.artifacts.document(forkId, artifactId, 1).html, /The plan/);
  });
});

describe("reading a bundle directly", () => {
  it("refuses a Scope that cannot be read", async () => {
    await assert.rejects(readArtifactBundle("/definitely/not/a/scope", "a.html"), ArtifactRefused);
  });

  it("renders nothing for a revision directory that does not exist", () => {
    assert.throws(() => renderArtifactDocument("/definitely/not/here", "abcdefgh12345678"));
  });
});
