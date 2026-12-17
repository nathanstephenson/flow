# 55. Workflow scoped fs on macOS walks the working directory with O_NOFOLLOW_ANY

## Status

Accepted.

## Decision

Workflow TypeScript's `fs.readText`, `fs.writeText` and `fs.mkdir` never check a pathname and then
operate on it. Linux keeps its descriptor walk through `/proc/self/fd/<fd>/<name>`. Darwin's
`/dev/fd` cannot reach a directory's children, so on macOS the guest walks its own working
directory instead:

- The guest is a one-shot Node process. Its `fs` operations run synchronously after a one-time
  kernel probe, so changing its working directory never interleaves with another operation.
  Nothing else in the guest depends on the working directory: `tsc` is spawned with `cwd: '/'`
  before any `fs` work, and QuickJS cannot reach it. This invariant must hold for the walk to be
  safe.
- Before the first operation the guest proves that the kernel refuses a symlink in any path
  component with `O_NOFOLLOW_ANY` (`0x20000000`, macOS 11+). If the probe fails the API reports
  `Scoped filesystem API is unavailable: the kernel does not enforce O_NOFOLLOW_ANY`.
- Each operation pins the Scope root with `O_DIRECTORY | O_NOFOLLOW_ANY`, changes into it and
  compares the identity (`dev`/`ino`) of `.` with the pinned root. For each component it creates the
  single name (for `mkdir`), opens it with `O_DIRECTORY | O_NOFOLLOW_ANY`, changes into it and
  requires `.` to have the same identity. Only the leaf name is then opened, relative to the
  verified working directory, again with `O_NOFOLLOW_ANY`.

On both platforms, files read or written must be regular files with a single link on the Scope
root's device, and every directory traversed must be on that device. Hard links and other mounts are
refused. Writes open without `O_TRUNC` and truncate only after those checks pass. Other platforms
report `Scoped filesystem API is unavailable on <platform>`; there is no pathname fallback.

## Considered options

- **A native `openat`/`mkdirat` binding.** Exact descriptor semantics, but it needs per-architecture
  prebuilds, embedding in the single-executable binary and code signing.
- **Pathname checks followed by pathname operations.** Rejected: an intermediate symlink or rename
  race can escape Scope, and a post-check cannot undo an outside-Scope write or `mkdir`.

## Consequences

- A directory inside Scope that is renamed to outside Scope during a walk is followed by the open
  descriptor or the working directory. Linux's descriptor walk has the same race; neither is fixed.
- Linux behaviour changes: writing to a hard-linked file, or into a mount inside Scope, now fails.
- macOS pays about one temporary directory per guest process for the probe, only when `fs` is used.
