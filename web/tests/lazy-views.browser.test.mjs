// npm run build:web && PLAYWRIGHT_MODULE=/usr/local/share/npm-global/lib/node_modules/playwright/index.mjs node --test web/tests/lazy-views.browser.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { FakeBackend } from "../../src/backend/fake/index.ts";
import { ConfigStore } from "../../src/daemon/config-store.ts";
import { SessionHost } from "../../src/daemon/host.ts";
import { serve } from "../../src/daemon/server.ts";
import { ShellRegistry } from "../../src/daemon/shell.ts";
import { TranscriptStore } from "../../src/daemon/store.ts";
import { manifestOf } from "../../src/web/manifest.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const assets = manifestOf(fileURLToPath(new URL("../dist", import.meta.url)));
const token = "lazy-views-token";
const PAGES = [
  { chunk: "workflow-schedules-page", hash: "#/schedules", heading: "Schedules" },
  { chunk: "spend-page", hash: "#/spend", heading: "Spend" },
  { chunk: "pull-requests-page", hash: "#/pull-requests", heading: "Pull Requests" },
];

describe("views loaded on demand", () => {
  let root, host, server, sessionId, browser, page, requested;
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "flow-lazy-views-"));
    await writeFile(join(root, "config.json"), JSON.stringify({ setup: { completed: true } }));
    const store = new TranscriptStore(root);
    host = new SessionHost({ store, defaultBackend: () => "fake" });
    host.registerBackend(new FakeBackend());
    sessionId = await host.create({ scope: root, backend: "fake" });
    host.logFor(sessionId).append({ type: "message", id: "one", text: "TRANSCRIPT_READY", final: true });
    const shells = new ShellRegistry({ loadPty: async () => ({ spawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) }) });
    server = await serve({ host, store, config: new ConfigStore(root), shells, token, scope: root, assets });
    browser = await chromium.launch();
  });
  after(async () => {
    await browser?.close();
    await server?.close();
    await host?.shutdown();
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(10_000);
    requested = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    await page.context().addCookies([{ name: "flow", value: token, url: server.url }]);
  });
  afterEach(async () => { await page.close(); });

  const open = (hash) => page.goto(`${server.url}/${hash}`, { waitUntil: "domcontentloaded" });
  const openShell = async () => {
    await open(`#/s/${sessionId}`);
    await page.getByRole("button", { name: /bottom Dock/ }).first().click();
    await page.locator('[data-dock="bottom"]').getByRole("button", { name: /Shell/ }).click();
  };
  const loaded = (chunk) => requested.some((path) => path.startsWith(`/assets/${chunk}-`));

  it("opens an Agent Session without the views it does not show", async () => {
    await open(`#/s/${sessionId}`);
    await page.getByText("TRANSCRIPT_READY").waitFor();
    for (const chunk of ["shell-pane", "workflow-schedules-page", "spend-page", "pull-requests-page"]) {
      assert.equal(loaded(chunk), false, chunk);
    }
  });

  for (const { chunk, hash, heading } of PAGES) {
    it(`loads ${heading}, and offers a reload when its chunk is gone`, async () => {
      await page.route(`**/assets/${chunk}-*.js`, (route) => route.fulfill({ status: 404 }));
      await open(hash);
      const reload = page.getByRole("alert").getByRole("button", { name: "Reload" });
      await reload.waitFor();
      await page.unroute(`**/assets/${chunk}-*.js`);
      await reload.click();
      await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      assert.ok(loaded(chunk));
    });
  }

  it("loads New Agent Session, and offers a reload when its chunk is gone", async () => {
    const openNew = () => page.getByRole("button", { name: "New Agent Session", exact: true }).first().click();
    await page.route("**/assets/new-agent-session-page-*.js", (route) => route.fulfill({ status: 404 }));
    await open(`#/s/${sessionId}`);
    await openNew();
    const reload = page.getByRole("alert").getByRole("button", { name: "Reload" });
    await reload.waitFor();
    await page.unroute("**/assets/new-agent-session-page-*.js");
    await reload.click();
    await page.getByText("TRANSCRIPT_READY").waitFor();
    await openNew();
    await page.getByRole("heading", { name: "New Agent Session", exact: true }).waitFor();
  });

  it("loads the Shell, and offers a reload when its chunk is gone", async () => {
    await page.route("**/assets/shell-pane-*.js", (route) => route.fulfill({ status: 404 }));
    await openShell();
    const reload = page.getByRole("alert").getByRole("button", { name: "Reload" });
    await reload.waitFor();
    await page.unroute("**/assets/shell-pane-*.js");
    await reload.click();
    await page.locator('[data-dock="bottom"] canvas').waitFor();
  });
});
