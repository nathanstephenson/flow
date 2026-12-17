// Builtins-only and synchronous: bundled into the Workflow runtime and used by the builder reader.
// Synchronous so the guest's one-time probe needs no node:fs/promises and finishes before any walk.
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Darwin xnu bsd/sys/fcntl.h, introduced in macOS 11; Node does not expose it.
// https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/fcntl.h
// Never combine this with O_NOFOLLOW. Unsupported kernels must fail the probe.
export const O_NOFOLLOW_ANY = 0x20000000;

/** Exercise the kernel, not just a constant/version check. Fails closed with `message`. */
export function probeDarwinNoFollowAnySync(flags = O_NOFOLLOW_ANY, message = 'Workflow builder Scope is unavailable'): void {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), 'flow-reader-probe-'));
  try {
    mkdirSync(join(temporary, 'directory'));
    writeFileSync(join(temporary, 'directory', 'file'), 'probe');
    symlinkSync('directory', join(temporary, 'ancestor'));
    symlinkSync('directory/file', join(temporary, 'leaf'));
    for (const [path, extra] of [['directory', constants.O_DIRECTORY], ['directory/file', 0]] as const) {
      closeSync(openSync(join(temporary, path), constants.O_RDONLY | flags | extra));
    }
    for (const [path, extra] of [['ancestor/file', 0], ['ancestor', constants.O_DIRECTORY], ['leaf', 0]] as const) {
      let refused = false;
      try { closeSync(openSync(join(temporary, path), constants.O_RDONLY | flags | extra)); }
      catch (error) {
        // O_NOFOLLOW_ANY specifically reports ELOOP, not arbitrary I/O failure.
        refused = (error as NodeJS.ErrnoException).code === 'ELOOP';
      }
      if (!refused) throw new Error(message);
    }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

/** Asynchronous form for host callers. Exported for fail-closed tests. */
export async function probeDarwinNoFollowAny(flags = O_NOFOLLOW_ANY, message = 'Workflow builder Scope is unavailable'): Promise<void> {
  probeDarwinNoFollowAnySync(flags, message);
}
