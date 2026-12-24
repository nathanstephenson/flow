import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { FakeBackend } from "../src/backend/fake/index.ts";
import { SessionHost } from "../src/daemon/host.ts";
import { TranscriptStore } from "../src/daemon/store.ts";
import type { LoggedEvent } from "../src/protocol/events.ts";

const event = (seq: number, text: string): LoggedEvent => ({ seq, sessionId: "s", at: "now", event: { type: "notice", level: "info", text } });
const line = (seq: number, text: string) => Buffer.from(JSON.stringify(event(seq, text)));

const beforeEmojiEnd = line(3, "torn 🙂").indexOf("🙂") + 2;
const TEARS: [name: string, tail: Buffer, kept: string[]][] = [
  ["a partial event", line(3, "torn").subarray(0, 30), []],
  ["one byte of an event", line(3, "torn").subarray(0, 1), []],
  ["a multi-byte character cut in half", line(3, "torn 🙂").subarray(0, beforeEmojiEnd), []],
  ["a complete event without its newline", line(3, "torn 🙂"), ["torn 🙂"]],
];

describe("a transcript torn by a crash", () => {
  let root: string;

  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "flow-torn-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const path = (id: string) => join(root, "sessions", id, "transcript.jsonl");
  const texts = (entries: LoggedEvent[]) => entries.map(({ event }) => event.type === "notice" ? event.text : event.type);
  const assertContiguous = (entries: LoggedEvent[]) => assert.deepEqual(entries.map(({ seq }) => seq), entries.map((_, index) => index + 1));

  function write(...events: LoggedEvent[]): void {
    for (const entry of events) new TranscriptStore(root).append(entry);
  }

  for (const [name, tail, kept] of TEARS) {
    it(`keeps every complete event around ${name}`, () => {
      write(event(1, "one"), event(2, "two"));
      appendFileSync(path("s"), tail);
      const torn = readFileSync(path("s"));

      const next = new TranscriptStore(root).readEntries("s").length + 1;
      write(event(next, "after"), event(next + 1, "later"));

      const entries = new TranscriptStore(root).readEntries("s");
      assert.deepEqual(texts(entries), ["one", "two", ...kept, "after", "later"]);
      assertContiguous(entries);
      assert.deepEqual(readFileSync(path("s")).subarray(0, torn.length), torn);
    });
  }

  it("starts a new line after a write that failed halfway in the same process", () => {
    const store = new TranscriptStore(root);
    store.append(event(1, "one"));
    appendFileSync(path("s"), '{"seq":2,"sess');
    store.append(event(3, "after"));
    const entries = store.readEntries("s");
    assert.deepEqual(texts(entries), ["one", "after"]);
    assertContiguous(entries);
  });

  it("recovers the events that an earlier host joined to a torn line or wrote after it", () => {
    write(event(1, "one"));
    appendFileSync(path("s"), Buffer.concat([
      line(2, "torn 🙂").subarray(0, beforeEmojiEnd), line(2, "joined"), Buffer.from("\n"),
      line(3, "lost"), Buffer.from("\n"),
      line(2, "next load"), line(3, "joined to a complete event"), Buffer.from("\n"),
    ]));
    const entries = new TranscriptStore(root).readEntries("s");
    assert.deepEqual(texts(entries), ["one", "joined", "lost", "next load", "joined to a complete event"]);
    assertContiguous(entries);
  });

  describe("in the Session Host", () => {
    async function start() {
      const reads: string[] = [];
      const store = new class extends TranscriptStore {
        override readEntries(id: string) { reads.push(id); return super.readEntries(id); }
      }(root);
      const backend = new FakeBackend();
      const host = new SessionHost({ store, retention: "never" });
      host.registerBackend(backend);
      await host.load();
      return { host, backend, reads };
    }

    const seen = (host: SessionHost, id: string) => host.logFor(id).since(0);

    async function turn({ host, backend }: Awaited<ReturnType<typeof start>>, id: string, text: string): Promise<void> {
      await host.send(id, text, "now");
      backend.latest.say(`re: ${text}`);
      backend.latest.completeTurn();
    }

    for (const [name, tail, kept] of TEARS) {
      it(`keeps what follows ${name} over restarts`, async () => {
        const first = await start();
        const id = await first.host.create({ scope: root, backend: "fake" });
        await turn(first, id, "before");
        appendFileSync(path(id), tail);

        const second = await start();
        await turn(second, id, "after");
        const expected = seen(second.host, id);
        assertContiguous(expected);

        const third = await start();
        assert.deepEqual(seen(third.host, id).slice(0, expected.length), expected);
        await third.host.shutdown();

        const fourth = await start();
        assert.deepEqual(fourth.reads, kept.length ? [] : [id], "only a transcript without a damaged line is indexed");
        assert.deepEqual(seen(fourth.host, id).slice(0, expected.length), expected);
      });
    }

    it("repairs a transcript that was loaded from its index", async () => {
      const first = await start();
      const id = await first.host.create({ scope: root, backend: "fake" });
      await turn(first, id, "before");
      await first.host.shutdown();
      await start();
      appendFileSync(path(id), '{"seq":');
      const { size, mtimeMs } = statSync(path(id));
      const index = join(root, "sessions", id, "index.json");
      writeFileSync(index, JSON.stringify({ ...JSON.parse(readFileSync(index, "utf8")), size, mtimeMs }));

      const indexed = await start();
      assert.deepEqual(indexed.reads, []);
      await turn(indexed, id, "after");
      const expected = seen(indexed.host, id);
      assertContiguous(expected);
      await indexed.host.shutdown();

      const last = await start();
      assert.deepEqual(last.reads, [id], "a damaged transcript is read in full");
      assert.deepEqual(seen(last.host, id).slice(0, expected.length), expected);
    });
  });
});
