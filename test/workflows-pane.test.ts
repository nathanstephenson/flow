import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { validateDefinition } from '../src/workflows/graph.ts';
import { parseValue } from '../src/workflows/schema.ts';
import { invocationTrail } from '../web/src/presentation/workflow-calls.ts';
import type { WorkflowDefinition } from '../src/protocol/workflows.ts';

type Element = { type: string | ((props: any) => Element); key?: string | null; props: Record<string, any> };
const definition: WorkflowDefinition = { version: 1, id: 'sample', name: 'Sample', backend: 'fake', inputSchema: { type: 'object', fields: {} }, steps: [{ id: 'join', name: 'Join', kind: 'join' }], edges: [] };

function pane(status: string) {
  const session = { id: 'session', backend: 'fake', status };
  const history: { data: { occupied: boolean; executions: any[] } } = { data: { occupied: false, executions: [] } };
  const workflow = structuredClone(definition);
  const detail: { data?: any } = {};
  const nestedDetail: { data?: any } = {};
  const calls: unknown[] = [];
  const paneStates: any[] = [];
  let states = paneStates;
  let inspectorStates: any[] = [];
  let inspectorKey: string | null | undefined;
  let index = 0;
  const resources: (string | undefined)[] = [];
  const selection: { id?: string | undefined } = {};
  const require = createRequire(import.meta.url);
  function load(file: string): any {
    const module = { exports: {} };
    const code = transformSync(readFileSync(new URL(`../web/src/components/${file}`, import.meta.url), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code;
    runInNewContext(code, { module, exports: module.exports, require: (name: string) => {
      if (name === 'react') return {
        useState: (initial: any) => { const store = states; const slot = index++; if (!(slot in store)) store[slot] = typeof initial === 'function' ? initial() : initial; return [store[slot], (value: any) => { store[slot] = typeof value === 'function' ? value(store[slot]) : value; }]; },
        useEffect: () => {},
        useRef: (current: unknown) => ({ current }),
      };
      if (name === 'react/jsx-runtime') return require(name);
      if (name === '../agent-sessions.tsx') return { useAgentSessions: () => ({ sessions: [session] }) };
      if (name === './workflow-api.ts') return {
        useWorkflowResource: (path: string | undefined) => { resources.push(path); return path === '/api/workflows' ? { data: { workflows: [workflow] } } : path === '/api/sessions/session/workflows' ? history : path?.endsWith('/execution') ? detail : path?.includes('/execution?invocationId=') ? nestedDetail : {}; },
        workflowApi: async (...args: unknown[]) => { calls.push(args); return args[0] === '/api/sessions/session/workflows' ? { execution: { id: 'started' } } : {}; },
      };
      if (name === '../../../src/client/relative-time.ts') return { relativeTime: () => '1m' };
      if (name === '../lib/use-now.ts') return { useNow: () => 0 };
      if (name === '../lib/utils.ts') return { cn: (...names: unknown[]) => names.filter(Boolean).join(' ') };
      if (name === '../../../src/workflows/graph.ts') return { validateDefinition };
      if (name === '../../../src/workflows/schema.ts') return { parseValue };
      if (name === '../presentation/workflows.ts') return { workflowIssue: (error: Error) => error.message };
      if (name === '../presentation/workflow-execution.ts') return { attemptDuration: () => '1s' };
      if (name === '../presentation/workflow-calls.ts') return { invocationTrail };
      if (name === '../workflow-launch.ts') return {
        retainedWorkflowLaunch: () => undefined,
        clearRetainedWorkflowLaunch: () => {},
      };
      if (name === './workflow-editors.tsx') return { initialValue: () => ({}), ValueEditor: 'ValueEditor' };
      if (name === './workflow-execution-inspector.tsx') return { WorkflowExecutionInspector: Inspector };
      return new Proxy({}, { get: (_target, key) => key });
    } });
    return module.exports;
  }
  const { WorkflowExecutionInspector: Inspector } = load('workflow-execution-inspector.tsx');
  const { default: WorkflowsPane } = load('workflows-pane.tsx');
  const expand = (node: any): any => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object' || !node.props) return node;
    if (node.type === Inspector) {
      if (node.key !== inspectorKey) { inspectorStates = []; inspectorKey = node.key; }
      states = inspectorStates;
      index = 0;
      return { ...node, props: { ...node.props, children: Inspector(node.props) } };
    }
    return { ...node, props: { ...node.props, children: expand(node.props.children) } };
  };
  const render = (props: Record<string, unknown> = {}) => { states = paneStates; index = 0; return expand(WorkflowsPane({ sessionId: 'session', executionId: selection.id, onSelect: (id?: string) => { selection.id = id; }, ...props })); };
  const button = (label: string) => find(render(), 'Button', node => node.props.children === label || node.props['aria-label'] === label);
  const select = () => find(render(), 'Select', node => !!node.props.onValueChange).props.onValueChange('sample');
  const open = (id: string) => find(find(render(), 'li', node => node.key === id), 'button').props.onClick();
  return { session, history, workflow, detail, nestedDetail, calls, resources, selection, Inspector, render, button, select, open };
}

function find(element: any, type: Element['type'], matches: (element: Element) => boolean = () => true): Element {
  if (element?.type === type && matches(element)) return element;
  for (const child of [element?.props?.children].flat(Infinity)) {
    if (!child || typeof child !== 'object') continue;
    try { return find(child, type, matches); } catch {}
  }
  throw new Error(`Missing ${type}`);
}

for (const status of ['running', 'awaiting']) it(`allows workflow launch while the parent is ${status} with a free slot`, async () => {
  const p = pane(status);
  assert.equal(p.button('New workflow').props.disabled, false);
  p.button('New workflow').props.onClick();
  p.select();
  assert.equal(p.button('Start workflow').props.disabled, false);
  p.button('Start workflow').props.onClick();
  assert.equal(p.button('Start workflow').props.disabled, true);
  await Promise.resolve();
  assert.equal(JSON.stringify(p.calls), JSON.stringify([['/api/sessions/session/workflows', 'POST', { workflowId: 'sample', input: {} }]]));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.selection.id, 'started', 'a started Workflow Execution opens');
});

it('keeps occupied-slot, Ended, input and Backend Adapter guards', () => {
  const p = pane('idle');
  p.history.data.occupied = true;
  assert.equal(p.button('New workflow').props.disabled, true);
  p.history.data.occupied = false;
  p.button('New workflow').props.onClick();
  p.select();
  p.session.status = 'ended';
  assert.equal(p.button('New workflow').props.disabled, true);
  assert.equal(p.button('Start workflow').props.disabled, true);
  p.session.status = 'running';
  p.session.backend = 'other';
  assert.equal(p.button('Start workflow').props.disabled, true);
  p.session.backend = 'fake';
  p.workflow.inputSchema = { type: 'object', fields: { required: { schema: { type: 'string' }, required: true } } };
  assert.equal(p.button('Start workflow').props.disabled, true);
  p.workflow.inputSchema = definition.inputSchema;
  assert.equal(p.button('Start workflow').props.disabled, false);
  p.history.data.occupied = true;
  assert.equal(p.button('New workflow').props.disabled, true);
  assert.throws(() => p.button('Start workflow'), /Missing Button/);
  assert.equal(p.calls.length, 0);
});

it('passes the selected execution and navigation props to the canonical inspector', () => {
  const p = pane('idle');
  p.history.data.executions = [{ id: 'execution', name: 'Sample', status: 'completed', startedAt: 1 }];
  p.detail.data = { execution: { id: 'execution', sessionId: 'session', definition, input: {}, startedAt: 1, status: 'completed', steps: {} }, enquiries: [], permissions: [], stepSpend: {}, historyComplete: true };
  let backs = 0;
  let selected = '';
  const mobileNavigation = { stepId: '', onSelect: (id: string) => { selected = id; }, onBack: () => { backs++; } };
  p.open('execution');
  assert.equal(p.selection.id, 'execution');
  const inspector = find(p.render({ placement: 'bottom', mobileNavigation }), p.Inspector);
  assert.equal(inspector.key, 'session/execution');
  assert.equal(inspector.props.view, p.detail.data);
  assert.equal(inspector.props.detailBase, '/api/sessions/session/workflows/execution');
  assert.equal(inspector.props.transcriptBase, '/api/sessions/session/workflows/execution');
  assert.equal(inspector.props.placement, 'bottom');
  assert.equal(inspector.props.mobileNavigation, mobileNavigation);
  find(inspector, 'WorkflowGraph').props.onSelect('join');
  assert.equal(selected, 'join');
  mobileNavigation.stepId = selected;
  find(p.render({ mobileNavigation }), 'Button', node => [node.props.children].flat(Infinity).includes('Back to flow')).props.onClick();
  assert.equal(backs, 1);
});

it('lists Workflow Executions with status, and drills into one and back', () => {
  const p = pane('running');
  assert.match(JSON.stringify(p.render()), /No executions/);
  p.history.data.executions = [
    { id: 'old', name: 'Old', status: 'completed', startedAt: 1 },
    { id: 'execution', name: 'Live', status: 'running', startedAt: 2, awaitingInput: true, testStepId: 'join' },
  ];
  const list = p.render();
  assert.deepEqual(JSON.stringify(list).match(/"key":"(old|execution)"/g), ['"key":"execution"', '"key":"old"'], 'newest first');
  const icons = [find(list, 'li', node => node.key === 'execution'), find(list, 'li', node => node.key === 'old')].map(row => find(row, 'button').props.children[0].props);
  assert.deepEqual(icons.map(({ status, awaitingInput }) => [status, awaitingInput]), [['running', true], ['completed', undefined]]);
  assert.match(JSON.stringify(find(list, 'Badge')), /step test/);
  p.button('Cancel execution').props.onClick();
  assert.deepEqual(p.calls[0], ['/api/sessions/session/workflows/execution/cancel', 'POST', undefined]);
  assert.equal(p.selection.id, undefined, 'cancel from the list stays on the list');

  p.open('execution');
  p.detail.data = { execution: { id: 'execution', sessionId: 'session', definition, input: {}, startedAt: 2, status: 'running', steps: {} }, enquiries: [{}], permissions: [], stepSpend: {}, historyComplete: true };
  const detail = p.render();
  assert.match(JSON.stringify(find(detail, 'section', node => node.props['aria-label'] === 'Workflow input actions')), /Queued behind the parent/);
  find(detail, 'Button', node => [node.props.children].flat(Infinity).includes('Executions')).props.onClick();
  assert.equal(p.selection.id, undefined);
});

it('uses shared lifecycle-preserving tabs for execution overview, graph and step navigation', () => {
  const p = pane('idle');
  const execution = {
    id: 'execution',
    definition: structuredClone(definition),
    input: {},
    startedAt: 1,
    status: 'completed',
    steps: {
      join: {
        status: 'completed',
        attempts: [{ number: 1, action: 'run', startedAt: 1, finishedAt: 2, input: {}, output: {} }],
      },
    },
    result: { ok: true },
  };
  p.history.data.executions = [{ id: 'execution', name: 'Sample', status: 'completed', startedAt: 1 }];
  p.detail.data = { execution, enquiries: [], permissions: [], stepSpend: {}, historyComplete: true };
  p.open('execution');

  const overview = p.render();
  const tabs = find(overview, 'Tabs');
  assert.equal(tabs.props.value, 'Overview');
  assert.equal(find(overview, 'TabsList').props['aria-label'], 'Workflow execution view');
  assert.equal(find(overview, 'TabsTrigger', node => node.props.value === 'Overview').props.children, 'Overview');
  assert.equal(find(overview, 'TabsTrigger', node => node.props.value === 'Flow').props.children, 'Flow');
  assert.equal(find(overview, 'TabsContent', node => node.props.value === 'Overview').props.keepMounted, undefined);
  assert.equal(find(overview, 'TabsContent', node => node.props.value === 'Flow').props.keepMounted, true);
  assert.match(JSON.stringify(find(overview, 'TabsContent', node => node.props.value === 'Overview')), /Original launch snapshot/);
  assert.match(JSON.stringify(find(overview, 'TabsContent', node => node.props.value === 'Overview')), /Result/);

  tabs.props.onValueChange('Flow');
  const flow = p.render();
  assert.equal(find(flow, 'Tabs').props.value, 'Flow');
  const rightGraph = find(flow, 'WorkflowGraph');
  assert.equal(rightGraph.props.orientation, 'vertical');
  assert.equal(rightGraph.key, 'execution//right');
  const bottomGraph = find(p.render({ placement: 'bottom' }), 'WorkflowGraph');
  assert.equal(bottomGraph.props.orientation, 'horizontal');
  assert.equal(bottomGraph.key, 'execution//bottom');
  find(flow, 'WorkflowGraph').props.onSelect('join');
  const step = p.render();
  assert.equal(find(step, 'Tabs').props.value, 'Flow');
  assert.equal(find(step, 'WorkflowGraph').key, rightGraph.key);
  assert.equal(find(step, 'WorkflowGraph').props.selectedStepId, 'join');
  assert.ok(find(step, 'Select', node => node.props.value === 1));
  find(step, 'Tabs').props.onValueChange('Overview');
  const revisitedOverview = p.render();
  assert.equal(find(revisitedOverview, 'Tabs').props.value, 'Overview');
  assert.equal(find(revisitedOverview, 'WorkflowGraph').key, rightGraph.key);
  find(revisitedOverview, 'Tabs').props.onValueChange('Flow');
  const revisitedFlow = p.render();
  assert.equal(find(revisitedFlow, 'Tabs').props.value, 'Flow');
  assert.equal(find(revisitedFlow, 'WorkflowGraph').props.selectedStepId, 'join');
  find(revisitedFlow, 'Button', node => [node.props.children].flat(Infinity).includes('Back to flow')).props.onClick();
  const returnedGraph = find(p.render(), 'WorkflowGraph');
  assert.equal(returnedGraph.key, rightGraph.key);
  assert.equal(returnedGraph.props.selectedStepId, '');
});

it('changes graph identity for an invocation and restores it at root while keeping routes rooted', async () => {
  const p = pane('idle');
  const child = { id: 'execution', definition: structuredClone(definition), input: {}, startedAt: 1, finishedAt: 2, status: 'completed', steps: { join: { status: 'completed', attempts: [{ number: 1, action: 'run', startedAt: 1, finishedAt: 2, input: {}, output: {} }] } }, result: {} };
  const call = { id: 'call', name: 'Call', kind: 'workflow', workflowId: definition.id, contract: { inputSchema: definition.inputSchema, outputSchema: definition.inputSchema } };
  const root = { ...child, id: 'execution', sessionId: 'session', finishedAt: undefined, status: 'running', definition: { ...definition, id: 'parent', name: 'Parent', steps: [call] }, retainedDefinitions: { sample: definition }, invocations: { inner: { ...child, id: 'inner', definitionId: 'sample', callStepId: 'call', callAttempt: 1 } }, steps: { call: { status: 'completed', attempts: [{ number: 1, action: 'run', startedAt: 1, finishedAt: 2, input: {}, output: {} }] } } };
  p.history.data.executions = [{ id: 'execution', name: 'Parent', status: 'running', startedAt: 1 }];
  p.detail.data = { execution: root, enquiries: [], permissions: [], stepSpend: {}, historyComplete: true };
  p.nestedDetail.data = { ...p.detail.data, execution: child };
  p.open('execution');
  const rootGraph = find(p.render(), 'WorkflowGraph');
  rootGraph.props.onSelect('call');
  find(p.render(), 'Button', node => JSON.stringify(node.props.children)?.includes('Open called workflow') === true).props.onClick();
  const nested = p.render();
  const nestedGraph = find(nested, 'WorkflowGraph');
  assert.ok(p.resources.includes('/api/sessions/session/workflows/execution?invocationId=inner'));
  assert.equal(rootGraph.key, 'execution//right');
  assert.equal(nestedGraph.key, 'execution/inner/right');
  assert.equal(nestedGraph.props.execution.id, rootGraph.props.execution.id);
  assert.equal(nestedGraph.props.definition.id, 'sample');
  assert.notEqual(nestedGraph.key, rootGraph.key);
  assert.equal(find(nested, 'Tabs').props.value, 'Flow');
  nestedGraph.props.onSelect('join');
  const transcript = find(p.render(), 'WorkflowTranscript');
  assert.equal(transcript.props.base, '/api/sessions/session/workflows/execution');
  assert.equal(transcript.props.sessionId, 'session');
  assert.equal(transcript.props.invocationId, 'inner');
  const cancel = p.button('Cancel execution');
  assert.equal(cancel.props.disabled, false);
  cancel.props.onClick();
  await Promise.resolve();
  assert.deepEqual(p.calls[0], ['/api/sessions/session/workflows/execution/cancel', 'POST', undefined]);
  p.button('Parent').props.onClick();
  const returned = p.render();
  const returnedGraph = find(returned, 'WorkflowGraph');
  assert.equal(returnedGraph.props.definition.id, 'parent');
  assert.equal(returnedGraph.key, rootGraph.key);
  assert.equal(returnedGraph.props.selectedStepId, '');
  assert.equal(find(returned, 'Tabs').props.value, 'Flow');
});
