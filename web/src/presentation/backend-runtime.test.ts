import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BackendRuntimeStatus } from "../../../src/protocol/settings.ts";
import { runtimeBadge, runtimeUpdate } from "./backend-runtime.ts";

const idle = { state: "idle" } as const;
const installed: BackendRuntimeStatus = { path: "/usr/bin/claude", source: "path", version: "2.1.0", job: idle };

describe("backend runtime status", () => {
  it("offers an update only for an installed copy older than the latest release", () => {
    assert.equal(runtimeUpdate({ ...installed, latest: "2.2.0" }), "2.2.0");
    assert.equal(runtimeUpdate({ ...installed, latest: "2.1.0" }), undefined);
    assert.equal(runtimeUpdate({ ...installed, latest: "2.0.9" }), undefined);
    assert.equal(runtimeUpdate({ ...installed, version: "2.1.9", latest: "2.1.10" }), "2.1.10");
    assert.equal(runtimeUpdate({ source: "bundled", version: "2.1.0", latest: "2.2.0", job: idle }), undefined);
    assert.equal(runtimeUpdate({ ...installed, version: "unknown", latest: "2.2.0" }), undefined);
  });

  it("badges a bundled copy or an available update", () => {
    assert.equal(runtimeBadge(undefined), undefined);
    assert.equal(runtimeBadge({ claude: installed }), undefined);
    assert.equal(runtimeBadge({ claude: { ...installed, latest: "3.0.0" } }), "Update");
    assert.equal(runtimeBadge({ claude: { ...installed, latest: "3.0.0" }, pi: { source: "bundled", job: idle } }), "Install");
  });
});
