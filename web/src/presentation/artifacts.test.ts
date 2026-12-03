import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ArtifactThread } from "../../../src/protocol/artifacts.ts";
import { anchorLabel, anchorsToShow, bridgeMessage, printAppendix, visibleThreads } from "./artifacts.ts";

const thread = (id: string, resolved: boolean, anchor?: ArtifactThread["anchor"]): ArtifactThread => ({
  id, revision: 1, resolved, ...(anchor ? { anchor } : {}),
  comments: [{ id: `${id}-c`, author: "human", body: `About ${id}`, createdAt: "2026-12-03T00:00:00.000Z", revision: 1 }],
});

describe("messages from an Artifact's frame", () => {
  const nonce = "n0nce-n0nce";

  it("believes only well-formed messages carrying this render's nonce", () => {
    assert.deepEqual(bridgeMessage({ flow: "artifact", nonce, type: "ready" }, nonce), { type: "ready" });
    assert.deepEqual(bridgeMessage({ flow: "artifact", nonce, type: "located", missing: ["a"] }, nonce), { type: "located", missing: ["a"] });
    const anchor = { kind: "text", quote: "q", prefix: "p", suffix: "s" };
    assert.deepEqual(bridgeMessage({ flow: "artifact", nonce, type: "select", anchor }, nonce), { type: "select", anchor });
    for (const bad of [
      { flow: "artifact", nonce: "other", type: "ready" },
      { flow: "other", nonce, type: "ready" },
      { flow: "artifact", nonce, type: "navigate", to: "https://example.com" },
      { flow: "artifact", nonce, type: "select", anchor: { kind: "element", selector: "#a" } },
      { flow: "artifact", nonce, type: "located", missing: [1] },
      "ready", null,
    ]) assert.equal(bridgeMessage(bad, nonce), undefined, JSON.stringify(bad));
    assert.equal(bridgeMessage({ flow: "artifact", nonce: "", type: "ready" }, ""), undefined, "no nonce is no trust");
  });
});

describe("the comment sidebar", () => {
  it("names what a thread is about", () => {
    assert.equal(anchorLabel(undefined), "General comment");
    assert.equal(anchorLabel({ kind: "text", quote: "  a\nquote ", prefix: "", suffix: "" }), "“a quote”");
    assert.equal(anchorLabel({ kind: "element", selector: "#top", text: "The plan" }), "Element: The plan");
    assert.equal(anchorLabel({ kind: "element", selector: "#top" }), "Element #top");
    assert.equal(anchorLabel({ kind: "text", quote: "x".repeat(100), prefix: "", suffix: "" }, 10).length, 12);
  });

  it("shows open threads first, and hides resolved ones when asked", () => {
    const threads = [thread("a", true), thread("b", false), thread("c", false)];
    assert.deepEqual(visibleThreads(threads, "all").map((each) => each.id), ["b", "c", "a"]);
    assert.deepEqual(visibleThreads(threads, "open").map((each) => each.id), ["b", "c"]);
  });

  it("highlights only threads with an anchor", () => {
    const anchor = { kind: "element" as const, selector: "#a" };
    assert.deepEqual(anchorsToShow([thread("a", false), thread("b", false, anchor)]), [{ id: "b", anchor }]);
  });
});

describe("the printed appendix", () => {
  it("is empty unless comments were asked for, and marks outdated and resolved threads", () => {
    const threads = [thread("a", true, { kind: "text", quote: "q", prefix: "", suffix: "" }), thread("b", false)];
    assert.deepEqual(printAppendix(threads, "none", new Set()), []);
    assert.deepEqual(printAppendix(threads, "open", new Set()), [{ label: "1. General comment", comments: [{ author: "human", body: "About b" }] }]);
    assert.deepEqual(printAppendix(threads, "all", new Set(["a"])).map((entry) => entry.label), ["1. General comment", "2. “q” (outdated) — resolved"]);
  });
});
