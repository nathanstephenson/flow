import { getAsset, isSea } from 'node:sea';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
let extracted: string | undefined;
function embeddedDirectory(): string {
  if (extracted) return extracted;
  const directory = mkdtempSync(join(tmpdir(), 'flow-workflow-runtime-'));
  writeFileSync(join(directory, 'runtime.cjs'), Buffer.from(getAsset('workflow-runtime.cjs')), { mode: 0o400 });
  mkdirSync(join(directory, 'typescript'));
  writeFileSync(join(directory, 'typescript/tsc'), Buffer.from(getAsset('tsc')), { mode: 0o500 });
  for (const [name, text] of Object.entries(JSON.parse(getAsset('tsc-libraries.json', 'utf8')) as Record<string, string>)) writeFileSync(join(directory, 'typescript', name), text, { mode: 0o400 });
  process.once('exit', () => rmSync(directory, { recursive: true, force: true }));
  return extracted = directory;
}
export function embeddedWorkflowRuntime(): string {
  if (!isSea()) throw new Error('Supply runtimePath from build:workflow-runtime for a source installation');
  return join(embeddedDirectory(), 'runtime.cjs');
}
export function workflowCompiler(runtimePath: string): string {
  const beside = join(dirname(runtimePath), 'typescript/tsc');
  return existsSync(beside) ? beside : join(dirname(createRequire(import.meta.url).resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`)), 'lib/tsc');
}
