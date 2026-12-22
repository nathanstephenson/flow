# 56. Flow prefers installed Claude Code and Pi over bundled copies

## Status

Accepted. Amends ADR 0042: with neither `claudePath` nor `hostClaudePath`, a sandbox uses the
Claude Code that Flow found on the host.

## Decision

New models arrive in new Claude Code and Pi versions. Flow bundles both in `node_modules`, so each
new model needed a Flow release. Flow now uses the copy that the user installed, and the bundled
copy only as a fallback.

- Claude: `FLOW_CLAUDE_PATH`, then the `backendRuntimes.claude.path` setting, then `claude` on
  `PATH`, then the copy in the Claude Agent SDK.
- Pi: the `backendRuntimes.pi.path` setting, then `pi` on `PATH`, then the bundled Pi.

An installed Claude Code must not be older than the CLI version that the bundled SDK expects.
`FLOW_CLAUDE_PATH` is not checked. An installed Pi must have the same major version as the bundled
Pi, and must not be older. If a check fails, Flow uses the bundled copy and shows a warning.

Pi runs in-process, so Flow loads it from the package root of the installed `pi` with a Node resolve
hook. Workers get that root as `FLOW_PI_PACKAGE`, and Bubblewrap and sandbox modes mount it
read-only. A single-executable Flow uses only the Pi beside it.

Settings > Providers shows the version, path and source. With no installed copy, it can run
`npm install --global` without sudo, and it saves the path if npm's bin directory is not on `PATH`.
When npm has a newer version, it can run `claude update` or `pi update`. Model probes are keyed on
the realpath and version of the binary.

In Bubblewrap and sandbox modes Flow sets `DISABLE_AUTOUPDATER=1` for Claude, because the boundary
makes its files read-only. With isolation set to none, Claude updates itself.

In sandbox mode, `claudePath` and `hostClaudePath` still come first. With neither, Flow does the
ADR 0042 checks on the Claude it found on the host. If a check fails, Flow uses the SDK copy and
shows a warning in the transcript, instead of refusing the work.

The user chose this because it is the most intuitive: Flow uses what the user already has, and the
tools' own updaters work without change.

## Considered options

- **A Flow-managed versions directory with downloaded binaries.** Flow controls the versions and
  the mounts, but it must download, verify and remove binaries, and the user's own install and
  updater are not used.
- **Keep Pi bundled and use only its remote model catalogue.** Pi 1.11 gets its model list from
  pi.dev at run time, so new models need no release. But new Pi code still needs a Flow release, and
  the user's `pi update` does not change Flow.
- **Install with `npm install --global` only.** This is what Flow does when it finds no copy. As the
  only source, it ignores native installs and installs that the user already has.

## Consequences

- An npm update can write a new package directory. A Shared Sandbox can keep the old directory
  mounted until Flow replaces the VM.
- `npm install --global` can fail with EACCES when the npm prefix is a system directory, and with
  nvm the binary is only on the `PATH` of that Node version.
- A macOS host cannot give its Claude to a Linux guest. It still needs a guest `claudePath`.
- A Pi minor version can change the API that Flow uses. The version check accepts it, so a new Pi
  can break Flow until Flow changes.
- New Backend Sessions use an update at once. The Session Host's own Pi code changes only after a
  restart.
