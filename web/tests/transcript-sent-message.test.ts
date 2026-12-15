import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));
const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { TranscriptEntry } from '@/components/transcript-entry.tsx';
      export function row(name, input, status = 'complete', result) {
        return renderToStaticMarkup(<TranscriptEntry entry={{kind: 'tool', id: 't', name, input, status, result}} query="" sessionId="s" />);
      }
    `,
    resolveDir: root,
    loader: "tsx",
  },
  tsconfig: `${root}/web/tsconfig.json`,
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  plugins: [{
    name: "agent-sessions-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^@\/agent-sessions\.tsx$/ }, () => ({ path: "agent-sessions", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const useAgentSessions = () => ({ sessions: [] });" }));
    },
  }],
});
const compiled = { exports: {} };
new Function("module", "exports", "require", bundle.outputFiles[0]!.text)(
  compiled, compiled.exports, createRequire(import.meta.url),
);
const { row } = compiled.exports as { row: (name: string, input: unknown, status?: string, result?: unknown) => string };

for (const name of ["session_send", "mcp__flow_sessions__session_send"]) {
  test(`${name} renders as a message bubble to the other Agent Session`, () => {
    const html = row(name, { sessionId: "target-id", text: "Please **rebase**." });
    assert.match(html, /rounded-bl-sm/);
    assert.match(html, /To <span[^>]*>.*target-id/);
    assert.match(html, /<strong[^>]*>rebase<\/strong>/);
    assert.doesNotMatch(html, /Not sent/);
  });
}

test("a failed send says it was not sent", () => {
  assert.match(row("session_send", { sessionId: "target-id", text: "Hi" }, "error"), /Not sent\./);
});

test("session_create renders its instructions as a bubble to the new Agent Session", () => {
  const input = { scope: "/repo", text: "Fix the **build**." };
  const running = row("mcp__flow_sessions__session_create", input, "running");
  assert.match(running, /rounded-bl-sm/);
  assert.match(running, /To a new Agent Session/);
  assert.match(running, /<strong[^>]*>build<\/strong>/);
  const created = row("session_create", input, "complete", [{ type: "text", text: JSON.stringify({ sessionId: "new-id", delivery: "accepted" }) }]);
  assert.match(created, /To <span[^>]*>.*new-id/);
  assert.doesNotMatch(created, /Not sent/);
});

test("session_create says when its instructions were not sent", () => {
  const html = row("session_create", { text: "Hi" }, "complete", [{ type: "text", text: JSON.stringify({ sessionId: "new-id", delivery: "not-sent", error: "x" }) }]);
  assert.match(html, /Not sent\./);
});
