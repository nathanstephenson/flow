import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../../", import.meta.url));
const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ProvidersSettings } from './web/src/components/settings-providers.tsx';
      import { HostProvider } from './web/src/host.tsx';
      createRoot(document.getElementById('root')).render(<HostProvider><ProvidersSettings /></HostProvider>);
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

describe("per-backend auto-compaction settings", () => {
  let browser;
  let page;
  let saved;
  let patches;
  before(async () => { browser = await chromium.launch({ headless: true }); });
  after(async () => { await browser?.close(); });
  beforeEach(async () => {
    saved = { scope: "/tmp/project", backends: ["pi"], providers: {} };
    patches = [];
    page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
    await page.route("http://flow.test/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/") await route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      else if (path === "/api/config" && request.method() === "GET") {
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(saved) });
      } else if (path === "/api/config" && request.method() === "PUT") {
        const patch = request.postDataJSON();
        patches.push(patch);
        for (const [key, entries] of Object.entries(patch.providers)) {
          const next = { ...saved.providers[key] };
          for (const [backend, value] of Object.entries(entries)) {
            if (value === null || value === "") delete next[backend];
            else next[backend] = value;
          }
          saved.providers[key] = next;
        }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ providers: saved.providers }) });
      } else if (path === "/api/models") {
        await route.fulfill({ contentType: "application/json", body: JSON.stringify([{
          backend: "pi", autoCompaction: "model-change",
          models: [{ id: "p/one", contextWindow: 16384 }, { id: "p/two" }],
        }]) });
      } else await route.abort();
    });
    await page.goto("http://flow.test/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator("details summary").click();
    await page.getByRole("combobox", { name: "pi Auto-compaction mode" }).waitFor();
  });
  afterEach(async () => { await page?.close(); });

  async function savedPatch(action) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === "PUT"),
      action(),
    ]);
    return response.request().postDataJSON();
  }

  it("saves each change at once, restores on remount, and clears the override", async () => {
    const mode = page.getByRole("combobox", { name: "pi Auto-compaction mode" });
    assert.equal(await page.getByRole("combobox", { name: "pi Auto-compaction model" }).count(), 0);
    await mode.click();
    assert.deepEqual(
      await savedPatch(() => page.getByRole("option", { name: "Enabled with target" }).click()),
      { providers: { autoCompaction: { pi: { mode: "enabled", targetPercent: 80 } } } },
    );
    const percent = page.getByRole("spinbutton", { name: "pi Auto-compaction target percentage" });
    await percent.fill("75");
    assert.deepEqual(
      await savedPatch(() => percent.press("Enter")),
      { providers: { autoCompaction: { pi: { mode: "enabled", targetPercent: 75 } } } },
    );
    await page.getByRole("combobox", { name: "pi Compaction Model" }).click();
    assert.deepEqual(
      await savedPatch(() => page.getByRole("option", { name: "p/one" }).click()),
      { providers: { compactionModels: { pi: "p/one" } } },
    );
    await page.reload();
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator("details summary").click();
    assert.match(await page.getByRole("combobox", { name: "pi Auto-compaction mode" }).textContent(), /Enabled with target/);
    assert.equal(await page.getByRole("spinbutton", { name: "pi Auto-compaction target percentage" }).inputValue(), "75");
    assert.match(await page.getByRole("combobox", { name: "pi Compaction Model" }).textContent(), /p\/one/);
    await page.getByRole("combobox", { name: "pi Auto-compaction mode" }).click();
    assert.deepEqual(
      await savedPatch(() => page.getByRole("option", { name: "Use backend default" }).click()),
      { providers: { autoCompaction: { pi: null } } },
    );
    await page.getByRole("combobox", { name: "pi Compaction Model" }).click();
    assert.deepEqual(
      await savedPatch(() => page.getByRole("option", { name: "Use current model" }).click()),
      { providers: { compactionModels: { pi: "" } } },
    );
  });

  it("refuses a target outside 1 to 99 without saving", async () => {
    await page.getByRole("combobox", { name: "pi Auto-compaction mode" }).click();
    await savedPatch(() => page.getByRole("option", { name: "Enabled with target" }).click());
    const percent = page.getByRole("spinbutton", { name: "pi Auto-compaction target percentage" });
    await percent.fill("150");
    await percent.press("Enter");
    await page.getByText("Enter an integer from 1 to 99.").waitFor();
    assert.equal(patches.length, 1);
  });
});
