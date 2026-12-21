import { spawn } from 'node:child_process';
import { constants, existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, fstatSync, ftruncateSync, writeFileSync, realpathSync, type Stats } from 'node:fs';
import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { API, flattenDiagnosticMessage, ModuleKind, ScriptTarget } from 'typescript/sync';
import { createFileSystemWithLib } from 'typescript/fs';
import { isExportDeclaration, isImportDeclaration, isImportEqualsDeclaration, isImportTypeNode, SyntaxKind, type Node } from 'typescript/ast';
import { getQuickJS } from 'quickjs-emscripten';
import { O_NOFOLLOW_ANY, probeDarwinNoFollowAnySync } from './no-follow-any.ts';

const LIMIT = 100_000;
const controller = new AbortController();
let stop = () => { controller.abort(); };
let lease = setTimeout(() => stop(), 3000);
const lines = createInterface({ input: process.stdin });
let started = false;
lines.on('close', () => stop());
lines.on('line', line => {
  clearTimeout(lease);
  lease = setTimeout(() => stop(), 3000);
  if (started) return;
  started = true;
  void run(JSON.parse(line)).then(output => finish({ output }), error => finish({ error: error instanceof Error ? error.message : String(error) }));
});
function finish(result: unknown) {
  clearTimeout(lease);
  process.stdout.write(JSON.stringify(result) + '\n', () => process.exit(0));
}

async function run(request: { kind: string; scope: string; command?: string; code?: string; compilerPath?: string; input: unknown; inputType: string; outputType: string; secrets: Record<string, string>; timeout: number }) {
  const timer = setTimeout(() => stop(), request.timeout);
  try {
    if (request.kind === 'shell') return await shell(request);
    return process.argv.includes('--guest') ? await guest(request) : await supervisedGuest(request);
  } finally { clearTimeout(timer); }
}

function supervisedGuest(request: unknown) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=128', process.argv[1]!, '--guest'], { env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    stop = () => { if (controller.signal.aborted) return; controller.abort(); child.stdin.end(); killTimer = setTimeout(() => child.kill('SIGKILL'), 500); };
    let output = '', error = '';
    child.stdin.on('error', () => {});
    child.stdin.write(JSON.stringify(request) + '\n');
    const heartbeat = setInterval(() => { if (!controller.signal.aborted) child.stdin.write('\n'); }, 500);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { error = (error + chunk).slice(-1000); });
    child.once('error', reject);
    child.once('close', code => {
      clearInterval(heartbeat); clearTimeout(killTimer);
      if (code !== 0 || controller.signal.aborted) { reject(new Error(`Guest stopped: ${error}`)); return; }
      try { const result = JSON.parse(output); if (result.error) reject(new Error(result.error)); else resolve(result.output); } catch (error) { reject(error); }
    });
  });
}

function shell(request: { scope: string; command?: string; input: unknown; secrets: Record<string, string> }) {
  return new Promise((resolveResult, reject) => {
    const child = spawn('/bin/bash', ['--noprofile', '--norc', '-c', 'IFS= read -r -d \'\' OUTPUT\n' + request.command!], {
      cwd: request.scope, detached: true, env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ...request.secrets }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(request.input) + '\0');
    let stdout = '', stderr = '', failed = false;
    const kill = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; } } };
    stop = () => { failed = true; controller.abort(); kill(); };
    for (const [stream, name] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']] as const) stream.setEncoding('utf8').on('data', (data: string) => {
      if (name === 'stdout') stdout += data.toString(); else stderr += data.toString();
    });
    child.on('error', reject);
    child.on('exit', kill);
    child.on('close', code => failed ? reject(new Error('Shell stopped')) : resolveResult({ stdout, stderr, exitCode: code ?? 128 }));
  });
}

function compile(compilerPath: string, code: string, inputType: string, outputType: string, names: string[]) {
  if (code.length > LIMIT) throw new Error('Code limit exceeded');
  const source = `declare const input: ${inputType};\ndeclare const secrets: {${names.map(name => `${JSON.stringify(name)}: string`).join(';')}};\ndeclare const fs: { readText(path: string): Promise<string>; writeText(path: string, text: string): Promise<void>; mkdir(path: string): Promise<void> };\ndeclare function fetch(url: string, options?: {method?: string; headers?: Record<string,string>; body?: string}): Promise<{status: number; ok: boolean; body: string; text(): Promise<string>; json(): Promise<unknown>}>;\nasync function main(): Promise<${outputType}> {\n${code}\n}\nmain();`;
  if (!existsSync(compilerPath)) throw new Error('TypeScript compiler is unavailable');
  const api = new API({ cwd: '/', tsserverPath: compilerPath });
  try {
    const snapshot = api.createSnapshot({
      fileSystem: createFileSystemWithLib([['/guest.ts', source]], { defaultLibraryPath: dirname(compilerPath) }),
      createPrograms: [{ rootFiles: ['/guest.ts'], compilerOptions: { strict: true, target: ScriptTarget.ES2020, module: ModuleKind.None, lib: ['lib.es2020.d.ts'], types: [], noEmitOnError: true, skipLibCheck: true } }],
    });
    const program = snapshot.operation.createdPrograms[0];
    const visit = (node: Node) => {
      if (isImportDeclaration(node) || isExportDeclaration(node) || isImportEqualsDeclaration(node) || isImportTypeNode(node) || node.kind === SyntaxKind.ImportKeyword) throw new Error('Imports are not supported');
      node.forEachChild(visit);
    };
    visit(program.getSourceFile('/guest.ts')!);
    const error = [...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics(), ...program.getGlobalDiagnostics(), ...program.getProgramDiagnostics()][0];
    if (error) throw new Error(flattenDiagnosticMessage(error, '\n'));
    return [...program.emitToString().outputFiles.values()][0]!.text;
  } finally { api.close(); }
}

async function guest(request: { scope: string; code?: string; compilerPath?: string; input: unknown; inputType: string; outputType: string; secrets: Record<string, string>; timeout: number }) {
  const deadline = Date.now() + request.timeout;
  const redactError = (value: unknown): unknown => {
    if (typeof value === 'string') {
      let text = value;
      for (const secret of Object.values(request.secrets)) if (secret) text = text.split(secret).join('[REDACTED]');
      return text;
    }
    if (Array.isArray(value)) return value.map(redactError);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [redactError(key), redactError(item)]));
    return value;
  };
  const errorText = (value: unknown): string => JSON.stringify(redactError(value)) ?? 'Guest execution failed';
  const code = compile(request.compilerPath!, request.code!, request.inputType, request.outputType, Object.keys(request.secrets));
  const root = realpathSync(request.scope);
  const scoped = scopedFilesystem(root);
  const operations: Record<string, (...args: any[]) => Promise<unknown>> = {
    readText: (path: string) => scoped.readText(path),
    writeText: (path: string, text: string) => scoped.writeText(path, text),
    mkdir: (path: string) => scoped.mkdir(path),
    fetch: async (address: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
      let url = new URL(address);
      for (let redirects = 0; redirects <= 5; redirects++) {
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP(S) is supported');
        const response = await fetch(url, { ...options, redirect: 'manual', signal: controller.signal });
        if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has('location')) {
          await response.body?.cancel();
          const next = new URL(response.headers.get('location')!, url);
          if (next.origin !== url.origin) options = { ...options, headers: {} };
          if (response.status === 303 || ((response.status === 301 || response.status === 302) && options.method === 'POST')) { options = { ...options, method: 'GET' }; delete options.body; }
          url = next; continue;
        }
        const chunks: Uint8Array[] = [];
        if (response.body) for await (const chunk of response.body) { chunks.push(chunk); }
        return { status: response.status, body: Buffer.concat(chunks).toString() };
      }
      throw new Error('Redirect limit exceeded');
    },
  };
  const module = await getQuickJS();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(32 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  runtime.setInterruptHandler(() => controller.signal.aborted || Date.now() > deadline);
  const vm = runtime.newContext();
  const pending = new Set<Promise<void>>();
  let calls = 0;
  const bridge = vm.newFunction('__call', (name, args) => {
    if (++calls > 1000 || pending.size >= 32 || controller.signal.aborted) throw new Error('Operation limit exceeded');
    const operation = Object.hasOwn(operations, vm.getString(name)) ? operations[vm.getString(name)] : undefined;
    if (!operation) throw new Error('Unknown operation');
    const encoded = vm.getString(args);
    const values = JSON.parse(encoded);
    if (!Array.isArray(values)) throw new Error('Operation arguments must be an array');
    const promise = vm.newPromise();
    const work = Promise.resolve().then(() => { controller.signal.throwIfAborted(); return operation(...values); }).then(value => {
      const handle = vm.newString(JSON.stringify(value ?? null)); promise.resolve(handle); handle.dispose();
    }, error => { const handle = vm.newError(String(error)); promise.reject(handle); handle.dispose(); }).finally(() => { pending.delete(work); promise.dispose(); });
    pending.add(work);
    return promise.handle;
  });
  vm.setProp(vm.global, '__call', bridge); bridge.dispose();
  try {
    const setup = vm.evalCode(`const input = JSON.parse(${JSON.stringify(JSON.stringify(request.input))}); const secrets = JSON.parse(${JSON.stringify(JSON.stringify(request.secrets))}); const fs = Object.freeze(Object.fromEntries(['readText','writeText','mkdir'].map(name => [name, async (...args) => JSON.parse(await __call(name, JSON.stringify(args)))]))); const fetch = async (...args) => { const result = JSON.parse(await __call('fetch', JSON.stringify(args))); return Object.freeze({ ...result, ok: result.status >= 200 && result.status < 300, text: async () => result.body, json: async () => JSON.parse(result.body) }); };`);
    vm.unwrapResult(setup).dispose();
    const result = vm.unwrapResult(vm.evalCode(code));
    try {
      while (true) {
        controller.signal.throwIfAborted();
        const jobs = runtime.executePendingJobs();
        if (jobs.error) { const error = vm.dump(jobs.error); jobs.error.dispose(); throw new Error(errorText(error)); }
        const state = vm.getPromiseState(result);
        if (state.type === 'fulfilled') {
          const stringify = vm.unwrapResult(vm.evalCode('(value) => { const text = JSON.stringify(value, (_key, item) => { if (item === undefined || typeof item === "function" || typeof item === "symbol" || typeof item === "bigint" || (typeof item === "number" && !Number.isFinite(item))) throw Error("Output must be JSON"); return item; }); if (text === undefined) throw Error("Output must be JSON"); return text; }'));
          try { const encoded = vm.unwrapResult(vm.callFunction(stringify, vm.undefined, state.value)); try { const text = vm.getString(encoded); return JSON.parse(text); } finally { encoded.dispose(); } } finally { stringify.dispose(); state.value.dispose(); }
        }
        if (state.type === 'rejected') { const error = vm.dump(state.error); state.error.dispose(); throw new Error(errorText(error)); }
        if (!pending.size) throw new Error('Guest promise cannot settle');
        await Promise.race(pending);
      }
    } finally { result.dispose(); }
  } finally {
    controller.abort();
    await Promise.allSettled(pending);
    vm.dispose(); runtime.dispose();
  }
}

/**
 * Scope-relative file access for the guest. Every directory is opened without following symlinks
 * and the leaf is acted on relative to a verified directory; there is never a pathname check
 * followed by a pathname operation. Linux walks `/proc/self/fd/<fd>/<name>`. Darwin's `/dev/fd`
 * cannot reach directory children, so this one-shot guest process walks its own working
 * directory with O_NOFOLLOW_ANY and rechecks each directory's identity (ADR 0055). Every
 * operation body after the one-time probe is synchronous, so working-directory changes never
 * interleave. Hard links, non-regular files and other mounts are refused on both platforms.
 */
function scopedFilesystem(root: string) {
  const platform = process.platform;
  const fail = (message: string) => { throw new Error(message); };
  let pinned: { dev: number; ino: number } | undefined;
  const pin = (stat: Stats) => {
    if (!stat.isDirectory()) fail('Scope is not a directory');
    pinned ??= { dev: stat.dev, ino: stat.ino };
    if (pinned.dev !== stat.dev || pinned.ino !== stat.ino) fail('Scope changed during operation');
    return pinned;
  };
  const directory = (stat: Stats, dev: number) => { if (!stat.isDirectory() || stat.dev !== dev) fail('Path must stay on the Scope filesystem'); };
  const regular = (fd: number, dev: number, verb: string) => {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(`Only regular files can be ${verb}`);
    if (stat.nlink !== 1) fail('Hard-linked files are refused');
    if (stat.dev !== dev) fail('Path must stay on the Scope filesystem');
  };
  const parse = (path: unknown, file: boolean): string[] => {
    if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes('\0')) fail('Path must be Scope-relative');
    const rel = relative(root, resolve(root, path as string));
    if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) fail('Path escapes Scope');
    const parts = rel.split('/').filter(Boolean);
    if (file && !parts.length) fail('Path must name a file');
    return parts;
  };
  // Never expose host paths: Node errno messages embed the opened path.
  const clean = (error: unknown): never => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (!code) throw error;
    throw new Error(code === 'ELOOP' ? 'Path must not traverse symlinks' : `${code}: filesystem operation failed`);
  };
  const ignoreExists = (create: () => void) => { try { create(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; } };

  type Walk = <T>(parts: string[], create: boolean, leaf: ((name: string, dev: number) => T) | undefined) => T | undefined;
  let walk: Walk;
  let ready: () => Promise<void> = async () => {};
  let leafNoFollow: number;
  if (platform === 'linux') {
    const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    leafNoFollow = constants.O_NOFOLLOW;
    walk = (parts, create, leaf) => {
      let fd = openSync(root, directoryFlags);
      try {
        const { dev } = pin(fstatSync(fd));
        for (const part of parts) {
          const next = `/proc/self/fd/${fd}/${part}`;
          if (create) ignoreExists(() => mkdirSync(next, { mode: 0o700 }));
          let child: number;
          try { child = openSync(next, directoryFlags); }
          catch (error) {
            // Linux reports O_DIRECTORY|O_NOFOLLOW on a symlink as ENOTDIR. This lstat only
            // chooses the message; nothing is opened or written through its result.
            if ((error as NodeJS.ErrnoException).code === 'ENOTDIR' && lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) fail('Path must not traverse symlinks');
            throw error;
          }
          closeSync(fd); fd = child;
          directory(fstatSync(fd), dev);
        }
        return leaf?.(`/proc/self/fd/${fd}/`, dev);
      } finally { closeSync(fd); }
    };
  } else if (platform === 'darwin') {
    // Never combined with O_NOFOLLOW; the probe proves the kernel refuses every symlink component.
    const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | O_NOFOLLOW_ANY;
    leafNoFollow = O_NOFOLLOW_ANY;
    let probe: Promise<void> | undefined;
    ready = () => probe ??= (async () => {
      try { probeDarwinNoFollowAnySync(O_NOFOLLOW_ANY); }
      catch { fail('Scoped filesystem API is unavailable: the kernel does not enforce O_NOFOLLOW_ANY'); }
    })();
    const here = () => { const fd = openSync('.', directoryFlags); try { return fstatSync(fd); } finally { closeSync(fd); } };
    const expect = (stat: Stats, expected: { dev: number; ino: number }) => { if (stat.dev !== expected.dev || stat.ino !== expected.ino) fail('Scope changed during operation'); };
    walk = (parts, create, leaf) => {
      const rootFd = openSync(root, directoryFlags);
      try {
        const scope = pin(fstatSync(rootFd));
        process.chdir(root);
        expect(here(), scope);
        for (const part of parts) {
          if (create) ignoreExists(() => mkdirSync(part, { mode: 0o700 }));
          const fd = openSync(part, directoryFlags);
          let stat: Stats;
          try { stat = fstatSync(fd); } finally { closeSync(fd); }
          directory(stat, scope.dev);
          process.chdir(part);
          expect(here(), stat);
        }
        return leaf?.('', scope.dev);
      } finally { closeSync(rootFd); process.chdir('/'); }
    };
  } else {
    const unavailable = async () => fail(`Scoped filesystem API is unavailable on ${platform}`);
    return { readText: unavailable, writeText: unavailable, mkdir: unavailable };
  }
  // `prefix` is the Linux descriptor directory or '' for Darwin's verified working directory.
  const file = <T>(path: string, use: (target: string, dev: number) => T): T => {
    const parts = parse(path, true);
    const name = parts.pop()!;
    return walk(parts, false, (prefix, dev) => use(prefix + name, dev)) as T;
  };
  return {
    readText: async (path: string) => {
      await ready();
      try {
        return file(path, (target, dev) => {
          const fd = openSync(target, constants.O_RDONLY | constants.O_NONBLOCK | leafNoFollow);
          try { regular(fd, dev, 'read'); return readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
        });
      } catch (error) { return clean(error); }
    },
    writeText: async (path: string, text: string) => {
      if (typeof text !== 'string') throw new Error('File content must be text');
      await ready();
      try {
        file(path, (target, dev) => {
          // No O_TRUNC: nothing is truncated until the opened file passes every check.
          const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_NONBLOCK | leafNoFollow, 0o600);
          try { regular(fd, dev, 'written'); ftruncateSync(fd, 0); writeFileSync(fd, text); } finally { closeSync(fd); }
        });
      } catch (error) { clean(error); }
    },
    mkdir: async (path: string) => {
      const parts = parse(path, false);
      await ready();
      try { walk(parts, true, undefined); } catch (error) { clean(error); }
    },
  };
}
