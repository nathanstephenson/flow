import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { killWorkerTree, workerEntry } from '../src/backend/worker/launcher.ts';

const failure = (code: string) => () => { throw Object.assign(new Error(`kill ${code}`), { code }); };

test('process group kill ignores EPERM only after the worker exited', { skip: process.platform === 'win32' }, async t => {
  t.mock.method(process, 'kill', failure('EPERM'));
  await killWorkerTree({ pid: 1, exitCode: 0, signalCode: null } as ChildProcess);
  await killWorkerTree({ pid: 1, exitCode: null, signalCode: 'SIGTERM' } as ChildProcess);
  await assert.rejects(killWorkerTree({ pid: 1, exitCode: null, signalCode: null } as ChildProcess), /EPERM/);
});

test('an installed worker starts from the bundle when there is one, and a source checkout never does', t => {
  const root = mkdtempSync(join(tmpdir(), 'flow-worker-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launcher = (tree: string, file: string) => pathToFileURL(join(root, tree, 'backend/worker', file)).href;
  assert.equal(workerEntry(launcher('dist', 'launcher.js')), join(root, 'dist/backend/worker/entry.js'));
  mkdirSync(join(root, 'build'));
  writeFileSync(join(root, 'build/backend-worker.mjs'), '');
  assert.equal(workerEntry(launcher('dist', 'launcher.js')), join(root, 'build/backend-worker.mjs'));
  assert.equal(workerEntry(launcher('src', 'launcher.ts')), join(root, 'src/backend/worker/entry.ts'));
});
