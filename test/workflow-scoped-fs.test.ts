// Workflow TypeScript's scoped fs API on Linux and macOS, without an OS filesystem boundary
// (ADR 0055). Runs on both operating systems in CI; no Bubblewrap is required.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCodeExecutors } from '../src/workflows/executors.ts';
import type { ExecutorContext } from '../src/workflows/scheduler.ts';
import type { VisualSchema } from '../src/protocol/workflows.ts';

const supported = ['linux', 'darwin'].includes(process.platform);
const options = { skip: supported ? false : `Scoped fs is unavailable on ${process.platform}` };
// macOS /tmp is itself a symlink; the scoped API refuses aliases, so work on the canonical path.
const base = realpathSync(mkdtempSync(join(tmpdir(), 'flow-scoped-fs-')));
const runtimePath = join(base, 'runtime.cjs');
before(() => { execFileSync(process.execPath, ['scripts/build-workflow-runtime.mjs', runtimePath]); });
after(() => { rmSync(base, { recursive: true, force: true }); });
const executors = await createCodeExecutors({ runtimePath, nodePath: process.execPath, isolationMode: 'none' });

let count = 0;
function fixture() {
  const root = join(base, `case-${++count}`);
  const scope = join(root, 'scope'), outside = join(root, 'outside');
  mkdirSync(scope, { recursive: true }); mkdirSync(outside);
  writeFileSync(join(outside, 'secret'), 'outside-content');
  return { root, scope, outside };
}
function run(scope: string, code: string, outputSchema: VisualSchema = { type: 'string' }) {
  const context: ExecutorContext = { sessionId: 's', executionId: 'e', scope, input: {}, inputSchema: { type: 'object', fields: {} },
    step: { id: 'a', name: 'a', kind: 'typescript', code, outputSchema }, permission: 'auto-accept', signal: new AbortController().signal };
  return executors.typescript.execute(context);
}
const snapshot = (directory: string) => Object.fromEntries(readdirSync(directory, { recursive: true, encoding: 'utf8' }).sort()
  .map(name => { const path = join(directory, name); return [name, statSync(path).isDirectory() ? '<dir>' : readFileSync(path, 'utf8')]; }));
const quote = JSON.stringify;

test('read, write and recursive mkdir round trip', options, async () => {
  const { scope } = fixture();
  assert.equal(await run(scope, 'await fs.mkdir("nested/child"); await fs.writeText("nested/child/value", "hello"); return await fs.readText("nested/child/value");'), 'hello');
  assert.equal(readFileSync(join(scope, 'nested/child/value'), 'utf8'), 'hello');
  // Each API on its own.
  assert.equal(await run(scope, 'await fs.mkdir("a/b/c"); await fs.mkdir("a/b/c"); return "ok";'), 'ok');
  assert.ok(statSync(join(scope, 'a/b/c')).isDirectory());
  assert.equal((statSync(join(scope, 'a/b/c')).mode & 0o777), 0o700);
  assert.equal(await run(scope, 'await fs.writeText("a/b/c/file", "written"); return "ok";'), 'ok');
  assert.equal(readFileSync(join(scope, 'a/b/c/file'), 'utf8'), 'written');
  writeFileSync(join(scope, 'a/plain'), 'from-host');
  assert.equal(await run(scope, 'return await fs.readText("a/plain");'), 'from-host');
  assert.equal(await run(scope, 'return await fs.readText("./a/../a/plain");'), 'from-host');
});

test('writing replaces the destination exactly', options, async () => {
  const { scope } = fixture();
  writeFileSync(join(scope, 'value'), 'a much longer original content');
  assert.equal(await run(scope, 'await fs.writeText("value", "short"); return await fs.readText("value");'), 'short');
  assert.equal(readFileSync(join(scope, 'value'), 'utf8'), 'short');
});

test('symlinks in intermediate components are refused, even to in-Scope directories', options, async () => {
  const { scope, outside } = fixture();
  mkdirSync(join(scope, 'real'));
  writeFileSync(join(scope, 'real', 'secret'), 'inside');
  symlinkSync(outside, join(scope, 'out'));
  symlinkSync('real', join(scope, 'in'));
  const before = snapshot(outside);
  for (const link of ['out', 'in']) {
    await assert.rejects(run(scope, `return await fs.readText(${quote(`${link}/secret`)});`), /symlink/);
    await assert.rejects(run(scope, `await fs.writeText(${quote(`${link}/created`)}, "x"); return "";`), /symlink/);
    await assert.rejects(run(scope, `await fs.mkdir(${quote(`${link}/made/deeper`)}); return "";`), /symlink/);
  }
  assert.deepEqual(snapshot(outside), before);
  assert.deepEqual(readdirSync(join(scope, 'real')), ['secret']);
});

test('a final-component symlink is refused for read, write and mkdir', options, async () => {
  const { scope, outside } = fixture();
  symlinkSync(join(outside, 'secret'), join(scope, 'file'));
  symlinkSync(join(outside, 'missing'), join(scope, 'dangling'));
  symlinkSync(outside, join(scope, 'dir'));
  const before = snapshot(outside);
  await assert.rejects(run(scope, 'return await fs.readText("file");'), /symlink/);
  await assert.rejects(run(scope, 'await fs.writeText("file", "x"); return "";'), /symlink/);
  await assert.rejects(run(scope, 'await fs.writeText("dangling", "x"); return "";'), /symlink/);
  await assert.rejects(run(scope, 'await fs.mkdir("dir"); return "";'), /symlink/);
  await assert.rejects(run(scope, 'await fs.mkdir("dangling"); return "";'), /symlink/);
  assert.deepEqual(snapshot(outside), before);
  assert.equal(existsSync(join(outside, 'missing')), false);
});

test('hard-linked files are refused before any truncation', options, async () => {
  const { scope, outside } = fixture();
  linkSync(join(outside, 'secret'), join(scope, 'alias'));
  await assert.rejects(run(scope, 'return await fs.readText("alias");'), /Hard-linked/);
  await assert.rejects(run(scope, 'await fs.writeText("alias", "x"); return "";'), /Hard-linked/);
  assert.equal(readFileSync(join(outside, 'secret'), 'utf8'), 'outside-content');
  assert.equal(statSync(join(outside, 'secret')).size, 'outside-content'.length);
});

test('non-regular files are refused', options, async () => {
  const { scope } = fixture();
  mkdirSync(join(scope, 'directory'));
  execFileSync('mkfifo', [join(scope, 'pipe')]);
  await assert.rejects(run(scope, 'return await fs.readText("directory");'), /regular files|EISDIR/);
  await assert.rejects(run(scope, 'await fs.writeText("directory", "x"); return "";'), /regular files|EISDIR/);
  await assert.rejects(run(scope, 'return await fs.readText("pipe");'), /regular files/);
  await assert.rejects(run(scope, 'await fs.writeText("pipe", "x"); return "";'), /regular files|ENXIO/);
  writeFileSync(join(scope, 'plain'), 'x');
  await assert.rejects(run(scope, 'await fs.mkdir("plain/child"); return "";'), /ENOTDIR|Scope filesystem/);
});

test('absolute, escaping and empty paths are refused without host paths in errors', options, async () => {
  const { scope, root } = fixture();
  for (const path of ['/etc/passwd', join(scope, 'x'), '../outside/secret', 'a/../../outside/secret', '', '.']) {
    for (const code of [`return await fs.readText(${quote(path)});`, `await fs.writeText(${quote(path)}, "x"); return "";`]) {
      await assert.rejects(run(scope, code), /Scope-relative|escapes Scope|must name a file/);
    }
  }
  await assert.rejects(run(scope, 'await fs.mkdir("../made"); return "";'), /escapes Scope/);
  await assert.rejects(run(scope, 'return await fs.readText("missing");'), error => {
    assert.match((error as Error).message, /ENOENT/);
    assert.doesNotMatch((error as Error).message, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch((error as Error).message, /\/proc\/self\/fd/);
    return true;
  });
  assert.equal(existsSync(join(root, 'made')), false);
});

test('concurrent directory rename and symlink swaps never escape Scope', { ...options, timeout: 60_000 }, async () => {
  const { scope, outside } = fixture();
  const directory = join(scope, 'race'), saved = join(scope, 'race-saved');
  mkdirSync(directory); writeFileSync(join(directory, 'secret'), 'inside');
  const before = snapshot(outside);
  const source = `const fs = require('node:fs'); while (true) { try { fs.renameSync(${quote(directory)}, ${quote(saved)}); fs.symlinkSync(${quote(outside)}, ${quote(directory)}); fs.unlinkSync(${quote(directory)}); fs.renameSync(${quote(saved)}, ${quote(directory)}); } catch {} }`;
  const racer = spawn(process.execPath, ['-e', source], { stdio: 'ignore' });
  try {
    const leaked = await run(scope, `let leaked = 0; for (let i = 0; i < 150; i++) {
      try { if (await fs.readText("race/secret") === "outside-content") leaked++; } catch {}
      try { await fs.writeText("race/created-" + i, "x"); } catch {}
      try { await fs.mkdir("race/made-" + i + "/deep"); } catch {}
    } return leaked;`, { type: 'number' });
    assert.equal(leaked, 0);
  } finally { racer.kill('SIGKILL'); await new Promise(resolve => racer.once('close', resolve)); }
  assert.deepEqual(snapshot(outside), before);
});

test('a final-component symlink swap cannot redirect writes', { ...options, timeout: 60_000 }, async () => {
  const { scope, outside } = fixture();
  const leaf = join(scope, 'swap'), target = join(outside, 'secret');
  const source = `const fs = require('node:fs'); while (true) { try { fs.unlinkSync(${quote(leaf)}); } catch {} try { fs.symlinkSync(${quote(target)}, ${quote(leaf)}); } catch {} }`;
  const racer = spawn(process.execPath, ['-e', source], { stdio: 'ignore' });
  try {
    await run(scope, 'for (let i = 0; i < 300; i++) { try { await fs.writeText("swap", "overwritten"); } catch {} } return "";');
  } finally { racer.kill('SIGKILL'); await new Promise(resolve => racer.once('close', resolve)); }
  assert.equal(readFileSync(target, 'utf8'), 'outside-content');
  assert.deepEqual(readdirSync(outside), ['secret']);
});
