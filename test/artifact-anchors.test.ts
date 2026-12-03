import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Script } from "node:vm";

import { cssPath, locateTextAnchor, nearestId, textAnchorAt, textSnippet, type PathElement } from "../src/client/artifact-anchors.ts";
import { artifactBridgeScript } from "../src/client/artifact-bridge.ts";
import { parseArtifactAnchor } from "../src/protocol/artifacts.ts";

/** Finding an Artifact Comment's anchor again in a later revision, without a DOM. */

describe("text anchors", () => {
  const text = "We do one thing. Then we do another thing. Finally one thing more.";

  it("keeps the quote and some context either side", () => {
    const start = text.indexOf("another thing");
    const anchor = textAnchorAt(text, start, start + "another thing".length, 8);
    assert.deepEqual(anchor, { quote: "another thing", prefix: "n we do ", suffix: ". Finall" });
  });

  it("picks the occurrence whose context matches, among repeats", () => {
    const second = text.lastIndexOf("one thing");
    const anchor = textAnchorAt(text, second, second + "one thing".length);
    assert.deepEqual(locateTextAnchor(text, anchor), { start: second, end: second + "one thing".length });
    const first = text.indexOf("one thing");
    assert.deepEqual(locateTextAnchor(text, textAnchorAt(text, first, first + 9)), { start: first, end: first + 9 });
  });

  it("finds a quote again after the text around it changed", () => {
    const start = text.indexOf("another thing");
    const anchor = textAnchorAt(text, start, start + 13);
    const revised = `Intro added. ${text.replace("Finally", "Lastly")}`;
    assert.deepEqual(locateTextAnchor(revised, anchor), { start: revised.indexOf("another thing"), end: revised.indexOf("another thing") + 13 });
  });

  it("reports a quote that is gone, rather than moving it", () => {
    assert.equal(locateTextAnchor("Nothing like it here.", { quote: "another thing", prefix: "", suffix: "" }), undefined);
    assert.equal(locateTextAnchor(text, { quote: "", prefix: "", suffix: "" }), undefined);
  });
});

describe("element anchors", () => {
  const element = (tagName: string, parent: PathElement | null, id?: string): PathElement & { children: PathElement[] } => {
    const node = { tagName, parentElement: parent, children: [] as PathElement[], ...(id ? { id } : {}) };
    (parent as { children?: PathElement[] } | null)?.children?.push(node);
    return node;
  };

  it("builds a path from the nearest usable id, with nth-of-type only where it is needed", () => {
    const html = element("HTML", null);
    const body = element("BODY", html);
    const main = element("MAIN", body, "content");
    element("P", main);
    const second = element("P", main);
    const span = element("SPAN", second);
    assert.equal(cssPath(span), "#content > p:nth-of-type(2) > span");
    const footer = element("FOOTER", body);
    assert.equal(cssPath(footer), "html > body > footer");
    const odd = element("DIV", body, "1 bad id");
    assert.equal(cssPath(odd), "html > body > div");
  });

  it("names the nearest usable id, for finding the place again when its text changed", () => {
    const html = element("HTML", null);
    const body = element("BODY", html);
    const section = element("SECTION", body, "pricing");
    const odd = element("DIV", section, "1 bad id");
    const p = element("P", odd);
    assert.equal(nearestId(p), "pricing");
    assert.equal(nearestId(section), "pricing");
    assert.equal(nearestId(element("FOOTER", body)), undefined);
  });

  it("keeps a short collapsed text snippet", () => {
    assert.equal(textSnippet("  a\n\n b   c  "), "a b c");
    assert.equal(textSnippet("x".repeat(500)).length, 120);
  });
});

describe("anchors from a client", () => {
  it("accepts well-formed anchors and refuses anything else", () => {
    assert.deepEqual(parseArtifactAnchor({ kind: "text", quote: "q", prefix: "", suffix: "" }), { kind: "text", quote: "q", prefix: "", suffix: "" });
    assert.deepEqual(parseArtifactAnchor({ kind: "element", selector: "#a" }), { kind: "element", selector: "#a" });
    assert.deepEqual(parseArtifactAnchor({ kind: "text", quote: "q", prefix: "", suffix: "", within: "pricing" }),
      { kind: "text", quote: "q", prefix: "", suffix: "", within: "pricing" });
    for (const bad of [null, "x", { kind: "text", quote: " ", prefix: "", suffix: "" }, { kind: "text", quote: "q" },
      { kind: "text", quote: "q", prefix: "", suffix: "", within: "1 bad" }, { kind: "element", selector: "" }, { kind: "element", selector: "x".repeat(1001) }, { kind: "other" }]) {
      assert.equal(parseArtifactAnchor(bad), undefined, JSON.stringify(bad));
    }
  });
});

describe("the bridge script", () => {
  it("is one valid script carrying its nonce and the pasted helpers", () => {
    const source = artifactBridgeScript("abcdefgh12345678");
    assert.doesNotThrow(() => new Script(source));
    assert.match(source, /var NONCE = "abcdefgh12345678";/);
    assert.match(source, /var locateTextAnchor = function locateTextAnchor\(/);
    assert.doesNotMatch(source, /<\/script/i, "nothing in it can close the script element it is put in");
    assert.throws(() => artifactBridgeScript('"; alert(1); "'));
  });
});
