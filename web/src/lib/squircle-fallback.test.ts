import assert from "node:assert/strict";
import { test } from "node:test";
import { clampRadii } from "./squircle-fallback.ts";

test("corners that fit the box are left alone", () => {
  assert.equal(clampRadii([8, 8, 8, 8], 200, 100, 0.5), undefined);
});

test("a pill is clamped to the scaled half height", () => {
  assert.deepEqual(clampRadii([20, 20, 20, 20], 100, 32, 0.5), [8, 8, 8, 8]);
});

test("one scale factor applies to all corners", () => {
  assert.deepEqual(clampRadii([20, 20, 0, 0], 30, 100, 0.5), [7.5, 7.5, 0, 0]);
});
