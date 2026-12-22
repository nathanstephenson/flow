import { readFileSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The npm package root of a `pi` binary, and its version; undefined when the binary is not in one. */
export function piPackageRoot(binary: string): { root: string; version?: string } | undefined {
  let directory: string;
  try { directory = dirname(realpathSync(binary)); } catch { return undefined; }
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      if (manifest?.name === "@earendil-works/pi-coding-agent") return { root: directory, ...(typeof manifest.version === "string" ? { version: manifest.version } : {}) };
    } catch {}
    if (dirname(directory) === directory) return undefined;
    directory = dirname(directory);
  }
}

/** Resolve Pi and pi-ai from `root`. Register before Pi is first imported. */
export function usePiPackage(root: string): void {
  const parentURL = pathToFileURL(join(root, "package.json")).href;
  registerHooks({
    resolve: (specifier, context, next) =>
      next(specifier, /^@earendil-works\/pi-(?:coding-agent|ai)(?:\/|$)/.test(specifier) ? { ...context, parentURL } : context),
  });
}
