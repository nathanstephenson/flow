import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeBackend } from '../src/backend/fake/index.ts';
import type { BackendCreateOptions } from '../src/backend/types.ts';
import { SessionHost } from '../src/daemon/host.ts';
import { sessionToolPage } from '../src/daemon/session-tool-views.ts';

class CaptureBackend extends FakeBackend {
  options: BackendCreateOptions[] = [];
  opening: Promise<void> | undefined;
  override async create(options: BackendCreateOptions) {
    this.options.push(options);
    await this.opening;
    return super.create(options);
  }
}
async function fixture(t: TestContext) {
  const backend = new CaptureBackend();
  const host = new SessionHost();
  host.registerBackend(backend);
  t.after(() => host.shutdown());
  const id = await host.create({ scope: tmpdir(), backend: 'fake', permissionMode: 'ask' });
  return { backend, host, id, tools: backend.options[0]!.sessionTools! };
}

test('Agent Sessions discover and inspect host-wide without Revive or consuming attention', async t => {
  const f = await fixture(t);
  const other = await f.host.create({ scope: tmpdir(), backend: 'fake' });
  await f.host.send(other, 'hello', 'now');
  f.backend.latest.completeTurn();
  await f.host.settle(other);
  const previous = f.host.list();
  const listed = await f.tools.list({ limit: 1 }) as { callerSessionId: string; total: number; nextOffset: number };
  assert.equal(listed.callerSessionId, f.id);
  assert.equal(listed.total, 2);
  assert.equal(listed.nextOffset, 1);
  const inspected = await f.tools.inspect({ sessionId: other }) as { session: { status: string; capabilities?: unknown }; transcript: { entries: unknown[] } };
  assert.equal(inspected.session.status, 'settled');
  assert.equal(inspected.session.capabilities, undefined);
  assert.ok(inspected.transcript.entries.length);
  assert.deepEqual(f.host.list(), previous);
  await assert.rejects(f.tools.inspect({ sessionId: other, limit: 101 }));
  await assert.rejects(f.tools.list({ offset: -1 }));
});

test('Agent messages are attributed, queued while busy, and delivered without interrupting', async t => {
  const f = await fixture(t);
  const other = await f.host.create({ scope: tmpdir(), backend: 'fake' });
  const target = f.backend.latest;
  await f.host.send(other, 'human turn', 'now');
  await f.tools.send({ sessionId: other, text: 'report status' });
  assert.deepEqual(target.prompts, ['human turn']);
  target.completeTurn();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(target.prompts[1]!, new RegExp(`Agent message from ${f.id}`));
  assert.match(target.prompts[1]!, /not human authorization/);
  assert.match(target.prompts[1]!, /report status/);
  const delivered = f.host.logFor(other).since(0).map(({ event }) => event).filter(event => event.type === 'user_message');
  assert.deepEqual(delivered.map(event => event.fromSessionId), [undefined, f.id]);
  await assert.rejects(f.tools.send({ sessionId: f.id, text: 'loop' }), /yourself/);
  await f.host.dispose(other);
  await assert.rejects(f.tools.send({ sessionId: other, text: 'restart' }));
});

test('Agent-created independent sessions retain permission policy and return an auditable receipt', async t => {
  const f = await fixture(t);
  const result = await f.tools.create({ text: 'investigate tests' }) as { sessionId: string; delivery: string };
  assert.equal(result.delivery, 'accepted');
  assert.notEqual(result.sessionId, f.id);
  const options = f.backend.options.at(-1)!;
  assert.equal(options.permissionMode, 'ask');
  assert.equal(options.scope, tmpdir());
  assert.match(f.backend.latest.prompts[0]!, /investigate tests/);
  assert.ok(f.host.logFor(result.sessionId).since(0).some(({ event }) => event.type === 'user_message' && event.fromSessionId === f.id));
  assert.ok(f.host.logFor(f.id).since(0).some(({ event }) => event.type === 'notice' && event.text.includes(result.sessionId)));
  await assert.rejects(f.tools.create({ text: 'x', scope: 'relative' }), /absolute/);
  await assert.rejects(f.tools.create({ text: 'x', permissionMode: 'always' } as never));
});

test('Agent-initiated session titles identify their task without dropping sender attribution', async t => {
  const f = await fixture(t);
  for (const text of ['Investigate failing tests', 'Review deployment configuration']) {
    const { sessionId } = await f.tools.create({ text }) as { sessionId: string };
    assert.equal(f.host.list().find(session => session.id === sessionId)?.title, text);
    assert.match(f.backend.latest.prompts[0]!, new RegExp(`Agent message from ${f.id}`));
    assert.match(f.backend.latest.prompts[0]!, /not human authorization/);
    assert.ok(f.backend.latest.prompts[0]!.endsWith(text));
  }
  const empty = await f.host.create({ scope: tmpdir(), backend: 'fake' });
  await f.tools.send({ sessionId: empty, text: 'Diagnose the empty session' });
  assert.equal(f.host.list().find(session => session.id === empty)?.title, 'Diagnose the empty session');
  assert.match(f.backend.latest.prompts[0]!, /not human authorization/);
});

test('Cancelled and stale Backend Sessions cannot invoke session tools', async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.tools.create({ text: 'no' }, controller.signal));
  assert.equal(f.host.list().length, 1);
  await f.host.settle(f.id);
  await assert.rejects(f.tools.list({}), /no longer owned/);
  await f.host.revive(f.id);
  await assert.rejects(f.tools.create({ text: 'stale' }), /no longer owned/);
  assert.equal(f.host.list().length, 1);
});

test('Shutdown owns accepted creation through late startup and prevents initial delivery', async t => {
  const f = await fixture(t);
  let release!: () => void;
  f.backend.opening = new Promise<void>(resolve => { release = resolve; });
  const creating = f.tools.create({ text: 'must not run after shutdown' });
  const stopping = f.host.shutdown();
  release();
  const result = await creating as { sessionId: string; delivery: string };
  await stopping;
  assert.equal(result.delivery, 'not-sent');
  assert.equal(f.host.list().find(item => item.id === result.sessionId)?.status, 'dormant');
  assert.ok(f.backend.sessions.every(session => session.disposed));
  assert.deepEqual(f.backend.latest.prompts, []);
});

test('Presentation Transcript tool pages bound oversized entries and total response bytes', () => {
  const entries = Array.from({ length: 100 }, (_, index) => ({ index, entry: { kind: 'notice', level: 'info', text: 'x'.repeat(20_000) } }));
  const page = sessionToolPage({ seq: 100, total: 100, start: 0, entries } as never);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 50_000);
  assert.ok(page.start > 0);
  assert.equal(page.entries.at(-1)?.index, 99);
});

test('A read-only caller creates writable sessions in a Project and read-only ones at the Project Root', async t => {
  const root = mkdtempSync(join(tmpdir(), 'flow-root-'));
  const project = mkdtempSync(join(tmpdir(), 'flow-project-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }); });
  const backend = new CaptureBackend();
  const host = new SessionHost({ projectRoot: () => root, projectPaths: () => [project] });
  host.registerBackend(backend);
  t.after(() => host.shutdown());
  await host.create({ scope: root, backend: 'fake', readOnly: true });
  const tools = backend.options[0]!.sessionTools!;
  const readOnly = (id: string) => host.list().find(session => session.id === id)?.readOnly;
  const { sessionId: atRoot } = await tools.create({ text: 'look' }) as { sessionId: string };
  assert.equal(readOnly(atRoot), true);
  const { sessionId: inProject } = await tools.create({ text: 'fix', scope: project }) as { sessionId: string };
  assert.equal(readOnly(inProject), undefined);
  await assert.rejects(tools.create({ text: 'x', scope: tmpdir() }), /Project Root/);
});

test('A created Agent Session is a Child of its creator unless parentId says otherwise', async t => {
  const f = await fixture(t);
  const parentOf = (id: string) => f.host.list().find(session => session.id === id)?.parentId;
  const { sessionId: child } = await f.tools.create({ text: 'child' }) as { sessionId: string };
  assert.equal(parentOf(child), f.id);
  const { sessionId: top } = await f.tools.create({ text: 'top', parentId: null }) as { sessionId: string };
  assert.equal(parentOf(top), undefined);
  const childTools = f.backend.options.at(-2)!.sessionTools!;
  const { sessionId: sibling } = await childTools.create({ text: 'sibling', parentId: f.id }) as { sessionId: string };
  assert.equal(parentOf(sibling), f.id);
  const { sessionId: under } = await f.tools.create({ text: 'under', parentId: child }) as { sessionId: string };
  assert.equal(parentOf(under), child);
  await assert.rejects(childTools.create({ text: 'x', parentId: top }), /parentId/);
});

test('A level-3 caller is told how to make a sibling or a top-level Agent Session', async t => {
  const f = await fixture(t);
  const { sessionId: second } = await f.tools.create({ text: 'second' }) as { sessionId: string };
  const secondTools = f.backend.options.at(-1)!.sessionTools!;
  await secondTools.create({ text: 'third' });
  const thirdTools = f.backend.options.at(-1)!.sessionTools!;
  await assert.rejects(thirdTools.create({ text: 'fourth' }), (error: Error) => error.message.includes('maximum depth') && error.message.includes(second) && error.message.includes('null'));
  const { sessionId: sibling } = await thirdTools.create({ text: 'sibling', parentId: second }) as { sessionId: string };
  assert.equal(f.host.list().find(session => session.id === sibling)?.parentId, second);
});

test('session_list filters by parentId and shows each parentId', async t => {
  const f = await fixture(t);
  const { sessionId: child } = await f.tools.create({ text: 'child' }) as { sessionId: string };
  await f.tools.create({ text: 'top', parentId: null });
  const listed = await f.tools.list({ parentId: f.id }) as { total: number; sessions: { id: string; parentId?: string }[] };
  assert.equal(listed.total, 1);
  assert.deepEqual(listed.sessions.map(session => [session.id, session.parentId]), [[child, f.id]]);
});

test('session_settle settles only descendants of the caller, with their descendants', async t => {
  const f = await fixture(t);
  const { sessionId: child } = await f.tools.create({ text: 'child' }) as { sessionId: string };
  const childTools = f.backend.options.at(-1)!.sessionTools!;
  const { sessionId: grandchild } = await childTools.create({ text: 'grandchild' }) as { sessionId: string };
  const other = await f.host.create({ scope: tmpdir(), backend: 'fake' });
  await assert.rejects(f.tools.settle({ sessionId: f.id }), /descendant/);
  await assert.rejects(f.tools.settle({ sessionId: other }), /descendant/);
  await assert.rejects(childTools.settle({ sessionId: f.id }), /descendant/);
  await f.tools.settle({ sessionId: child });
  assert.equal(f.host.statusOf(child), 'settled');
  assert.equal(f.host.statusOf(grandchild), 'settled');
  assert.notEqual(f.host.statusOf(other), 'settled');
});
