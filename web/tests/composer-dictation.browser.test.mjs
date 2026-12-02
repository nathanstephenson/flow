// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node --test web/tests/composer-dictation.browser.test.mjs
// Set PLAYWRIGHT_BROWSER=chromium|firefox|webkit to select one engine.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browsers = process.env.PLAYWRIGHT_BROWSER ? [process.env.PLAYWRIGHT_BROWSER] : ["chromium", "firefox", "webkit"];
const root = fileURLToPath(new URL("../../", import.meta.url));
const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Composer } from './web/src/components/composer.tsx';
      import { HostProvider } from './web/src/host.tsx';
      import { SessionsProvider } from './web/src/agent-sessions.tsx';
      import { TooltipProvider } from './web/src/components/ui/tooltip.tsx';
      import { useDraftStash } from './web/src/drafts.ts';
      import { EditorView } from '@codemirror/view';
      window.editorText = () => EditorView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString();
      window.sent = [];
      const actions = {
        send: async (text) => { window.sent.push(text); return {}; }, abort: async () => {},
        listSkills: async () => [], setModel() {}, setEffort() {},
      };
      function Harness() {
        const drafts = useDraftStash(['fixture']);
        const chrome = {
          status: 'idle', backend: 'pi', scope: '/tmp/project', queueDepth: 0,
          activeSubagents: 0, activeBackgroundCalls: 0, compacting: false, spoken: false,
          model: { id: 'fixture', label: 'Fixture model' },
          capabilities: { models: [{ id: 'fixture' }] },
        };
        return <main data-pane className="relative h-96" aria-label="Agent Session pane">
          <Composer id="fixture" chrome={chrome} actions={actions} drafts={drafts} authorisingSummary={undefined} />
        </main>;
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
  write: false,
  format: "iife",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"development"' },
});

const stubs = () => {
  window.SpeechRecognition = class {
    start() { window.recognition = this; }
    stop() { this.onend?.(); }
    abort() { this.onend?.(); }
  };
  window.hear = (...parts) => window.recognition.onresult({ results: parts.map((transcript) => [{ transcript }]) });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  window.AudioContext = class {
    sampleRate = 16000;
    audioWorklet = { addModule: async () => {} };
    createMediaStreamSource() { return { connect() {} }; }
    async close() {}
  };
  window.AudioWorkletNode = class {
    port = {};
    constructor() { window.microphone = this; }
  };
  window.speak = () => window.microphone.port.onmessage({ data: new Float32Array(16000).fill(0.5) });
};

for (const browserName of browsers) describe(`${browserName}: Composer dictation`, () => {
  let browser;
  let page;
  let errors;
  let uploads;
  const input = () => page.locator(".cm-content");
  const text = () => page.evaluate(() => window.editorText());
  const open = async (engine) => {
    await page.route("http://flow.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") await route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      else if (path === "/api/config") await route.fulfill({ contentType: "application/json", body: JSON.stringify({ scope: "/tmp/project", backends: ["pi"], dictation: { engine } }) });
      else if (path === "/api/sessions") await route.fulfill({ contentType: "application/json", body: "[]" });
      else if (path === "/api/dictation") {
        uploads.push({ type: route.request().headers()["content-type"], prompt: new URL(route.request().url()).searchParams.get("prompt") });
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ text: "from whisper" }) });
      } else await route.abort();
    });
    await page.goto("http://flow.test/", { waitUntil: "domcontentloaded" });
    await page.evaluate(stubs);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await input().waitFor();
  };
  before(async () => {
    browser = await playwright[browserName].launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}),
    });
  });
  after(async () => { await browser?.close(); });
  beforeEach(async () => {
    errors = [];
    uploads = [];
    page = await browser.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
  });
  afterEach(async () => {
    await page?.close();
    assert.deepEqual(errors, []);
  });

  it("shows no microphone when dictation is off", async () => {
    await open("off");
    assert.equal(await page.getByRole("button", { name: "Dictate" }).count(), 0);
  });

  it("puts live browser speech at the caret and replaces it as recognition improves", async () => {
    await open("browser");
    await input().click();
    await page.keyboard.type("hello world");
    for (let index = 0; index < 6; index++) await page.keyboard.press("ArrowLeft");
    await page.getByRole("button", { name: "Dictate" }).click();
    await page.evaluate(() => window.hear("big"));
    assert.equal(await text(), "hello big world");
    await page.evaluate(() => window.hear("big", " red"));
    assert.equal(await text(), "hello big red world");
    await page.getByRole("button", { name: "Stop dictation" }).click();
    await page.getByRole("button", { name: "Dictate" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.sent), []);
  });

  it("shows whisper text live while recording, then commits it when stopped", async () => {
    await open("whisper");
    await input().click();
    await page.keyboard.type("note");
    await page.getByRole("button", { name: "Dictate" }).click();
    await page.getByRole("button", { name: "Stop dictation" }).waitFor();
    await page.evaluate(() => window.speak());
    await page.waitForFunction(() => window.editorText() === "note from whisper");
    assert.equal(await page.getByRole("button", { name: "Stop dictation" }).count(), 1);
    await page.getByRole("button", { name: "Stop dictation" }).click();
    await page.getByRole("button", { name: "Dictate" }).waitFor();
    assert.equal(await text(), "note from whisper");
    assert.deepEqual(uploads, [{ type: "audio/wav", prompt: "" }, { type: "audio/wav", prompt: "" }]);
  });
});
