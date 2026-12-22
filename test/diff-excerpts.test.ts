import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { diffExcerpts, hasDiffReference } from "../src/daemon/diff-excerpts.ts";

describe("diff excerpt references", () => {
  const indented = "- Tree logic:\n  ```flow-diff path=a.ts lines=1-2\n  ```\n";

  it("finds a fence indented inside a list item", async () => {
    assert.equal(hasDiffReference(indented), true);
    const excerpts = await diffExcerpts(indented, "", async () => { throw new Error("unread"); });
    assert.deepEqual(Object.keys(excerpts), ["flow-diff path=a.ts lines=1-2"]);
  });
});
