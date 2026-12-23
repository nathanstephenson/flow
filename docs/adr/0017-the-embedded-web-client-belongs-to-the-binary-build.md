# The embedded web client belongs to the binary build, not to the source tree

The manifest the Session Host serves the web client from is built rather than committed, and where it
comes from depends on the build. `src/web/embedded.ts` exports an empty `AssetManifest` and is the
one module `scripts/build-binary.mjs` replaces at bundle time, because a single executable has no
filesystem to read its assets from. A source run finds that empty and calls `manifestOf()` on
`web/dist` instead — the same function the binary build calls, so both serve the same bytes for the
same Vite output, and only where those bytes live differs. `npm start` builds `web/dist` first, and a
source run with no build refuses to start rather than serving a Session Host that 404s every page.

`serve()` takes the manifest as a required `ServeOptions` field rather than importing it, which
leaves `src/daemon/server.ts` ignorant of where its assets came from and `src/cli/main.ts` the single
place a build output enters the program.

This revises ADR 0007, which had `src/web/assets.generated.ts` committed to the repository. That
decision was justified by the static import in `src/daemon/server.ts`: a fresh clone would not
typecheck until someone had run a bundler. The reasoning does not hold, because a static import
requires the module to be resolvable rather than tracked — a committed declaration satisfies tsc,
and the repository already used exactly that seam, since `src/web/assets.ts` is hand-written and
deliberately separate from the generated module. But the better objection is upstream of the
argument: `src/` should not import a build output at all, and once it does not, the question of how
to track one stops being asked.

Nothing about development changes, which is what makes the cost small. `web/vite.config.ts` proxies
`/api` and `/auth` to a Session Host started separately, so a developer already runs two processes
and reaches the client on the dev server, which serves it from source with hot reload and is the
faster loop by a wide margin. What `npm start` keeps is the other thing: running the built client
locally without waiting on a binary. That path costs a Vite build on every start, which is accepted
— it is seconds, and the alternative is a host that answers 404 for every page until someone
remembers a command.

Three alternatives were rejected. Committing a `.d.ts` and gitignoring the generated module works —
tsc resolves `./gen.ts` to `gen.d.ts` when the implementation is absent, and prefers the real file
when present — but it keeps a build artifact in the source tree and buys an ignore rule, a
hand-maintained declaration, a `prestart` hook and a doubled CI typecheck to defend a shape that
should not exist. A computed dynamic import hides the module from tsc, and hides it from esbuild
too, which would ship a binary serving nothing. A git merge driver that rebuilt the manifest on
conflict was written and tested and is unsound: merge drivers run while git is merging the index,
before the working tree settles, so on two branches editing `web/index.html` and `web/src/index.css`
the merge came out clean with the second side missing from the manifest entirely.

What this costs is that nothing typechecks the embedded manifest any more. ADR 0007 had tsc
compiling a 2.5 MB literal on every run; the generated module is now `JSON.stringify` of a plain
object, which cannot be syntactically invalid but is also never checked against `AssetManifest`. The
guarantee moved rather than vanished — `test/assets-embedding.test.ts` pins `manifestOf()` against a
tree it builds itself, covering the content types, the base64 boundary and the `immutable` rule that
the Session Host is entitled to assume — and `test/assets-fixture.ts` spells the same rules out by
hand so the HTTP tier can serve a manifest with no bundler present. Two of ADR 0007's three
staleness gates are gone with the staleness: `SOURCE_HASH` and `sourceHash()` are deleted, because a
digest that proves a committed file is not older than its sources has nothing to say about a file
generated during the build that consumes it, and CI's rebuild-and-diff step is deleted for the same
reason. The module-graph assertion survives, moved to `scripts/shared-modules.mjs`, and is now
exercised by a test rather than mirrored in one.

Removing the file does not shrink the repository — every historical blob stays in history, and the
win is entirely prospective. What ends is the conflict: the manifest was 2.5 MB of minified
JavaScript with base64'd wasm and fonts under content-hashed keys, so every branch touching `web/`
collided on it and the only correct resolution was to discard both sides and rebuild. The
`.gitattributes` stanza that made those conflicts survivable goes with it. A browser-driven test of
the shipped bundle remains the gap ADR 0007 named, and is still deferred rather than solved.

## Amendment: the manifest carries gzip bytes

`manifestOf()` also gzips text and wasm, and keeps the result beside the plain bytes where it is
smaller. The Session Host sends it to a client that accepts gzip and the plain bytes to any other.
The binary carries the compressed bytes; a source or npm run compresses at startup, in about 0.2
seconds. That rules out brotli at its useful setting, which takes about 16 seconds for 16% fewer
bytes. Browsers also generally offer brotli only over HTTPS or loopback, and Flow is often opened
over plain HTTP.
