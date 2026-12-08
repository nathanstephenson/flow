import assert from 'node:assert/strict';
import { it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, linkSync, renameSync, realpathSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { BackendCreateOptions, BackendSession } from '../src/backend/types.ts';
import type { McpToolSnapshot, WorkflowDefinition } from '../src/protocol/workflows.ts';
import { WorkflowBuilderService, type WorkflowBuilderServiceOptions } from '../src/daemon/workflow-builder.ts';
import { serve } from '../src/daemon/server.ts';
import { SessionHost } from '../src/daemon/host.ts';
import { WorkflowBuilderFiles } from '../src/daemon/workflow-builder-files.ts';

const draft = (): WorkflowDefinition => ({ version: 1, id: 'draft', name: 'Draft', backend: 'fake', inputSchema: { type: 'object', fields: {} }, steps: [], edges: [] });
const valid = (): WorkflowDefinition => ({ ...draft(), steps: [{ id: 'one', name: 'One', kind: 'join' }] });
async function wait(check: () => boolean) { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 2)); assert.ok(check()); }
function fixture(overrides: Partial<WorkflowBuilderServiceOptions> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'flow-builder-test-')));
  const state = join(root, 'state'); const machine = join(root, 'machine'); const project = join(root, 'project');
  for (const path of [state, machine, project]) mkdirSync(path);
  const sessions: Array<{ options: BackendCreateOptions; session: BackendSession; aborted: number; disposed: number; prompts: string[] }> = [];
  const starts: BackendCreateOptions[] = [];
  let projectRoot: string | undefined = machine;
  let rejectPrompt = false;
  let createWait: Promise<void> | undefined;
  let disposeWait: Promise<void> | undefined;
  const host = {
    workflowBuilderModels: async (backend: string, scope: string) => {
      assert.equal(backend, 'fake');
      assert.equal(statSync(scope).isDirectory(), true);
      return { backend: 'fake', models: [{ id: 'model', effortLevels: ['low', 'high'] as Array<'low' | 'high'> }, { id: 'plain' }] };
    },
    recordSpend: () => {},
    createWorkflowBuilderSession: async (_backend: string, options: BackendCreateOptions) => {
      starts.push(options);
      if (createWait) await createWait;
      const entry = { options, aborted: 0, disposed: 0, prompts: [] as string[], session: undefined as unknown as BackendSession };
      entry.session = {
        capabilities: { models: [], providers: [], compaction: false, fork: false, subagents: false, enquiries: false, permissions: false },
        resumeToken: () => undefined, setModel: async () => {}, setEffort: async () => {},
        prompt: async text => { entry.prompts.push(text); if (rejectPrompt) throw new Error('private-credential-raw-error'); },
        abort: async () => { entry.aborted++; }, dispose: async () => { entry.disposed++; if (disposeWait) await disposeWait; },
      };
      sessions.push(entry); return entry.session;
    },
  };
  const config = { projectRoot: () => projectRoot, projectInclude: () => [project], defaultModel: () => 'model', defaultEffort: () => 'low' as const };
  const service = new WorkflowBuilderService({ host, config, scope: project, stateRoot: state, ...overrides });
  return { root, state, machine, project, service, sessions, starts, host, config,
    noProjectRoot: () => { projectRoot = undefined; }, rejectPrompt: () => { rejectPrompt = true; }, delayCreate: (wait: Promise<void>) => { createWait = wait; },
    delayDispose: (wait: Promise<void>) => { disposeWait = wait; },
    cleanup: async () => { await service.shutdown(); rmSync(root, { recursive: true, force: true }); },
  };
}

it('pins opted-in Project, machine root and fallback Scope; rejects unlisted Project', async () => {
  const f = fixture();
  try {
    const machine = await f.service.create({ definition: draft() });
    assert.equal(machine.scope, f.machine);
    const project = await f.service.create({ definition: { ...draft(), projectId: f.project } });
    assert.equal(project.scope, f.project);
    await assert.rejects(f.service.create({ definition: { ...draft(), projectId: f.machine } }), /not opted in/);
    f.noProjectRoot();
    assert.equal((await f.service.create({ definition: draft() })).scope, f.project);
    const { options } = f.sessions[0]!;
    assert.notEqual(options.scope, machine.scope);
    assert.equal(statSync(options.scope).mode & 0o777, 0o700);
    assert.equal(statSync(join(dirname(options.scope), 'workflow.json')).mode & 0o777, 0o600);
    assert.equal(options.mcp, undefined); assert.equal(options.workflow, undefined); assert.equal(options.standingAuthorisations, undefined);
    assert.ok(options.workflowBuilder!.instructions.includes('repeatMapping'));
    assert.ok(options.workflowBuilder!.instructions.includes('"plain"'));
    assert.ok(options.workflowBuilder!.instructions.includes('maxTries'));
    await f.service.close(machine.id);
    assert.ok(!existsSync(options.scope));
  } finally { await f.cleanup(); }
});

it('accepts null only for an unbound authoring draft and stores no Project binding', async () => {
  const f = fixture();
  try {
    const machine = await f.service.create({ definition: draft() });
    f.service.message(machine.id, 'Build a machine-wide workflow');
    assert.ok(f.sessions[0]!.options.workflowBuilder!.instructions.includes('omit projectId'));
    await f.sessions[0]!.options.workflowBuilder!.write(JSON.stringify({ ...valid(), projectId: null }));
    assert.deepEqual(f.service.view(machine.id).definition, valid());
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(dirname(f.sessions[0]!.options.scope), 'workflow.json'), 'utf8')), 'projectId'), false);
    const project = await f.service.create({ definition: { ...draft(), projectId: f.project } });
    f.service.message(project.id, 'Keep this Project');
    await assert.rejects(f.sessions[1]!.options.workflowBuilder!.write(JSON.stringify({ ...valid(), projectId: null })), /previous draft preserved/);
    assert.equal(f.service.view(project.id).definition.projectId, f.project);
  } finally { await f.cleanup(); }
});

it('rejects sibling traversal, final/ancestor symlinks, special files, protected state and credential references', async () => {
  const f = fixture();
  let files: WorkflowBuilderFiles | undefined;
  try {
    writeFileSync(join(f.root, 'outside'), 'private');
    writeFileSync(join(f.machine, 'ok'), 'reference');
    writeFileSync(join(f.machine, '.env'), 'credential');
    writeFileSync(join(f.machine, 'certificate.pem'), 'credential');
    writeFileSync(join(f.state, 'token'), 'state-secret');
    mkdirSync(join(f.machine, 'dir')); writeFileSync(join(f.machine, 'dir/ok'), 'nested');
    symlinkSync(join(f.root, 'outside'), join(f.machine, 'link'));
    symlinkSync(join(f.machine, 'dir'), join(f.machine, 'linked-dir'));
    symlinkSync(f.state, join(f.machine, 'state-link'));
    linkSync(join(f.state, 'token'), join(f.machine, 'aliased-state'));
    execFileSync('mkfifo', [join(f.machine, 'pipe')]);
    files = await WorkflowBuilderFiles.create(f.root, f.state);
    assert.equal(await files.read('machine/ok'), 'reference');
    for (const path of ['../outside', f.root + '-sibling/secret', 'machine/link', 'machine/linked-dir/ok', 'machine/state-link/token', 'machine/pipe', 'state/token', 'machine/.env', 'machine/certificate.pem', 'machine/aliased-state']) {
      await assert.rejects(files.read(path), /reference unavailable/);
    }
    for (const path of ['../', 'state', 'machine/linked-dir']) await assert.rejects(files.list(path));
    assert.ok(!(await files.list('.')).includes('state'));
    assert.ok(!(await files.list('machine')).includes('.env'));
    await assert.rejects(WorkflowBuilderFiles.create(join(f.machine, 'linked-dir'), f.state));
    writeFileSync(join(f.machine, 'huge'), 'x'.repeat(128_001));
    await assert.rejects(files.read('machine/huge'));
    for (let i = 0; i < 220; i++) writeFileSync(join(f.machine, 'dir', String(i)), '');
    const listing = await files.list('machine/dir');
    assert.ok(listing.includes('truncated')); assert.ok(listing.split('\n').length <= 201);
    // A root redirected after creation is not silently re-resolved or followed.
    await files.close(); files = await WorkflowBuilderFiles.create(f.machine, f.state);
    renameSync(f.machine, f.machine + '-old'); mkdirSync(f.machine); writeFileSync(join(f.machine, 'ok'), 'redirected');
    await assert.rejects(files.read('ok'));
    await files.close(); files = await WorkflowBuilderFiles.create('/', f.state);
    await assert.rejects(files.read('/proc/self/environ'));
    await assert.rejects(files.list('/dev'));
  } finally { await files?.close(); await f.cleanup(); }
});

it('validates whole own workflow.json, immutable identity/backend/Project, model/effort and injected credentials without losing the draft', async () => {
  const f = fixture({ validateDefinition: value => { if (value.name === 'credential') throw new Error('raw-token'); } });
  try {
    const view = await f.service.create({ definition: draft() });
    const tool = f.sessions[0]!.options.workflowBuilder!;
    await assert.rejects(tool.write(JSON.stringify(valid())), /not active/);
    f.service.message(view.id, 'Build it');
    assert.equal(JSON.parse(await tool.read('workflow.json')).steps.length, 0);
    const writing = tool.write(JSON.stringify(valid()));
    await assert.rejects(tool.write(JSON.stringify(valid())), /in progress/);
    await writing;
    const accepted = f.service.view(view.id).definition;
    assert.deepEqual(accepted, valid());
    const invalids = [
      draft(), { ...valid(), id: 'other' }, { ...valid(), projectId: f.project }, { ...valid(), backend: 'other' },
      { ...valid(), name: 'credential' }, { ...valid(), edges: [{ id: 'e', from: 'missing', to: 'one', outcome: 'success' }] },
      { ...valid(), steps: [{ id: 'a', name: 'A', kind: 'agent', instructions: '', model: 'invented', effort: 'low', outputSchema: { type: 'string' } }] },
      { ...valid(), steps: [{ id: 'a', name: 'A', kind: 'agent', instructions: '', model: 'plain', effort: 'high', outputSchema: { type: 'string' } }] },
    ];
    for (const value of invalids) {
      await assert.rejects(tool.write(JSON.stringify(value)), /previous draft preserved/);
      assert.deepEqual(f.service.view(view.id).definition, accepted);
      assert.deepEqual(JSON.parse(readFileSync(join(dirname(f.sessions[0]!.options.scope), 'workflow.json'), 'utf8')), accepted);
    }
    await assert.rejects(tool.write('x'.repeat(256_001)));
    await assert.rejects(tool.write('{raw-token'));
    assert.ok(!existsSync(join(f.state, 'workflows')));
    assert.throws(() => f.service.message(view.id, 'concurrent'), /busy/);
    await assert.rejects(f.service.create({ definition: valid(), modelId: 'missing' }), /model is unavailable/);
    await assert.rejects(f.service.create({ definition: valid(), effort: 'max' }), /Effort is unsupported/);
    await assert.rejects(f.service.create({ definition: valid(), effort: 'invented' as never }), /Effort is unsupported/);
    await f.service.create({ definition: valid(), modelId: 'plain' });
    assert.equal(f.sessions.at(-1)!.options.effort, 'off'); // Ignore a saved default for no-control models.
  } finally { await f.cleanup(); }
});

it('returns an immediate running turn, snapshots assistant messages/Spend, rejects overlap and fences late events/tools after cancellation', async () => {
  const f = fixture();
  try {
    const view = await f.service.create({ definition: draft() });
    const first = f.sessions[0]!;
    assert.equal(f.service.message(view.id, 'Hello').status, 'running');
    assert.ok(f.service.hasActiveWork());
    first.options.emit({ type: 'message', id: 'answer', text: 'partial', final: false });
    assert.equal(f.service.view(view.id).messages[1]!.final, false);
    first.options.emit({ type: 'message', id: 'answer', text: 'complete', final: true });
    first.options.emit({ type: 'context_usage', used: 1, window: 100, spend: { tokens: 3, cached: 0, costUSD: 0.01, models: [] } });
    first.options.emit({ type: 'turn_ended', turnId: 't', reason: 'complete' });
    first.options.emit({ type: 'context_usage', used: 2, window: 100, spend: { tokens: 5, cached: 0, costUSD: 0.02, models: [] } });
    assert.equal(f.service.view(view.id).messages.length, 2);
    assert.equal(f.service.view(view.id).messages[1]!.text, 'complete');
    assert.equal(f.service.view(view.id).messages[1]!.final, true);
    assert.deepEqual(f.service.view(view.id).contextUsage, { used: 2, window: 100 });
    assert.equal(f.service.view(view.id).spend!.tokens, 5);
    assert.ok(!f.service.hasActiveWork());
    f.service.message(view.id, 'Again');
    const abortion = f.service.abort(view.id);
    assert.throws(() => f.service.message(view.id, 'While aborting'), /busy/);
    const stopped = await abortion;
    assert.equal(stopped.status, 'idle'); assert.equal(first.disposed, 1); assert.equal(first.aborted, 1);
    first.options.emit({ type: 'message', id: 'late', text: 'must not appear', final: true });
    await assert.rejects(first.options.workflowBuilder!.write(JSON.stringify(valid())));
    assert.ok(!f.service.view(view.id).messages.some(message => message.id === 'late'));
    f.service.message(view.id, 'Continue');
    await wait(() => f.sessions.length === 2);
    const second = f.sessions[1]!;
    assert.equal(second.options.priorSpend!.tokens, 5);
    await wait(() => second.prompts.length === 1);
    assert.match(second.prompts[0]!, /Hello/);
    await f.service.close(view.id);
    assert.equal(second.disposed, 1); assert.throws(() => f.service.view(view.id), /not found/);
    second.options.emit({ type: 'message', id: 'late', text: 'gone', final: true });
    await f.service.close(view.id); // idempotent
  } finally { await f.cleanup(); }
});

function mcp(tools: McpToolSnapshot[], calls = { catalogue: 0, tool: 0 }): Partial<WorkflowBuilderServiceOptions> {
  return {
    mcpCatalogue: async (scope, _projectId, scopeIdentity) => { calls.catalogue++; return { scope, scopeIdentity, connections: [{ id: 'configured', name: 'Configured service', transport: 'http', enabledByDefault: true }], tools: tools.map(({ inputSchema: _input, outputSchema: _output, ...listing }) => listing), errors: [] }; },
    mcpTool: async (scope, _projectId, scopeIdentity, connectionId, toolName) => {
      calls.tool++;
      assert.ok(scope && scopeIdentity);
      const tool = tools.find(tool => tool.connectionId === connectionId && tool.toolName === toolName);
      if (!tool) throw new Error('Unknown MCP tool');
      return structuredClone(tool);
    },
  };
}

it('lists MCP tools without schemas, reads one full snapshot through a virtual file and rejects fabricated or altered snapshots', async () => {
  const tool = { connectionId: 'configured', connectionName: 'Configured service', identity: 'a'.repeat(64), serverIdentity: 'b'.repeat(64), toolName: 'lookup', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } };
  const calls = { catalogue: 0, tool: 0 };
  const f = fixture(mcp([tool], calls));
  try {
    const view = await f.service.create({ definition: draft() });
    f.service.message(view.id, 'Use the configured lookup tool');
    const capabilities = f.sessions[0]!.options.workflowBuilder!;
    assert.ok(f.sessions[0]!.options.workflowBuilder!.instructions.includes('mcp-tools/<connectionId>/<toolName>.json'));
    const catalogue = JSON.parse(await capabilities.read('mcp-tools.json'));
    assert.deepEqual(catalogue.tools, [{ connectionId: 'configured', connectionName: 'Configured service', identity: 'a'.repeat(64), serverIdentity: 'b'.repeat(64), toolName: 'lookup' }]);
    assert.ok(!JSON.stringify(catalogue).includes('inputSchema'));
    assert.deepEqual(JSON.parse(await capabilities.read('mcp-tools/configured/lookup.json')), tool);
    assert.deepEqual(calls, { catalogue: 1, tool: 1 });
    const mcpStep: WorkflowDefinition = { ...valid(), steps: [{ id: 'lookup', name: 'Lookup', kind: 'mcp', tool, mapping: { kind: 'template', template: { kind: 'object', fields: { q: { kind: 'literal', value: 'hello' } } } } }] };
    await capabilities.write(JSON.stringify(mcpStep));
    assert.equal(f.service.view(view.id).definition.steps[0]!.kind, 'mcp');
    for (const change of [{ serverIdentity: 'c'.repeat(64) }, { toolName: 'fabricated' }]) {
      const tampered = structuredClone(mcpStep);
      Object.assign((tampered.steps[0] as Extract<WorkflowDefinition['steps'][number], {kind:'mcp'}>).tool, change);
      await assert.rejects(capabilities.write(JSON.stringify(tampered)), /exact tools/);
      assert.deepEqual(f.service.view(view.id).definition, mcpStep);
    }
    await f.service.abort(view.id);
    await assert.rejects(capabilities.read('mcp-tools.json'));
    await assert.rejects(capabilities.read('mcp-tools/configured/lookup.json'));
    assert.equal(calls.catalogue, 1);
  } finally { await f.cleanup(); }
});

it('serves mcp-tools/ paths only through the authoring service, never the filesystem', async () => {
  const calls = { catalogue: 0, tool: 0 };
  const f = fixture(mcp([], calls));
  try {
    mkdirSync(join(f.machine, 'mcp-tools', 'configured'), { recursive: true });
    writeFileSync(join(f.machine, 'mcp-tools', 'configured', 'notes.txt'), 'REAL FILE');
    writeFileSync(join(f.machine, 'mcp-tools', 'configured', 'lookup.json'), 'REAL FILE');
    const view = await f.service.create({ definition: draft() });
    f.service.message(view.id, 'Read');
    const capabilities = f.sessions[0]!.options.workflowBuilder!;
    for (const path of ['mcp-tools/configured/notes.txt', 'mcp-tools/configured/lookup.json', 'mcp-tools/../workflow.json', 'mcp-tools/configured/', 'mcp-tools/bad id/lookup.json']) {
      await assert.rejects(capabilities.read(path), error => !String(error).includes('REAL FILE'), path);
    }
    assert.equal(calls.tool, 1);
  } finally { await f.cleanup(); }
});

it('opens stale saved call contracts without silently refreshing mappings or contracts', async () => {
  const oldContract = { inputSchema: { type: 'object' as const, fields: {} }, outputSchema: { type: 'number' as const } };
  const original: WorkflowDefinition = { ...valid(), steps: [{ id: 'call', name: 'Call', kind: 'workflow', workflowId: 'child', contract: oldContract, mapping: { kind: 'object', fields: {} } }] };
  const current = { ...oldContract, outputSchema: { type: 'string' as const } };
  const f = fixture({ workflowDefinition: id => id === original.id ? original : undefined, workflowCatalogue: () => ({ workflows: [{ id: 'child', name: 'Child', backend: 'fake', projectId: undefined, contract: current }], errors: [] }) });
  try {
    const view = await f.service.create({ definition: original });
    assert.deepEqual(view.definition, original);
    f.service.message(view.id, 'Refresh Child');
    const capabilities = f.sessions[0]!.options.workflowBuilder!;
    await capabilities.write(JSON.stringify({ ...original, steps: [{ ...original.steps[0], contract: current }] }));
    assert.deepEqual(f.service.view(view.id).definition.steps[0]!.mapping, original.steps[0]!.mapping);
    assert.deepEqual((f.service.view(view.id).definition.steps[0] as Extract<WorkflowDefinition['steps'][number], { kind: 'workflow' }>).contract, current);
  } finally { await f.cleanup(); }
});

it('hydrates compact Workflow calls from host contracts and rejects fabricated contracts', async () => {
  const contract = { inputSchema: { type: 'object' as const, fields: {} }, outputSchema: { type: 'number' as const } };
  const entry = { id: 'child', name: 'Child', backend: 'fake', projectId: undefined, contract };
  const f = fixture({ workflowCatalogue: () => ({ workflows: [entry], errors: [] }) });
  try {
    const view = await f.service.create({ definition: { ...draft(), steps: [{ id: 'call', name: 'Call', kind: 'workflow', workflowId: 'unselected', contract: { inputSchema: { type: 'object', fields: {} }, outputSchema: { type: 'object', fields: {} } } }] } });
    f.service.message(view.id, 'Call Child');
    const capabilities = f.sessions[0]!.options.workflowBuilder!;
    assert.deepEqual(JSON.parse(await capabilities.read('workflows.json')).workflows[0].contract, contract);
    const compact = { ...valid(), steps: [{ id: 'call', name: 'Call', kind: 'workflow', workflowId: 'child' }] };
    await capabilities.write(JSON.stringify(compact));
    const accepted = { ...compact, steps: [{ ...compact.steps[0], contract }] };
    assert.deepEqual(f.service.view(view.id).definition, accepted);
    for (const step of [{ ...compact.steps[0], workflowId: 'missing' }, { ...compact.steps[0], contract: { ...contract, outputSchema: { type: 'string' } } }]) {
      await assert.rejects(capabilities.write(JSON.stringify({ ...compact, steps: [step] })), /previous draft preserved/);
      assert.deepEqual(f.service.view(view.id).definition, accepted);
    }
  } finally { await f.cleanup(); }
});

it('resolves compact MCP references to exact host snapshots without accepting altered schemas or identities', async () => {
  const tool = { connectionId: 'configured', connectionName: 'Configured service', identity: 'a'.repeat(64), serverIdentity: 'b'.repeat(64), toolName: 'lookup', inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'Exact description' } }, required: ['q'] }, outputSchema: { type: 'object', properties: { answer: { type: 'string' } } } };
  const { connectionId, identity, serverIdentity, toolName } = tool;
  const reference = { connectionId, identity, serverIdentity, toolName };
  const f = fixture(mcp([tool]));
  try {
    const view = await f.service.create({ definition: draft() });
    f.service.message(view.id, 'Use lookup');
    const capabilities = f.sessions[0]!.options.workflowBuilder!;
    const compact = { ...valid(), steps: [{ id: 'lookup', name: 'Lookup', kind: 'mcp', tool: reference }] };
    await capabilities.write(JSON.stringify(compact));
    const accepted = { ...compact, steps: [{ ...compact.steps[0]!, tool }] };
    assert.deepEqual(f.service.view(view.id).definition, accepted);
    assert.deepEqual(JSON.parse(await capabilities.read('workflow.json')), accepted);
    assert.deepEqual(JSON.parse(readFileSync(join(dirname(f.sessions[0]!.options.scope), 'workflow.json'), 'utf8')), accepted);
    for (const changed of [
      { ...reference, connectionId: 'unknown' }, { ...reference, identity: 'c'.repeat(64) },
      { ...reference, serverIdentity: 'c'.repeat(64) }, { ...reference, toolName: 'other' },
      { ...reference, extra: true }, { ...reference, inputSchema: false },
      { ...tool, inputSchema: { ...tool.inputSchema, properties: { q: { type: 'string', description: 'Changed description' } } } },
    ]) {
      await assert.rejects(capabilities.write(JSON.stringify({ ...compact, steps: [{ ...compact.steps[0]!, tool: changed }] })), /previous draft preserved/);
      assert.deepEqual(f.service.view(view.id).definition, accepted);
    }
    await assert.rejects(capabilities.write(JSON.stringify({ ...compact, steps: [{ ...compact.steps[0]!, tool: { ...reference, toolName: 'other' } }] })), /MCP step "lookup".*Unknown MCP tool/);
    await assert.rejects(capabilities.write(JSON.stringify({ ...compact, steps: [{ ...compact.steps[0]!, tool: { ...tool, inputSchema: false } }] })), /MCP step "lookup".*exact tools/);
  } finally { await f.cleanup(); }
  const existing = fixture();
  try {
    const view = await existing.service.create({ definition: { ...valid(), steps: [{ id: 'lookup', name: 'Lookup', kind: 'mcp', tool }] } });
    existing.service.message(view.id, 'Preserve lookup');
    await existing.sessions[0]!.options.workflowBuilder!.write(JSON.stringify({ ...valid(), steps: [{ id: 'lookup', name: 'Lookup', kind: 'mcp', tool: reference }] }));
    assert.deepEqual((existing.service.view(view.id).definition.steps[0] as Extract<WorkflowDefinition['steps'][number], { kind: 'mcp' }>).tool, tool);
  } finally { await existing.cleanup(); }
});

it('compact MCP references prefer the current host snapshot while full original snapshots can be preserved', async () => {
  const original = { connectionId: 'configured', connectionName: 'Configured', identity: 'a'.repeat(64), serverIdentity: 'b'.repeat(64), toolName: 'lookup', inputSchema: { type: 'object', description: 'Old schema' } };
  const current = { ...original, inputSchema: { type: 'object', description: 'Current schema' } };
  const { connectionId, identity, serverIdentity, toolName } = original;
  const f = fixture(mcp([current]));
  try {
    const initial = { ...valid(), steps: [{ id: 'lookup', name: 'Lookup', kind: 'mcp' as const, tool: original }] };
    const view = await f.service.create({ definition: initial });
    f.service.message(view.id, 'Update lookup');
    const capabilities = f.sessions[0]!.options.workflowBuilder!;
    const compact = { ...initial, steps: [{ ...initial.steps[0]!, tool: { connectionId, identity, serverIdentity, toolName } }] };
    await capabilities.write(JSON.stringify(compact));
    assert.deepEqual(f.service.view(view.id).definition, { ...initial, steps: [{ ...initial.steps[0]!, tool: current }] });
    await capabilities.write(JSON.stringify(initial));
    assert.deepEqual(f.service.view(view.id).definition, initial);
  } finally { await f.cleanup(); }
});

it('reports drift of pinned MCP tools and discovers only the connections the definition pinned', async () => {
  const pinned = { connectionId: 'manual', connectionName: 'Manual', identity: 'a'.repeat(64), serverIdentity: 'b'.repeat(64), toolName: 'lookup', inputSchema: { type: 'object', required: ['q'] } };
  const same = { ...pinned, toolName: 'same' };
  const moved = { ...pinned, toolName: 'moved' };
  const gone = { ...pinned, connectionId: 'removed', toolName: 'gone' };
  const live = { ...pinned, serverIdentity: 'c'.repeat(64), inputSchema: { type: 'object', required: ['q', 'team'] } };
  const base = mcp([live, same, { ...moved, identity: 'd'.repeat(64) }]);
  const seen: Array<readonly string[]> = [];
  const f = fixture({
    mcpCatalogue: (scope, projectId, scopeIdentity, connections) => { seen.push(connections); return base.mcpCatalogue!(scope, projectId, scopeIdentity, connections); },
    mcpTool: (scope, projectId, scopeIdentity, connectionId, toolName, connections) => { seen.push(connections); return base.mcpTool!(scope, projectId, scopeIdentity, connectionId, toolName, connections); },
  });
  try {
    const step = (tool: McpToolSnapshot) => ({ id: tool.toolName, name: tool.toolName, kind: 'mcp' as const, tool });
    const initial = { ...valid(), steps: [pinned, same, moved, gone].map(step) };
    const view = await f.service.create({ definition: initial });
    f.service.message(view.id, 'Scheduled launch failed: MCP tool or schema changed');
    const capabilities = f.sessions[0]!.options.workflowBuilder!;
    assert.ok(capabilities.instructions.includes('mcp-drift.json'));
    const report = (toolName: string, connectionId = 'manual') => ({ stepId: toolName, stepName: toolName, connectionId, toolName });
    assert.deepEqual(JSON.parse(await capabilities.read('mcp-drift.json')), { steps: [
      { ...report('lookup'), status: 'drifted', detail: 'lookup differs at inputSchema.required.1' },
      { ...report('same'), status: 'current' },
      { ...report('moved'), status: 'drifted', detail: 'MCP Connection configuration changed' },
      { ...report('gone', 'removed'), status: 'unavailable', detail: 'Unknown MCP tool' },
    ] });
    await capabilities.read('mcp-tools.json');
    assert.ok(seen.length === 5 && seen.every(connections => isDeepStrictEqual(connections, ['manual', 'removed'])));
    const { connectionId, identity, serverIdentity, toolName } = live;
    await capabilities.write(JSON.stringify({ ...initial, steps: [{ ...initial.steps[0]!, tool: { connectionId, identity, serverIdentity, toolName } }, ...initial.steps.slice(1)] }));
    assert.deepEqual((f.service.view(view.id).definition.steps[0] as Extract<WorkflowDefinition['steps'][number], { kind: 'mcp' }>).tool, live);
    assert.equal(JSON.parse(await capabilities.read('mcp-drift.json')).steps[0].status, 'current');
  } finally { await f.cleanup(); }
});

it('bounds expanded MCP bytes, nodes and step count as well as compact authoring input', async () => {
  for (const { inputSchema, count } of [
    { inputSchema: { type: 'object', description: 'x'.repeat(2000) }, count: 150 },
    { inputSchema: { type: 'object', properties: { key: { type: 'string', enum: Array.from({ length: 150 }, (_, index) => String(index)) } } }, count: 150 },
    { inputSchema: { type: 'object' }, count: 201 },
  ]) {
    const tool = { connectionId: 'configured', connectionName: 'Configured', identity: 'a'.repeat(64), serverIdentity: 'b'.repeat(64), toolName: 'lookup', inputSchema };
    const { connectionId, identity, serverIdentity, toolName } = tool;
    const f = fixture(mcp([tool]));
    try {
      const view = await f.service.create({ definition: valid() });
      f.service.message(view.id, 'Build');
      const capabilities = f.sessions[0]!.options.workflowBuilder!;
      await capabilities.read('mcp-tools.json');
      const compact = { ...valid(), steps: Array.from({ length: count }, (_, index) => ({ id: `lookup-${index}`, name: `Lookup ${index}`, kind: 'mcp', tool: { connectionId, identity, serverIdentity, toolName } })) };
      assert.ok(Buffer.byteLength(JSON.stringify(compact)) < 256_000);
      const expanded = { ...compact, steps: compact.steps.map(step => ({ ...step, tool })) };
      assert.equal(Buffer.byteLength(JSON.stringify(expanded)) > 256_000, inputSchema.description !== undefined);
      await assert.rejects(capabilities.write(JSON.stringify(compact)), /previous draft preserved/);
      assert.deepEqual(f.service.view(view.id).definition, valid());
    } finally { await f.cleanup(); }
  }
});

it('rejects late catalogue delivery and wrong authoring Scope without admitting MCP snapshots', async () => {
  let resolve!: (value: import('../src/protocol/workflow-mcp-authoring.ts').WorkflowMcpCatalogue) => void;
  const pending = new Promise<import('../src/protocol/workflow-mcp-authoring.ts').WorkflowMcpCatalogue>(done => { resolve = done; });
  const f = fixture({ mcpCatalogue: async () => pending });
  try {
    const view = await f.service.create({ definition: draft() });
    f.service.message(view.id, 'Discover tools');
    const read = f.sessions[0]!.options.workflowBuilder!.read('mcp-tools.json');
    const rejected = assert.rejects(read);
    await f.service.abort(view.id);
    resolve({ scope: f.machine, scopeIdentity: '', connections: [], tools: [], errors: [] });
    await rejected;
  } finally { await f.cleanup(); }
  const wrong = fixture({ mcpCatalogue: async () => ({ scope: '/wrong-scope', scopeIdentity: '', connections: [], tools: [], errors: [] }) });
  try {
    const view = await wrong.service.create({ definition: draft() }); wrong.service.message(view.id, 'Discover');
    await assert.rejects(wrong.sessions[0]!.options.workflowBuilder!.read('mcp-tools.json'), /Scope changed/);
  } finally { await wrong.cleanup(); }
});

it('rejects MCP catalogue access before discovery and after delivery if the pinned directory is replaced', async () => {
  for (const stage of ['before', 'during'] as const) {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const f = fixture({ mcpCatalogue: async (scope, _projectId, scopeIdentity) => { calls++; await gate; return { scope, scopeIdentity, connections: [], tools: [], errors: [] }; } });
    try {
      const view = await f.service.create({ definition: draft() });
      f.service.message(view.id, 'Discover');
      const replace = () => { renameSync(f.machine, f.machine + '-old'); mkdirSync(f.machine); };
      if (stage === 'before') replace();
      const read = f.sessions[0]!.options.workflowBuilder!.read('mcp-tools.json');
      const rejected = assert.rejects(read);
      if (stage === 'during') { await wait(() => calls === 1); replace(); }
      release(); await rejected;
      assert.equal(calls, stage === 'before' ? 0 : 1);
    } finally { release(); await f.cleanup(); }
  }
});

it('rejects a catalogue from a temporary replacement directory even after the original Scope is restored', async () => {
  const f = fixture({ mcpCatalogue: async (scope, _projectId, scopeIdentity) => {
    renameSync(scope, scope + '-original'); mkdirSync(scope);
    const stat = statSync(scope, { bigint: true });
    const replacementIdentity = `${stat.dev}:${stat.ino}`;
    assert.notEqual(replacementIdentity, scopeIdentity);
    renameSync(scope, scope + '-replacement'); renameSync(scope + '-original', scope);
    return { scope, scopeIdentity: replacementIdentity, connections: [], tools: [], errors: [] };
  } });
  try {
    const view = await f.service.create({ definition: draft() });
    f.service.message(view.id, 'Discover');
    await assert.rejects(f.sessions[0]!.options.workflowBuilder!.read('mcp-tools.json'), /Scope changed/);
  } finally { await f.cleanup(); }
});

it('bounds message storage, turn failures, startup timeout, total builders and late startup disposal', async () => {
  const f = fixture({ limits: { maxBuilders: 1, startupMs: 60, turnMs: 25, disposeMs: 20 } });
  try {
    const view = await f.service.create({ definition: draft() });
    await assert.rejects(f.service.create({ definition: draft() }), /Too many/);
    assert.throws(() => f.service.message(view.id, 'x'.repeat(32_001)));
    const first = f.sessions[0]!;
    f.service.message(view.id, 'hi');
    for (let i = 0; i < 120; i++) first.options.emit({ type: 'message', id: String(i), text: 'x'.repeat(40_000), final: true });
    const messages = f.service.view(view.id).messages;
    assert.ok(messages.length <= 100); assert.ok(messages.reduce((size, message) => size + Buffer.byteLength(message.text), 0) <= 256_000);
    await wait(() => f.service.view(view.id).status === 'error');
    assert.equal(f.service.view(view.id).error, 'Workflow builder turn failed');
    await f.service.close(view.id);
    let release!: () => void;
    f.delayCreate(new Promise<void>(resolve => { release = resolve; }));
    await assert.rejects(f.service.create({ definition: draft() }), /could not start/);
    assert.ok(f.service.hasActiveWork());
    assert.equal(f.starts.at(-1)!.signal!.aborted, true);
    assert.ok(existsSync(f.starts.at(-1)!.scope));
    await assert.rejects(f.service.create({ definition: draft() }), /Too many/);
    release();
    await wait(() => f.sessions.length === 2 && f.sessions[1]!.disposed === 1 && !f.service.hasActiveWork());
    assert.ok(!f.service.hasActiveWork());
  } finally { await f.cleanup(); }
});

it('expires idle builders, shuts down active editors, and sanitises background prompt failures', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000 });
  const f = fixture({ limits: { idleMs: 25, lifetimeMs: 120, disposeMs: 20 } });
  try {
    const view = await f.service.create({ definition: draft() });
    t.mock.timers.tick(25);
    await wait(() => f.sessions[0]!.disposed === 1);
    assert.throws(() => f.service.view(view.id), /not found/);
    const active = await f.service.create({ definition: draft() });
    f.rejectPrompt(); f.service.message(active.id, 'fail');
    await wait(() => f.service.view(active.id).status === 'error');
    assert.ok(!JSON.stringify(f.service.view(active.id)).includes('private-credential'));
    await f.service.shutdown();
    assert.ok(!f.service.hasActiveWork());
    await assert.rejects(f.service.create({ definition: draft() }), /unavailable/);
  } finally { await f.cleanup(); }
});

it('expires running builders at their absolute lifetime and shutdown waits for concurrent disposal', async () => {
  const f = fixture({ limits: { lifetimeMs: 200, idleMs: 5_000, disposeMs: 100 } });
  try {
    const expiring = await f.service.create({ definition: draft() });
    f.service.message(expiring.id, 'Running forever');
    await wait(() => f.sessions[0]!.disposed === 1);
    assert.throws(() => f.service.view(expiring.id), /not found/);
    const active = await f.service.create({ definition: draft() });
    f.service.message(active.id, 'Active');
    let release!: () => void;
    f.sessions[1]!.session.abort = () => new Promise<void>(resolve => { release = resolve; });
    const closing = f.service.close(active.id);
    assert.equal(f.service.close(active.id), closing);
    let stopped = false;
    const shutdown = f.service.shutdown().then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!stopped); assert.ok(f.service.hasActiveWork());
    release(); await closing; await shutdown;
    assert.equal(f.sessions[1]!.disposed, 1);
    assert.ok(!f.service.hasActiveWork());
  } finally { await f.cleanup(); }
});

it('accepts bounded incomplete authoring drafts but requires valid graphs on writes', async () => {
  const f = fixture();
  try {
    const incomplete: WorkflowDefinition = { ...draft(), name: '', steps: [{
      id: 'agent', name: '', kind: 'agent', instructions: '', model: '', effort: 'off',
      mapping: { kind: 'reference', reference: { source: 'step', stepId: 'missing', path: [] } },
      outputSchema: { type: 'string' },
    }], edges: [{ id: 'broken', from: 'missing', to: 'agent', outcome: 'success' }] };
    const view = await f.service.create({ definition: incomplete });
    assert.deepEqual(view.definition, incomplete);
    f.service.message(view.id, 'Repair the graph');
    const tools = f.sessions[0]!.options.workflowBuilder!;
    await assert.rejects(tools.write(JSON.stringify(incomplete)), /previous draft preserved/);
    await tools.write(JSON.stringify(valid()));
    assert.deepEqual(f.service.view(view.id).definition, valid());
    await assert.rejects(f.service.create({ definition: { ...draft(), unexpected: true } as WorkflowDefinition }));
  } finally { await f.cleanup(); }
});

it('keeps startup state until late disposal and shutdown waits for startup cancellation', async () => {
  const f = fixture({ limits: { startupMs: 1000, disposeMs: 20 } });
  let release!: () => void;
  let releaseDispose!: () => void;
  try {
    f.delayCreate(new Promise<void>(resolve => { release = resolve; }));
    f.delayDispose(new Promise<void>(resolve => { releaseDispose = resolve; }));
    const creating = f.service.create({ definition: draft() }).catch(error => error);
    await wait(() => f.starts.length === 1);
    const scope = f.starts[0]!.scope;
    let stopped = false;
    const shutdown = f.service.shutdown().then(() => { stopped = true; });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(stopped, false);
    assert.equal(f.starts[0]!.signal!.aborted, true);
    assert.ok(existsSync(scope));
    assert.ok(f.service.hasActiveWork());
    release();
    await wait(() => f.sessions[0]?.disposed === 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(stopped, false);
    assert.ok(existsSync(scope));
    assert.ok(f.service.hasActiveWork());
    releaseDispose();
    await shutdown;
    assert.ok(await creating instanceof Error);
    assert.equal(f.sessions[0]!.disposed, 1);
    assert.ok(!existsSync(scope));
    assert.ok(!f.service.hasActiveWork());
  } finally { release?.(); releaseDispose?.(); await f.cleanup(); }
});

it('records retiring final Spend while rejecting cancelled tools/messages and later meters', async () => {
  const f = fixture();
  try {
    const view = await f.service.create({ definition: draft() });
    const first = f.sessions[0]!;
    f.service.message(view.id, 'Build');
    first.options.emit({ type: 'context_usage', used: 1, window: 100, spend: { tokens: 10, cached: 0, costUSD: 0.1, models: [] } });
    first.session.abort = async () => {
      first.options.emit({ type: 'context_usage', used: 50, window: 200, spend: { tokens: 20, cached: 0, costUSD: 0.2, models: [] } });
      first.options.emit({ type: 'message', id: 'cancelled', text: 'Do not render', final: true });
      await assert.rejects(first.options.workflowBuilder!.read('workflow.json'));
    };
    await f.service.abort(view.id);
    assert.equal(f.service.view(view.id).spend!.costUSD, 0.2);
    assert.deepEqual(f.service.view(view.id).contextUsage, { used: 1, window: 100 });
    assert.ok(!f.service.view(view.id).messages.some(message => message.id === 'cancelled'));
    first.options.emit({ type: 'context_usage', used: 1, window: 100, spend: { tokens: 99, cached: 0, costUSD: 0.99, models: [] } });
    assert.equal(f.service.view(view.id).spend!.costUSD, 0.2);
    f.service.message(view.id, 'Continue');
    await wait(() => f.sessions.length === 2);
    assert.equal(f.sessions[1]!.options.priorSpend!.costUSD, 0.2);
  } finally { await f.cleanup(); }
});

it('owns an interrupted host draft write even after the Backend Session has stopped', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture({ mcpTool: async () => { await gate; throw new Error('Unknown MCP tool'); } });
  try {
    const view = await f.service.create({ definition: draft() });
    const session = f.sessions[0]!;
    f.service.message(view.id, 'Build');
    const reference = { connectionId: 'configured', identity: 'a'.repeat(64), serverIdentity: 'b'.repeat(64), toolName: 'lookup' };
    const writing = assert.rejects(session.options.workflowBuilder!.write(JSON.stringify({ ...valid(), steps: [{ id: 'lookup', name: 'Lookup', kind: 'mcp', tool: reference }] })), /previous draft preserved/);
    const stopped = await f.service.abort(view.id);
    assert.equal(stopped.stopping, true);
    assert.ok(f.service.hasActiveWork());
    assert.ok(existsSync(session.options.scope));
    assert.throws(() => f.service.message(view.id, 'Too soon'), /busy/);
    release();
    await Promise.all([writing, f.service.close(view.id)]);
    assert.ok(!existsSync(session.options.scope));
    assert.ok(!f.service.hasActiveWork());
  } finally { await f.cleanup(); }
});

it('bounds the abort response without abandoning slow disposal, private state or final meters', async () => {
  const f = fixture({ limits: { disposeMs: 10, maxBuilders: 1 } });
  let release = () => {};
  let releaseClose = () => {};
  try {
    const view = await f.service.create({ definition: draft() });
    const first = f.sessions[0]!;
    const original = first.session.dispose;
    first.session.dispose = () => new Promise<void>(resolve => {
      release = () => {
        release = () => {};
        first.options.emit({ type: 'context_usage', used: 1, window: 100, spend: { tokens: 40, cached: 0, costUSD: 0.4, models: [] } });
        void original().then(resolve);
      };
    });
    f.service.message(view.id, 'Build');
    const stopped = await f.service.abort(view.id);
    assert.equal(stopped.stopping, true);
    assert.ok(f.service.hasActiveWork());
    assert.ok(existsSync(first.options.scope));
    assert.throws(() => f.service.message(view.id, 'Too soon'), /busy/);
    await assert.rejects(f.service.create({ definition: draft() }), /Too many/);
    first.options.emit({ type: 'context_usage', used: 1, window: 100, spend: { tokens: 30, cached: 0, costUSD: 0.3, models: [] } });
    assert.equal(f.service.view(view.id).spend!.costUSD, 0.3);
    release();
    await wait(() => !f.service.view(view.id).stopping);
    assert.equal(f.service.view(view.id).spend!.costUSD, 0.4);
    f.service.message(view.id, 'Continue');
    await wait(() => f.sessions.length === 2);
    const second = f.sessions[1]!;
    assert.equal(second.options.priorSpend!.costUSD, 0.4);
    second.session.dispose = () => new Promise<void>(resolve => { releaseClose = resolve; });
    let closed = false;
    const closing = f.service.close(view.id).then(() => { closed = true; });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(closed, false);
    assert.ok(existsSync(second.options.scope));
    assert.ok(f.service.hasActiveWork());
    await assert.rejects(f.service.create({ definition: draft() }), /Too many/);
    const shutdown = f.service.shutdown();
    releaseClose();
    await Promise.all([closing, shutdown]);
    assert.ok(!existsSync(second.options.scope));
    assert.ok(!f.service.hasActiveWork());
  } finally { release(); releaseClose(); await f.cleanup(); }
});

it('mounts authoring discovery behind authentication and Origin checks without an Agent Session', async () => {
  let calls = 0;
  const authoring: import('../src/protocol/workflow-mcp-authoring.ts').WorkflowMcpAuthoring = {
    connections: () => { calls++; return { scope: '/authoring', connections: [] }; },
    discover: async () => { calls++; return { tools: [], errors: [] }; },
    catalogue: async () => ({ scope: '/authoring', scopeIdentity: '', connections: [], tools: [], errors: [] }),
    tool: async () => { throw new Error('Unused'); },
    hasActiveWork: () => false, shutdown: async () => {},
  };
  const running = await serve({ host: new SessionHost(), token: 'test', assets: {}, workflowMcpAuthoring: authoring });
  try {
    const url = running.url + '/api/workflow-mcp';
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer test', origin: 'http://evil.test' } })).status, 403);
    assert.equal(calls, 0);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer test' } })).status, 200);
    assert.equal((await fetch(url + '/configured?refresh=1', { headers: { authorization: 'Bearer test' } })).status, 200);
    assert.equal(calls, 2);
  } finally { await running.close(); }
});

it('lists live builders with their start definition, and Apply makes the draft the new start state', async () => {
  const f = fixture();
  try {
    assert.deepEqual(f.service.list(), []);
    const view = await f.service.create({ definition: valid() });
    const other = await f.service.create({ definition: { ...valid(), id: 'other' } });
    assert.deepEqual(f.service.list(), [view, other].map(({ id, definition }) => ({ id, status: 'idle', original: definition, modelId: 'model', effort: 'low' })));
    f.service.message(view.id, 'Rename it');
    const renamed = { ...valid(), name: 'Renamed' };
    await f.sessions[0]!.options.workflowBuilder!.write(JSON.stringify(renamed));
    assert.equal(f.service.list()[0]!.status, 'running');
    assert.throws(() => f.service.apply(view.id), /busy/);
    await f.service.abort(view.id);
    assert.deepEqual(f.service.list()[0]!.original, view.definition);
    assert.deepEqual(f.service.apply(view.id).definition, renamed);
    assert.deepEqual(f.service.list()[0]!.original, renamed);
    await f.service.close(other.id);
    assert.deepEqual(f.service.list().map(builder => builder.id), [view.id]);
  } finally { await f.cleanup(); }
});

it('routes use bounded bodies, safe errors and method checks behind an authentication gate', async () => {
  const f = fixture();
  const running = await serve({ host: new SessionHost(), token: 'test', assets: {}, workflowBuilders: f.service });
  const url = running.url + '/api/workflow-builders';
  const request = (path = '', method = 'GET', body?: unknown) => fetch(url + path, { method, headers: { authorization: 'Bearer test' }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer test', origin: 'http://evil.test' } })).status, 403);
    assert.deepEqual(await (await request()).json(), { builders: [] });
    assert.equal((await request('', 'PUT', {})).status, 405);
    assert.equal((await request('', 'POST', '{raw-secret')).status, 400);
    assert.equal((await request('', 'POST', 'x'.repeat(300_001))).status, 413);
    assert.equal((await request('', 'POST', { definition: valid(), extra: 1 })).status, 400);
    const response = await request('', 'POST', { definition: draft() }); assert.equal(response.status, 200);
    const view = await response.json() as { id: string };
    assert.equal((await request('/' + view.id)).status, 200);
    assert.deepEqual((await (await request()).json() as { builders: { id: string }[] }).builders.map(builder => builder.id), [view.id]);
    assert.equal((await request('/missing')).status, 404);
    assert.equal((await request('/' + view.id + '/messages', 'POST', { text: 'Build it' })).status, 200);
    assert.equal((await request('/' + view.id + '/messages', 'POST', { text: 'Again' })).status, 409);
    assert.equal((await request('/' + view.id + '/apply', 'POST', {})).status, 409);
    assert.equal((await request('/' + view.id + '/abort', 'POST', { unexpected: 'raw-secret' })).status, 400);
    assert.equal((await request('/' + view.id + '/abort', 'POST', {})).status, 200);
    assert.equal((await request('/' + view.id + '/apply', 'POST', { unexpected: 1 })).status, 400);
    assert.equal((await request('/' + view.id + '/apply', 'POST', {})).status, 200);
    assert.equal((await request('/' + view.id, 'DELETE')).status, 200);
    assert.equal((await request('/' + view.id)).status, 404);
    assert.equal((await request('/bad%2Fid')).status, 400);
    assert.equal((await request('/' + view.id, 'PUT', {})).status, 405);
  } finally { await running.close(); await f.cleanup(); }
});
