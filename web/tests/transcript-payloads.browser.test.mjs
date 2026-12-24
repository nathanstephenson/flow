// PLAYWRIGHT_MODULE=/usr/local/share/npm-global/lib/node_modules/playwright/index.mjs node --test --experimental-strip-types web/tests/transcript-payloads.browser.test.mjs
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { build as viteBuild } from "vite";
import { FakeBackend } from "../../src/backend/fake/index.ts";
import { SessionHost } from "../../src/daemon/host.ts";
import { serve } from "../../src/daemon/server.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../../", import.meta.url));
// The real transcript, store and transport, against a real Session Host.
const bundle = await build({
  stdin: {
    contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { connect } from './src/client/connection.ts';
      import { HostProvider } from './web/src/host.tsx';
      import { SessionsProvider } from './web/src/agent-sessions.tsx';
      import { TooltipProvider } from './web/src/components/ui/tooltip.tsx';
      import { TranscriptView } from './web/src/components/transcript-view.tsx';
      import { createAgentSessionView } from './web/src/store/agent-session-view.ts';

      const view = window.view = createAgentSessionView(window.sessionId, connect({ url: '' }));
      view.start();
      function Harness() {
        const [query, setQuery] = useState('');
        window.search = setQuery;
        return <main data-pane className="grid h-screen bg-background text-foreground"><TranscriptView view={view} query={query} /></main>;
      }
      createRoot(document.getElementById('root')).render(
        <HostProvider><SessionsProvider><TooltipProvider><Harness /></TooltipProvider></SessionsProvider></HostProvider>
      );
    `,
    resolveDir: root,
    loader: "tsx",
  },
  tsconfig: `${root}/web/tsconfig.json`,
  bundle: true,
  outfile: "transcript-payloads-fixture.js",
  write: false,
  format: "iife",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [{
    name: "wasm-url",
    setup(build) {
      build.onResolve({ filter: /\?(url|worker)/ }, ({ path }) => ({ path, namespace: "asset" }));
      build.onLoad({ filter: /.*/, namespace: "asset" }, () => ({ contents: "export default '';" }));
    },
  }],
});
const styles = await viteBuild({
  configFile: `${root}/web/vite.config.ts`,
  logLevel: "silent",
  build: { write: false, rollupOptions: { input: `${root}/web/src/index.css` } },
});
const css = styles.output.filter(file => file.type === "asset" && file.fileName.endsWith(".css"))
  .map(file => file.source).join("\n");
const script = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
const token = "payload-test-token";
const lines = word => Array.from({ length: 300 }, (_, i) => `${word} line ${i}`).join("\n");
const paragraph = "The session host streams reduced entries to the browser. ".repeat(12);

describe("Tool payloads the transcript left out", () => {
  let browser, page, errors, host, running, id, log, reads;
  before(async () => { browser = await chromium.launch({ headless: true }); });
  after(async () => { await browser?.close(); });

  const tool = (callId, name, input, result, isError = false) => {
    log.append({ type: "tool_started", callId, name, input });
    log.append({ type: "tool_ended", callId, result, isError });
  };
  const say = (messageId, text = paragraph) => log.append({ type: "message", id: messageId, text, final: true });

  beforeEach(async () => {
    host = new SessionHost();
    host.registerBackend(new FakeBackend());
    id = await host.create({ scope: "/tmp", backend: "fake", modelId: "fake-1" });
    log = host.logFor(id);
    tool("ancient", "Read", { file_path: "/ancient.ts" }, lines("needle"));
    for (let i = 0; i < 450; i++) say(`filler-${i}`, `Filler ${i}`);
    for (let i = 0; i < 6; i++) say(`before-${i}`);
    tool("read", "Read", { file_path: "/a.ts" }, lines("alpha"));
    say("between");
    tool("edit", "Edit", { file_path: "/b.ts", old_string: lines("same"), new_string: `${lines("same")}\nadded here` }, "ok");
    for (let i = 0; i < 6; i++) say(`after-${i}`);
    running = await serve({ host, token, assets: {} });
    await open();
  });
  afterEach(async () => {
    await page?.close();
    await running.close();
    await host.dispose(id);
    assert.deepEqual(errors, []);
  });

  async function open({ theme = "light", viewport = { width: 1200, height: 800 } } = {}) {
    await page?.close();
    errors = [];
    reads = [];
    page = await browser.newPage({ viewport });
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => { if (request.url().includes("/presentation")) reads.push(new URL(request.url())); });
    await page.goto(`${running.url}/auth?token=${token}`, { waitUntil: "domcontentloaded" });
    await page.route(`${running.url}/`, route => route.fulfill({ contentType: "text/html", body: `<html class="${theme}"><meta name="viewport" content="width=device-width"><body><div id="root"></div></body></html>` }));
    await page.route("**/api/config", route => route.fulfill({ json: { scope: "/tmp", backends: ["fake"] } }));
    await page.goto(running.url, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: css });
    await page.evaluate(id => { window.sessionId = id; }, id);
    await page.addScriptTag({ content: script });
    await row("assistant:after-5").waitFor();
  }

  const row = key => page.locator(`[data-entry-key="${key}"]`);
  const card = key => row(key).locator("details").first();
  const toggle = key => card(key).locator(":scope > summary").click();
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))));
  const top = locator => locator.evaluate(element => element.getBoundingClientRect().top);
  const calls = () => reads.filter(url => url.pathname.endsWith("/tool")).length;
  const hold = async () => {
    let release;
    const held = new Promise(done => { release = done; });
    await page.route("**/presentation/tool?*", async route => { await held; await route.continue(); });
    return release;
  };

  it("draws a closed row from the stub, then loads once with no scroll jump", async () => {
    assert.match(await card("tool:read").locator(":scope > summary").textContent(), /\/a\.ts.*300 lines/);
    assert.match(await card("tool:edit").locator(":scope > summary").textContent(), /\/b\.ts.*\+301 −300/);
    assert.equal(calls(), 0);
    await row("tool:read").scrollIntoViewIfNeeded();
    await page.locator(".transcript-scroller").evaluate(element => { element.scrollTop -= 100; });
    await settle();
    const place = await top(card("tool:read"));
    const release = await hold();
    await toggle("tool:read");
    await row("tool:read").getByRole("status").getByText("Loading…").waitFor();
    assert.ok(Math.abs(await top(card("tool:read")) - place) <= 1);
    release();
    await row("tool:read").getByText("alpha line 0").waitFor();
    await settle();
    assert.ok(Math.abs(await top(card("tool:read")) - place) <= 1);
    await toggle("tool:read");
    await toggle("tool:read");
    assert.ok(await row("tool:read").getByText("alpha line 0").isVisible());
    assert.equal(calls(), 1);
  });

  it("does not move a reader who scrolled on before the payload arrived", async () => {
    await row("tool:read").scrollIntoViewIfNeeded();
    const release = await hold();
    await toggle("tool:read");
    await row("tool:read").getByRole("status").waitFor();
    const anchor = row("assistant:between");
    await anchor.evaluate(element => { element.closest(".transcript-scroller").scrollTop += element.getBoundingClientRect().top - 10; });
    await settle();
    const place = await top(anchor);
    release();
    await row("tool:read").getByText("alpha line 0").waitFor();
    await settle();
    assert.ok(Math.abs(await top(anchor) - place) <= 1);
  });

  it("shows the whole diff of an omitted edit", async () => {
    await toggle("tool:edit");
    await row("tool:edit").getByText("added here").waitFor();
    assert.equal(await row("tool:edit").getByText("same line 299").count(), 1);
  });

  it("offers a retry after a failure", async () => {
    await page.route("**/presentation/tool?*", route => route.fulfill({ status: 503, json: { error: "busy" } }));
    await toggle("tool:read");
    await row("tool:read").getByRole("alert").getByText("busy").waitFor();
    await page.unroute("**/presentation/tool?*");
    await row("tool:read").getByRole("button", { name: "Retry" }).click();
    await row("tool:read").getByText("alpha line 0").waitFor();
    assert.equal(await row("tool:read").getByRole("alert").count(), 0);
  });

  it("follows an open call as it streams, and reads nothing for a closed one", async () => {
    log.append({ type: "tool_started", callId: "live", name: "Bash", input: { command: "watch" } });
    await row("tool:live").waitFor();
    log.append({ type: "tool_updated", callId: "live", update: lines("first") });
    await settle();
    assert.equal(calls(), 0);
    await toggle("tool:live");
    await row("tool:live").getByText("first line 0").waitFor();
    log.append({ type: "tool_updated", callId: "live", update: lines("second") });
    await row("tool:live").getByText("second line 0").waitFor();
    log.append({ type: "tool_ended", callId: "live", result: lines("third"), isError: false });
    await row("tool:live").getByText("third line 0").waitFor();
    assert.equal(calls(), 3);
  });

  it("shows a large failure at once", async () => {
    tool("failed", "Bash", { command: "false" }, lines("broken"), true);
    await row("tool:failed").getByText("broken line 0").waitFor();
    assert.equal(calls(), 0);
  });

  it("searches omitted and unloaded payloads, live, and marks them when opened", async () => {
    await page.evaluate(() => window.search("needle line 299"));
    await row("tool:ancient").waitFor();
    assert.deepEqual(await page.locator("[data-entry-key]").evaluateAll(rows => rows.map(row => row.dataset.entryKey)), ["tool:ancient"]);
    await toggle("tool:ancient");
    await row("tool:ancient").locator("mark").first().waitFor({ state: "attached" });
    assert.equal(await row("tool:ancient").locator("mark").textContent(), "needle line 299");
    say("streamed", "a needle line 299 in text");
    await row("assistant:streamed").waitFor();
    tool("late", "Read", { file_path: "/late.ts" }, lines("needle"));
    await row("tool:late").waitFor();
    assert.ok(!reads.some(url => url.searchParams.has("before")), "no page is loaded");
    await page.evaluate(() => window.search("not there"));
    await page.getByText("No Entry matches.").waitFor();
    await page.evaluate(() => window.search(""));
    await row("assistant:after-5").waitFor();
    assert.equal(await row("tool:ancient").count(), 0);
  });

  it("keeps the reader's place when earlier matches load", async () => {
    for (let i = 0; i < 150; i++) say(`more-${i}`, `Filler again ${i}`);
    await page.evaluate(() => window.search("filler"));
    const more = page.getByRole("button", { name: "200 earlier matches · load earlier" });
    await more.waitFor();
    await page.locator(".transcript-scroller").evaluate(element => { element.scrollTop = 0; });
    await settle();
    const anchor = row("assistant:filler-200");
    const place = await top(anchor);
    await more.click();
    await row("assistant:filler-0").waitFor({ state: "attached" });
    await settle();
    assert.ok(Math.abs(await top(anchor) - place) <= 1);
    assert.equal(await page.getByText(/earlier matches/).count(), 0);
  });

  for (const theme of ["light", "dark"]) {
    for (const [name, viewport] of [["desktop", { width: 1200, height: 800 }], ["phone", { width: 390, height: 844 }]]) {
      it(`fits every state on ${name} in ${theme} mode`, async () => {
        await open({ theme, viewport });
        await toggle("tool:edit");
        await row("tool:edit").getByText("added here").waitFor({ state: "attached" });
        const release = await hold();
        await toggle("tool:read");
        await row("tool:read").getByRole("status").waitFor();
        const shot = async state => {
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${theme}-${state}.png` });
        };
        await row("tool:read").scrollIntoViewIfNeeded();
        await shot("loading");
        release();
        await row("tool:read").getByText("alpha line 0").waitFor();
        await shot("loaded");
        await page.unroute("**/presentation/tool?*");
        await page.route("**/presentation/tool?*", route => route.abort());
        await page.evaluate(() => window.search("needle"));
        await toggle("tool:ancient");
        await row("tool:ancient").getByRole("alert").waitFor();
        await shot("failed");
      });
    }
  }
});
