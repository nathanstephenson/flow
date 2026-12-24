// PLAYWRIGHT_MODULE=/usr/local/share/npm-global/lib/node_modules/playwright/index.mjs node --test web/tests/transcript-sections.browser.test.mjs
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { build as viteBuild } from "vite";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../../", import.meta.url));
// The real transcript, store and reducer. Only the transport is faked.
const bundle = await build({
  stdin: {
    contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { initialState, reduce } from './src/client/reduce.ts';
      import { entryMatches } from './src/client/search.ts';
      import { HostProvider } from './web/src/host.tsx';
      import { SessionsProvider } from './web/src/agent-sessions.tsx';
      import { TooltipProvider } from './web/src/components/ui/tooltip.tsx';
      import { TranscriptView } from './web/src/components/transcript-view.tsx';
      import { revealEntry } from './web/src/components/agent-session-pane.tsx';
      import { createAgentSessionView } from './web/src/store/agent-session-view.ts';

      const PAGE = 40;
      let state = initialState(), seq = 0, listener;
      const at = '2026-12-23T10:00:00.000Z';
      const indexed = (from, to) => state.entries.slice(from, to).map((entry, i) => ({ index: from + i, entry }));
      const log = event => { const previous = state.entries; state = reduce(state, { seq: ++seq, sessionId: 'fixture', at, event }); return previous; };
      window.emit = (...events) => {
        const previous = state.entries;
        events.forEach(log);
        listener.onUpdate({ type: 'update', seq, state, total: state.entries.length,
          entries: indexed(0).filter(({ index, entry }) => previous[index] !== entry) });
      };
      window.reveal = revealEntry;
      const tool = (id, name, input, result, isError = false) => [
        { type: 'tool_started', callId: id, name, input }, { type: 'tool_ended', callId: id, result, isError },
      ];
      const lines = word => Array.from({ length: 60 }, (_, i) => word + ' line ' + i).join('\\n');
      const paragraph = 'The session host streams reduced entries to the browser. '.repeat(12);
      const turn = n => [
        { type: 'user_message', id: 'u' + n, text: 'Question ' + n }, { type: 'turn_started', turnId: 't' + n },
        { type: 'thinking', id: 'th' + n, text: 'pondering' + n, final: true },
        ...tool('a' + n, 'Bash', { command: 'ls ' + n }, lines('needle' + n)),
        ...tool('b' + n, 'Read', { file_path: '/b' + n }, lines('beta' + n)),
        { type: 'message', id: 'mid' + n, text: 'Halfway ' + n, final: true },
        ...tool('c' + n, 'Grep', { pattern: 'c' + n }, 'gamma' + n),
        { type: 'message', id: 'end' + n, text: 'Answer ' + n + '. ' + paragraph, final: true },
        { type: 'turn_ended', turnId: 't' + n, reason: 'complete' },
      ];
      for (let n = 1; n <= 12; n++) turn(n).forEach(log);
      [
        { type: 'user_message', id: 'live', text: 'Live question' }, { type: 'turn_started', turnId: 'live' },
        ...tool('failed', 'Bash', { command: 'false' }, 'exit code 1 output', true),
        { type: 'message', id: 'after-failed', text: 'That failed. ' + paragraph, final: true },
      ].forEach(log);

      const view = createAgentSessionView('fixture', {
        subscribe() { throw new Error('unused'); },
        subscribePresentation(options) {
          listener = options;
          queueMicrotask(() => {
            const start = Math.max(0, state.entries.length - PAGE);
            options.onLink('live');
            options.onSnapshot({ type: 'snapshot', seq, state, entries: indexed(start), related: [], start, total: state.entries.length });
          });
          return () => {};
        },
        async readPresentation(_, before) {
          const start = Math.max(0, before - PAGE);
          return { seq, entries: indexed(start, before), start, total: state.entries.length };
        },
        async searchPresentation(_, query) {
          const entries = indexed(0).filter(({ entry }) => entryMatches(entry, query));
          return { seq, matches: entries.map(({ index }) => index), entries, earlier: 0 };
        },
      });
      view.start();
      function Harness() {
        const [query, setQuery] = useState('');
        window.search = query => flushSync(() => setQuery(query));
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
  outfile: "transcript-sections-fixture.js",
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

describe("Closed transcript sections mount on first open", () => {
  let browser;
  let page;
  let errors;
  before(async () => { browser = await chromium.launch({ headless: true }); });
  after(async () => { await browser?.close(); });
  beforeEach(() => open());
  afterEach(async () => {
    await page?.close();
    assert.deepEqual(errors, []);
  });

  async function open({ theme = "light", viewport = { width: 1200, height: 800 } } = {}) {
    await page?.close();
    errors = [];
    page = await browser.newPage({ viewport });
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://flow.test/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: `<html class="${theme}"><meta name="viewport" content="width=device-width"><body><div id="root"></div></body></html>` });
      if (path === "/api/config") return route.fulfill({ json: { scope: "/tmp/project", backends: ["fake"] } });
      if (path === "/api/sessions") return route.fulfill({ json: [] });
      return route.abort();
    });
    await page.goto("http://flow.test/", { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    await row("assistant:after-failed").waitFor();
  }

  const row = key => page.locator(`[data-entry-key="${key}"]`);
  const lastTurn = () => page.locator("details.group\\/turn").last();
  const chain = () => lastTurn().locator("details[data-entry-keys]").first();
  const summary = section => section.locator(":scope > summary");
  const isOpen = section => section.evaluate(element => element.open);
  const emit = (...events) => page.evaluate(events => window.emit(...events), events);
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))));
  const scroller = () => page.locator(".transcript-scroller");
  const fromBottom = () => scroller().evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight);
  const top = locator => locator.evaluate(element => element.getBoundingClientRect().top);
  const openLastChain = async () => {
    await summary(lastTurn()).click();
    await summary(chain()).click();
  };

  it("mounts each level only when it opens, and never paints one empty", async () => {
    assert.equal(await row("tool:a12").count(), 0);
    assert.ok(!(await scroller().textContent()).includes("needle12"));
    await page.evaluate(() => {
      window.empty = 0;
      const watch = () => {
        for (const section of document.querySelectorAll("details[open]")) if (section.children.length < 2) window.empty += 1;
        requestAnimationFrame(watch);
      };
      watch();
    });
    await summary(lastTurn()).click();
    assert.equal(await chain().count(), 1);
    assert.equal(await row("tool:c12").count(), 1);
    assert.equal(await row("tool:a12").count(), 0);
    await summary(chain()).click();
    assert.ok(await row("thinking:th12").isVisible());
    assert.ok(!(await row("tool:a12").textContent()).includes("needle12"));
    await summary(row("tool:a12").locator("details").first()).click();
    await page.getByText("needle12 line 0").waitFor();
    const raw = row("tool:a12").locator("details details");
    assert.equal(await raw.locator("pre").count(), 0);
    await summary(raw).click();
    assert.ok(await raw.locator("pre").isVisible());
    await settle();
    assert.equal(await page.evaluate(() => window.empty), 0);
  });

  it("keeps nested state and selection when a section closes and reopens", async () => {
    await openLastChain();
    const card = row("tool:a12").locator("details").first();
    await summary(card).click();
    await card.getByRole("button", { name: "Show all" }).click();
    await card.evaluate(element => {
      window.kept = element;
      getSelection().selectAllChildren([...element.querySelectorAll("pre")].at(-1));
    });
    const selected = await page.evaluate(() => getSelection().toString());
    assert.ok(selected.includes("needle12"));
    for (const open of [false, true]) {
      await lastTurn().evaluate((element, open) => { element.open = open; }, open);
      await settle();
    }
    assert.ok(await card.evaluate(element => element === window.kept && element.open));
    assert.ok(await card.getByRole("button", { name: "Show less" }).isVisible());
    assert.equal(await page.evaluate(() => getSelection().toString()), selected);
  });

  it("finds text inside sections that were never opened, and highlights it once opened", async () => {
    await page.evaluate(() => window.search("needle3 "));
    await row("tool:a3").waitFor();
    assert.deepEqual(await page.locator("[data-entry-key]").evaluateAll(rows => rows.map(row => row.dataset.entryKey)), ["tool:a3"]);
    assert.equal(await page.locator("mark").count(), 0);
    await summary(row("tool:a3").locator("details").first()).click();
    assert.equal((await page.locator("mark").first().textContent()).toLowerCase(), "needle3 ");

    await page.evaluate(() => window.search("line 59"));
    const chains = page.locator("details[data-entry-keys]");
    assert.equal(await page.locator("details[data-entry-keys] [data-entry-key]").count(), 0);
    assert.deepEqual((await chains.evaluateAll(all => all.flatMap(one => one.dataset.entryKeys.split(" ")))).sort(),
      Array.from({ length: 12 }, (_, i) => [`tool:a${i + 1}`, `tool:b${i + 1}`]).flat().sort());
  });

  for (const from of ["top", "bottom"]) it(`reveals an Entry inside a closed chain inside a closed turn from the ${from}`, async () => {
    const key = "tool:b10";
    assert.equal(await row(key).count(), 0);
    if (from === "top") await scroller().evaluate(element => { element.scrollTop = 0; });
    await settle();
    await page.evaluate(key => window.reveal(key), key);
    assert.ok(await row(key).evaluate(element => element.classList.contains("entry-flash")));
    assert.equal(await page.locator("details[data-entry-keys][open]").count(), 2);
    await settle();
    const box = await row(key).boundingBox();
    assert.ok(Math.abs(box.y + box.height / 2 - 400) < 60);
    assert.equal(await isOpen(row(key).locator("details").first()), false);

    await page.evaluate(() => window.reveal("tool:not-loaded"));
    assert.equal(await page.locator("details[data-entry-keys][open]").count(), 2);
  });

  it("mounts a failure that opens itself, and a call that fails after it was drawn", async () => {
    assert.ok(await row("tool:failed").getByText("exit code 1 output").isVisible());
    await emit({ type: "tool_started", callId: "late", name: "Bash", input: { command: "sleep 1" } });
    const card = row("tool:late").locator("details").first();
    await card.getByLabel("running").waitFor();
    assert.equal(await isOpen(card), false);
    assert.equal(await card.locator("pre").count(), 0);
    await summary(card).click();
    await emit({ type: "tool_updated", callId: "late", update: "progress so far" });
    await card.getByText("progress so far").waitFor();
    await summary(card).click();
    await emit({ type: "tool_ended", callId: "late", result: "late result", isError: true });
    await settle();
    assert.equal(await isOpen(card), false, "the reader's own choice wins");

    await emit({ type: "message", id: "between", text: "Again.", final: true },
      { type: "tool_started", callId: "later", name: "Bash", input: { command: "sleep 2" } });
    await row("tool:later").waitFor();
    await emit({ type: "tool_ended", callId: "later", result: "later result", isError: true });
    await row("tool:later").getByText("later result").waitFor();
  });

  it("shows streaming thinking, and folds a turn's open sections when the next turn starts", async () => {
    await emit({ type: "thinking", id: "now", text: "first thought", final: false });
    await row("thinking:now").getByText("first thought").waitFor();
    await emit({ type: "thinking", id: "now", text: "first thought, second thought", final: false });
    await row("thinking:now").getByText("second thought").waitFor();
    await emit(
      { type: "thinking", id: "now", text: "first thought, second thought", final: true },
      { type: "message", id: "done", text: "Finished.", final: true },
      { type: "turn_ended", turnId: "live", reason: "complete" },
    );
    await row("assistant:done").waitFor();
    assert.ok(await row("tool:failed").isVisible());
    await emit({ type: "user_message", id: "next", text: "Next question" }, { type: "turn_started", turnId: "next" });
    await row("user:next").waitFor();
    assert.equal(await row("tool:failed").count(), 0);
    assert.equal(await isOpen(lastTurn()), false);
    await summary(lastTurn()).click();
    assert.ok(await row("tool:failed").getByText("exit code 1 output").isVisible());
  });

  it("follows the bottom through streaming and through a section opening", async () => {
    assert.ok(await fromBottom() <= 1);
    for (const text of ["One.", "One. Two.\n\nThree.\n\nFour."]) {
      await emit({ type: "message", id: "stream", text, final: false });
      await settle();
      assert.ok(await fromBottom() <= 1);
    }
    await openLastChain();
    await settle();
    assert.ok(await fromBottom() <= 1);
  });

  it("does not move the reader when a section opens or an earlier page loads", async () => {
    await scroller().evaluate(element => { element.scrollTop = element.scrollHeight / 3; });
    await settle();
    const section = page.locator(".pane-measure > details").nth(1);
    await section.scrollIntoViewIfNeeded();
    await settle();
    const before = await top(section);
    await summary(section).click();
    await settle();
    assert.ok(Math.abs(await top(section) - before) <= 1);

    await scroller().evaluate(element => { element.scrollTop = 0; });
    await settle();
    const anchor = row("assistant:end9");
    const place = await top(anchor);
    const count = await page.locator("details[data-entry-keys]").count();
    await page.getByRole("button", { name: /load earlier/ }).click();
    await page.waitForFunction(count => document.querySelectorAll("details[data-entry-keys]").length > count, count);
    await settle();
    assert.ok(Math.abs(await top(anchor) - place) <= 1);
  });

  it("opens and closes from the keyboard", async () => {
    await summary(lastTurn()).focus();
    await page.keyboard.press("Enter");
    assert.ok(await isOpen(lastTurn()));
    await page.keyboard.press("Tab");
    assert.ok(await summary(chain()).evaluate(element => element === document.activeElement));
    await page.keyboard.press("Space");
    assert.ok(await row("tool:a12").isVisible());
    await page.keyboard.press("Space");
    assert.equal(await isOpen(chain()), false);
    assert.equal(await row("tool:a12").count(), 1);
  });

  for (const theme of ["light", "dark"]) {
    for (const [name, viewport] of [["desktop", { width: 1200, height: 800 }], ["phone", { width: 390, height: 844 }]]) {
      it(`fits an opened section on ${name} in ${theme} mode`, async () => {
        await open({ theme, viewport });
        await openLastChain();
        await summary(row("tool:a12").locator("details").first()).click();
        assert.ok(await page.getByText("needle12 line 0").isVisible());
        await settle();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${theme}.png` });
      });
    }
  }
});
