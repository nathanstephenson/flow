# 53. Workflow TypeScript steps compile with the native compiler inside the boundary

## Status

Accepted. Amends ADR 0032.

## Decision

Flow uses one TypeScript 7 package for its build and for Workflow TypeScript steps. The TypeScript 7
API starts a native `tsc` executable, one per OS and CPU, that reads its standard declarations from
its own directory. The workflow runtime bundle can thus no longer contain the compiler.

The check stays inside the isolation boundary, with the QuickJS worker. The compiler directory
travels with the runtime bundle: `build:workflow-runtime` copies it to `typescript/` beside the
bundle, and the binary embeds it and extracts it there. A packed npm install has no such copy and
uses the compiler in its own `node_modules`. Flow mounts the directory read-only into the boundary.

In sandbox mode the VM is Linux. Flow uses the host compiler on a Linux host. The Sandbox Provider
can name a guest compiler with `tscPath`; a host that is not Linux needs it. Without a compiler,
Flow refuses TypeScript steps.

## Considered options

- **Check on the host before launch.** The bundle stays portable, but untrusted step code is then
  checked outside the boundary.
- **Wait for a WebAssembly build of the compiler.** It keeps one portable bundle, but TypeScript
  does not publish one.

## Consequences

The binary grows by the size of one native compiler, about 30 MB. The 128 MiB Node heap limit does
not apply to the compiler process; the step timeout and the boundary limit it.
