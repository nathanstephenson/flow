import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { FakeBackend } from "../src/backend/fake/index.ts";
import { SessionHost } from "../src/daemon/host.ts";
import { SessionLog } from "../src/daemon/log.ts";
import { TranscriptStore } from "../src/daemon/store.ts";
import type { LoggedEvent, Spend } from "../src/protocol/events.ts";

const QUESTIONS = [{ header: "Pick", question: "Which?", multiSelect: false, options: [{ label: "a", description: "" }, { label: "b", description: "" }] }];

function spend(costUSD: number): Spend {
  return { tokens: costUSD * 100, cached: 0, costUSD, models: [{ id: "m", tokens: costUSD * 100, cached: 0, costUSD }] };
}

class CountingStore extends TranscriptStore {
  readonly reads: string[] = [];
  override readEntries(sessionId: string): LoggedEvent[] {
    this.reads.push(sessionId);
    return super.readEntries(sessionId);
  }
}

class UnindexedStore extends TranscriptStore {
  override readIndex(): undefined { return undefined; }
  override writeIndex(): boolean { return false; }
}

describe("transcript index", () => {
  let base: string;
  let root: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "flow-index-"));
    root = join(base, "state");
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  async function start(store: TranscriptStore, retention: number | "never" = "never") {
    const backend = new FakeBackend({ fork: true, rewind: true });
    const host = new SessionHost({ store, retention });
    host.registerBackend(backend);
    await host.load();
    return { host, backend, store };
  }

  const reading = async (at = root) => {
    const store = new CountingStore(at);
    return { ...await start(store), store };
  };

  const file = (id: string, name: string, at = root) => join(at, "sessions", id, name);
  const editIndex = (id: string, change: (index: Record<string, unknown>) => void) => {
    const index = JSON.parse(readFileSync(file(id, "index.json"), "utf8"));
    change(index);
    writeFileSync(file(id, "index.json"), JSON.stringify(index));
  };

  /** Everything a client or a later Revive can learn, without the times of events that loading appends. */
  function state(host: SessionHost) {
    const records = [...(host as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions.values()]
      .map(({ log: _log, indexedSeq: _indexedSeq, ...record }) => record)
      .sort((left, right) => String(left["id"]).localeCompare(String(right["id"])));
    const list = host.list();
    const transcripts = list.map(({ id }) => host.logFor(id).since(0).map(({ seq, event }) => ({ seq, event })));
    const views = list.map(({ id }) => {
      const { entries, related, seq, total } = host.logFor(id).presentationSnapshot();
      return JSON.stringify({ entries, related, seq, total }).replace(/"\d{4}-\d\d-\d\dT[^"]*"/g, '"time"');
    });
    return JSON.parse(JSON.stringify({ list, records, transcripts, views }));
  }

  async function populate(): Promise<Record<string, string>> {
    const { host, backend } = await start(new TranscriptStore(root));
    const ids: Record<string, string> = {};
    const make = async (name: string, options = {}) => {
      ids[name] = await host.create({ scope: base, backend: "fake", ...options });
      await host.send(ids[name], `hello ${name}`, "now");
      return backend.latest;
    };

    (await make("idle")).say("done");
    backend.latest.reportSpend(spend(2));
    host.workflowSpend(ids["idle"]!, "execution", spend(1));
    backend.latest.completeTurn();
    await host.send(ids["idle"]!, "again", "now");
    backend.latest.say("done again");
    backend.latest.completeTurn();
    const again = host.logFor(ids["idle"]!).since(0).findLast(({ event }) => event.type === "user_message")!.event;
    assert.equal(again.type, "user_message");

    ids["fork"] = await host.fork(ids["idle"]!, again.id);
    (await make("child", { parentId: ids["idle"]! })).completeTurn();
    (await make("rewound")).completeTurn();
    const first = host.logFor(ids["rewound"]!).since(0).find(({ event }) => event.type === "user_message")!.event;
    assert.equal(first.type, "user_message");
    await host.rewind(ids["rewound"]!, first.id, "conversation");

    (await make("settled")).say("bye");
    await host.settle(ids["settled"]!);
    (await make("ended")).completeTurn();
    await host.dispose(ids["ended"]!);
    (await make("failed")).completeTurn("error");

    await make("running");
    (await make("subagent")).beginSubagent("explorer", "look");
    (await make("background")).backgroundCall();
    backend.latest.completeTurn();
    (await make("enquiry")).ask(QUESTIONS);
    (await make("permission")).askPermission("Bash", { command: "ls" });
    return ids;
  }

  async function assertSameState(at: string): Promise<void> {
    const plain = `${at}-plain`;
    cpSync(at, plain, { recursive: true, preserveTimestamps: true });
    const withIndex = (await start(new TranscriptStore(at))).host;
    const without = (await start(new UnindexedStore(plain))).host;
    assert.deepEqual(state(withIndex), state(without));
    rmSync(plain, { recursive: true, force: true });
  }

  it("loads the same state with and without the index, after a crash and after each restart", async () => {
    await populate();
    await assertSameState(root);
    await assertSameState(root);
    const { host, store } = await reading();
    assert.deepEqual(store.reads, [], "every session is at rest and indexed by now");
    await host.shutdown();
    await assertSameState(root);
  });

  it("loads the same state after a clean shutdown that interrupted turns", async () => {
    await populate();
    const { host, backend } = await start(new TranscriptStore(root));
    for (const { id } of host.list().filter(({ status }) => status === "dormant")) {
      await host.send(id, "more", "now");
      backend.latest.say("partial", false);
    }
    await host.shutdown();
    await assertSameState(root);
    await assertSameState(root);
  });

  it("continues a session loaded from its index as one that was read in full", async () => {
    const ids = await populate();
    await start(new TranscriptStore(root));
    const plain = `${root}-plain`;
    cpSync(root, plain, { recursive: true, preserveTimestamps: true });
    const run = async (store: TranscriptStore) => {
      const { host, backend } = await start(store);
      await host.send(ids["idle"]!, "next", "now");
      const { priorSpend, resumedFrom } = backend.latest;
      backend.latest.say("answer");
      backend.latest.completeTurn();
      host.workflowSpend(ids["idle"]!, "execution", spend(1));
      const events = host.logFor(ids["idle"]!).since(0).map(({ seq, event }) => `${seq} ${event.type}`);
      await host.shutdown();
      assert.deepEqual(store.readEntries(ids["idle"]!).map(({ seq, event }) => `${seq} ${event.type}`).slice(0, events.length), events);
      return { priorSpend, resumed: resumedFrom !== undefined, events };
    };
    assert.deepEqual(await run(new TranscriptStore(root)), await run(new UnindexedStore(plain)));
  });

  describe("falls back to a full read", () => {
    let id: string;

    beforeEach(async () => {
      const { host, backend } = await start(new TranscriptStore(root));
      id = await host.create({ scope: base, backend: "fake" });
      await host.send(id, "hello", "now");
      backend.latest.say("hi");
      backend.latest.completeTurn();
      await host.shutdown();
      const { store } = await reading();
      assert.deepEqual(store.reads, [], "a clean shutdown leaves an index");
    });

    async function assertFallback(): Promise<void> {
      await assertSameStateOnce();
      const { store } = await reading();
      assert.deepEqual(store.reads, [], "the full read wrote a new index");
    }

    async function assertSameStateOnce(): Promise<void> {
      const plain = `${root}-plain`;
      cpSync(root, plain, { recursive: true, preserveTimestamps: true });
      const { host, store } = await reading();
      assert.deepEqual(store.reads, [id]);
      assert.deepEqual(state(host), state((await start(new UnindexedStore(plain))).host));
    }

    it("when the index is missing", async () => {
      rmSync(file(id, "index.json"));
      await assertFallback();
    });

    for (const [name, content] of [["truncated", '{"version":1,"size":'], ["empty", ""], ["null", "null"], ["not an index", "[]"]] as const) {
      it(`when the index is ${name}`, async () => {
        writeFileSync(file(id, "index.json"), content);
        await assertFallback();
      });
    }

    it("when the index has another version", async () => {
      editIndex(id, (index) => { index["version"] = 0; (index["facts"] as { lastSeq: number }).lastSeq = 1; });
      await assertFallback();
    });

    it("when the transcript has grown", async () => {
      const { size } = statSync(file(id, "transcript.jsonl"));
      const { host } = await start(new UnindexedStore(root));
      await host.send(id, "written by a host that crashed", "now");
      assert.ok(statSync(file(id, "transcript.jsonl")).size > size);
      await assertFallback();
    });

    it("when the transcript changed but kept its size", async () => {
      const path = file(id, "transcript.jsonl");
      writeFileSync(path, readFileSync(path, "utf8").replace('"text":"hi"', '"text":"yo"'));
      utimesSync(path, new Date(), new Date(Date.now() + 5000));
      await assertFallback();
    });

    it("when a restored copy did not keep the file times", async () => {
      const path = file(id, "transcript.jsonl");
      utimesSync(path, new Date(1000), new Date(1000));
      await assertFallback();
    });

    it("when the metadata has no permission mode", async () => {
      const meta = JSON.parse(readFileSync(file(id, "meta.json"), "utf8"));
      delete meta.permissionMode;
      writeFileSync(file(id, "meta.json"), JSON.stringify(meta));
      await assertFallback();
    });

    it("when something was recorded after the session became Dormant", async () => {
      const { host } = await start(new TranscriptStore(root));
      host.logFor(id).since(0);
      host.logFor(id).append({ type: "notice", level: "info", text: "late" });
      await host.shutdown();
      await assertFallback();
    });

    it("when the Spend Ledger needs its backfill", async () => {
      const { host, backend } = await start(new TranscriptStore(root));
      await host.send(id, "spend", "now");
      backend.latest.reportSpend(spend(3));
      backend.latest.completeTurn();
      await host.shutdown();
      const expected = host.spendSummary()!.lifetime.costUSD;
      rmSync(join(root, "spend-ledger.jsonl"));
      const next = await reading();
      assert.deepEqual(next.store.reads, [id]);
      assert.equal(next.host.spendSummary()!.lifetime.costUSD, expected);
      assert.equal(expected, 3);
    });

    for (const [name, tail] of [["a torn last line", '{"seq":'], ["no final newline", ""]] as const) {
      it(`on every load, when the transcript has ${name}`, async () => {
        const path = file(id, "transcript.jsonl");
        writeFileSync(path, tail ? readFileSync(path, "utf8") + tail : readFileSync(path, "utf8").trimEnd());
        await assertSameStateOnce();
        const { host, backend, store } = await reading();
        await host.send(id, "after the damage", "now");
        backend.latest.completeTurn();
        assert.equal(host.logFor(id).since(0).at(-1)?.seq, host.logFor(id).lastSeq);
        await host.shutdown();
        assert.deepEqual(store.reads, [id]);
        await assertSameStateOnce();
      });
    }

    it("when a copy of the session directory has another name", async () => {
      cpSync(join(root, "sessions", id), join(root, "sessions", "copy"), { recursive: true, preserveTimestamps: true });
      const { host, store } = await reading();
      assert.deepEqual(store.reads, ["copy"]);
      await host.shutdown();
      assert.deepEqual((await reading()).store.reads, ["copy"]);
    });

    it("and starts without an index it cannot write", async () => {
      rmSync(file(id, "index.json"));
      mkdirSync(file(id, "index.json"));
      const { host } = await reading();
      assert.equal(host.list()[0]?.lastSeq, host.logFor(id).since(0).length);
    });
  });

  it("removes the index with a Reaped Agent Session", async () => {
    const { host } = await start(new TranscriptStore(root));
    const id = await host.create({ scope: base, backend: "fake" });
    await host.settle(id);
    await host.shutdown();
    assert.ok(existsSync(file(id, "index.json")));
    const next = await start(new TranscriptStore(root), 0);
    assert.deepEqual(next.host.list(), []);
    assert.equal(existsSync(join(root, "sessions", id)), false);
  });

  it("does not index a transcript that an append failed on", () => {
    const store = new TranscriptStore(root);
    const log = new SessionLog("s", { sink: (entry) => store.append(entry) });
    log.append({ type: "session_settled" });
    const facts = { lastSeq: 1, lastEvent: undefined, backendEpoch: 1, outputPreview: undefined, branch: undefined, capabilities: undefined, spend: undefined, workflowSpend: {} };
    assert.equal(store.writeIndex("s", facts), true);
    renameSync(file("s", "transcript.jsonl"), file("s", "kept"));
    mkdirSync(file("s", "transcript.jsonl"));
    assert.throws(() => log.append({ type: "session_settled" }));
    rmSync(file("s", "transcript.jsonl"), { recursive: true });
    renameSync(file("s", "kept"), file("s", "transcript.jsonl"));
    assert.equal(store.writeIndex("s", facts), false);
  });

  it("appends to an unread log without reading it, and refuses a transcript that lost events", () => {
    const entry = (seq: number): LoggedEvent => ({ seq, sessionId: "s", at: "now", event: { type: "session_settled" } });
    const disk = [entry(1), entry(2)];
    let reads = 0;
    const log = new SessionLog("s", { stored: { lastSeq: 2, read: () => { reads += 1; return [...disk]; } }, sink: (added) => disk.push(added) });
    assert.equal(log.append({ type: "session_settled" }).seq, 3);
    assert.equal(reads, 0);
    assert.deepEqual(log.since(2).map(({ seq }) => seq), [3]);
    log.append({ type: "session_settled" });
    assert.deepEqual([log.lastSeq, log.since(0).length, reads], [4, 4, 1]);

    const short = new SessionLog("s", { stored: { lastSeq: 2, read: () => [entry(1)] } });
    assert.throws(() => short.since(0), /Could not read the whole transcript/);
    assert.equal(short.lastSeq, 2);
  });
});
