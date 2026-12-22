import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { build as buildWeb } from "vite";

const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browsers = process.env.PLAYWRIGHT_BROWSER ? [process.env.PLAYWRIGHT_BROWSER] : ["chromium", "firefox", "webkit"];
const root = fileURLToPath(new URL("../../", import.meta.url));
const output = await buildWeb({ configFile: `${root}/web/vite.config.ts`, logLevel: "silent", build: { write: false } });
const css = (Array.isArray(output) ? output : [output]).flatMap(result => result.output)
  .filter(asset => asset.fileName.endsWith(".css")).map(asset => asset.source).join("\n");
const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ComposerEnquiry } from './web/src/components/composer-enquiry.tsx';
      const options = [
        { label: 'Keep', description: 'Keep the current layout. Nothing moves, but the long trade-off at the end of this text is the part that decides it.' },
        { label: 'Replace', description: 'Replace the layout with the new one. Every screen changes, and the long trade-off at the end of this text is the part that decides it.' },
      ];
      createRoot(document.getElementById('root')).render(
        <ComposerEnquiry question={{ header: 'Layout', question: 'Which layout?', multiSelect: false, options }}
          rows={options} cursor={0} chosen={[]} progress={undefined} hint={undefined}
          listboxId="enquiry" rowId={index => 'row-' + index} onChoose={() => {}} onHighlight={() => {}} />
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

for (const browserName of browsers) describe(`${browserName}: Enquiry Option descriptions`, () => {
  let browser;
  before(async () => {
    browser = await playwright[browserName].launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}),
    });
  });
  after(async () => { await browser?.close(); });

  const open = async (touch) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 },
      ...(touch && browserName !== "firefox" ? { isMobile: true, hasTouch: true } : { hasTouch: touch }) });
    await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator("#row-1").waitFor();
    if (process.env.SCREENSHOT_DIR) {
      for (const theme of ["light", "dark"]) {
        await page.evaluate(theme => document.documentElement.classList.toggle("dark", theme === "dark"), theme);
        await page.locator("#root > div").screenshot({
          path: `${process.env.SCREENSHOT_DIR}/${browserName}-${touch ? "touch" : "pointer"}-${theme}.png`,
        });
      }
    }
    return page;
  };
  const wrapped = page => page.locator("#row-1 .pl-5").isVisible();

  it("shows every full description on a touch screen", async (t) => {
    const page = await open(true);
    if (!(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))) t.skip("no coarse pointer emulation");
    else assert.equal(await wrapped(page), true);
    await page.close();
  });

  it("shows only the cursor row's full description with a mouse", async () => {
    const page = await open(false);
    assert.equal(await wrapped(page), false);
    await page.close();
  });
});
