import assert from "node:assert/strict";
import { test } from "node:test";
import { cornerPath } from "./squircle.ts";

const points = (path: string) =>
  [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)]);

test("the path starts after the top-left corner and closes", () => {
  const path = cornerPath(1, 1, 100, 40, 10, 4);
  assert.match(path, /^M 11 1 /);
  assert.match(path, / Z$/);
});

test("the radius is limited to half the shorter side", () => {
  const xs = points(cornerPath(0, 0, 100, 20, 50, 2)).map(([x]) => x);
  assert.equal(Math.max(...xs), 100);
  assert.ok(points(cornerPath(0, 0, 100, 20, 50, 2)).some(([x, y]) => x === 90 && y === 0));
});

test("a squircle corner sits nearer the corner than a round one", () => {
  const diagonal = (exponent: number) =>
    points(cornerPath(0, 0, 100, 100, 20, exponent)).find(([x, y]) => x > 80 && Math.abs(100 - x - y) < 0.01);
  assert.deepEqual(diagonal(2), [94.14, 5.86]);
  assert.deepEqual(diagonal(4), [96.82, 3.18]);
});
