import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PresentationSubscribeOptions } from "../../../src/client/connection.ts";
import { omitPayloads } from "../../../src/daemon/omit-payloads.ts";
import { SessionLog } from "../../../src/daemon/log.ts";
import type { PresentationSearchRange } from "../../../src/protocol/presentation.ts";
import { createAgentSessionView } from "./agent-session-view.ts";

const big = (text: string) => `${"padding ".repeat(400)}${text}`;

function harness({ rows = 0, limit = 20 } = {}) {
  const log = new SessionLog("s1");
  const call = (id: string, result: string, extra = {}) => {
    log.append({ type: "tool_started", callId: id, name: "Bash", input: { command: "run" }, ...extra });
    log.append({ type: "tool_ended", callId: id, result, isError: false });
  };
  const say = (id: string, text: string) => log.append({ type: "message", id, text, final: true });
  call("old", big("needle"));
  say("old-text", "a needle in text");
  call("other", big("nothing"));
  call("child", big("needle"), { producer: { subagentId: "sub" } });
  for (let row = 0; row < rows; row++) say(`row-${row}`, `needle ${row}`);
  for (let row = 0; row < 5; row++) say(`tail-${row}`, `tail ${row}`);
  call("late", big("needle"));

  let subscription!: PresentationSubscribeOptions;
  const searches: { query: string; range: PresentationSearchRange; signal: AbortSignal | undefined }[] = [];
  let pages = 0;
  let fail: Error | undefined;
  const view = createAgentSessionView("s1", {
    subscribe() { throw new Error("unused"); },
    subscribePresentation(options) { subscription = options; return () => {}; },
    async readPresentation() { pages++; throw new Error("search must not read pages"); },
    async searchPresentation(_id, query, range, signal) {
      searches.push({ query, range, signal });
      if (fail) throw fail;
      return JSON.parse(JSON.stringify(omitPayloads(log.searchPresentation(query, range, limit))));
    },
  }, { schedule: (task) => task() });
  view.start();
  const connect = () => {
    subscription.onSnapshot(JSON.parse(JSON.stringify(omitPayloads(log.presentationSnapshot(undefined, 6)))));
    subscription.onLink?.("live");
  };
  connect();
  log.subscribePresentation((update) => subscription.onUpdate(JSON.parse(JSON.stringify(omitPayloads(update)))));
  return { log, view, searches, call, say, connect, pages: () => pages, fail: (error?: Error) => { fail = error; } };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("searching a Presentation Transcript through the Session Host", () => {
  it("finds what is not loaded and what was omitted, and loads only the matches", async () => {
    const h = harness();
    const loaded = h.view.getKeys();
    h.view.setQuery("needle");
    assert.equal(h.view.getMatches().searching, true);
    await settle();
    assert.deepEqual(h.view.getMatches(), {
      keys: ["tool:old", "assistant:old-text", "tool:late"], start: 0, earlier: 0,
      searching: false, loadingEarlier: false, error: undefined,
    });
    assert.equal(h.view.getEntry("tool:other"), undefined);
    assert.equal(h.view.getKeys(), loaded);
    assert.equal(h.pages(), 0);
    h.view.setQuery("");
    assert.equal(h.view.getKeys(), loaded);
  });

  it("matches streamed text at once and a streamed payload soon after", async () => {
    const h = harness();
    h.view.setQuery("needle");
    await settle();
    h.say("new", "another needle");
    assert.equal(h.view.getMatches().keys.at(-1), "assistant:new");
    h.call("big", big("needle"));
    h.call("big-other", big("nothing"));
    await wait();
    assert.deepEqual(h.view.getMatches().keys.slice(-2), ["assistant:new", "tool:big"]);
    assert.equal(h.searches.length, 2);
    assert.equal(h.searches[1]!.range.from, h.log.presentationPage().total - 2);
    h.log.append({ type: "tool_ended", callId: "big", result: big("gone"), isError: false });
    await wait();
    assert.equal(h.view.getMatches().keys.at(-1), "assistant:new");
    h.log.append({ type: "tool_ended", callId: "child", result: big("needle again"), isError: false });
    await wait();
    assert.equal(h.searches.length, 3, "a Subagent's row is not in this search");
  });

  it("cancels the search of the previous query", async () => {
    const h = harness();
    h.view.setQuery("need");
    h.view.setQuery("nothing");
    assert.equal(h.searches[0]!.signal?.aborted, true);
    await settle();
    assert.deepEqual(h.view.getMatches().keys, ["tool:other"]);
  });

  it("holds the latest matches first, and more when asked", async () => {
    const h = harness({ rows: 30 });
    const starts: (number | undefined)[] = [];
    h.view.setQuery("needle");
    h.view.subscribeBeforeTranscript((start) => { if (start !== undefined) starts.push(start); });
    await settle();
    assert.equal(h.view.getMatches().keys.length, 20);
    assert.equal(h.view.getMatches().keys[0], "assistant:row-11");
    assert.equal(h.view.getMatches().earlier, 13);
    const { start } = h.view.getMatches();
    h.view.loadEarlierMatches();
    assert.equal(h.view.getMatches().loadingEarlier, true);
    await settle();
    assert.equal(h.view.getMatches().earlier, 0);
    assert.equal(h.view.getMatches().keys.length, 33);
    assert.deepEqual(starts, [start, 0], "the reader's place is measured before each extension");
  });

  it("reports a failure over the loaded matches, and searches again on retry and on reconnect", async () => {
    const h = harness();
    h.fail(new Error("offline"));
    h.view.setQuery("tail");
    await settle();
    assert.equal(h.view.getMatches().error, "offline");
    assert.equal(h.view.getMatches().keys.length, 5);
    h.fail();
    h.view.retrySearch();
    await settle();
    assert.equal(h.view.getMatches().error, undefined);
    h.view.setQuery("needle");
    await settle();
    h.connect();
    assert.equal(h.view.getMatches().keys.length, 3, "the matches stay on screen");
    const count = h.searches.length;
    await settle();
    assert.equal(h.searches.length, count);
    assert.equal(h.view.getMatches().keys.length, 3);
  });
});
