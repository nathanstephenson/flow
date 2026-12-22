import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { backendModelChoices } from "../src/client/model-choices.ts";

describe("backendModelChoices", () => {
  it("labels a one-provider backend by its name and a many-provider backend by backend · provider", () => {
    const choices = backendModelChoices([
      { backend: "claude", models: [{ id: "opus", provider: "anthropic" }, { id: "sonnet", provider: "anthropic" }] },
      { backend: "pi", models: [{ id: "gpt", provider: "openai" }, { id: "claude", provider: "anthropic" }] },
    ]);
    assert.deepEqual(
      choices.map((choice) => [choice.provider, choice.backend, choice.model.id]),
      [
        ["claude", "claude", "opus"],
        ["claude", "claude", "sonnet"],
        ["pi · anthropic", "pi", "claude"],
        ["pi · openai", "pi", "gpt"],
      ],
    );
  });

  it("gives a backend without models one disabled row that carries its problem", () => {
    const [choice] = backendModelChoices([{ backend: "codex", models: [], problem: "codex is not logged in" }]);
    assert.equal(choice?.backend, "codex");
    assert.equal(choice?.provider, "codex");
    assert.equal(choice?.problem, "codex is not logged in");
  });
});
