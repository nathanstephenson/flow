# 43. Git State is derived host state on SessionSummary, not a transcript event

## Status

Accepted. For Git State, supersedes the reasoning in the `/api/branches` comment in
`src/daemon/server.ts`, which said Git facts are a query and not state that every client polls.

## Decision

The Session Host keeps one Git State for each Scope in memory. Agent Sessions on the same Scope
share it. `SessionSummary.git` carries a small summary: a revision, the branch, the HEAD commit, the
default branch when it is known, the changed-file count, commits ahead of and behind the upstream,
whether an upstream exists, whether the push remote is a github.com repository, and the Pull
Request number, URL, state, draft flag, check status, count of completed checks, review decision,
unresolved thread count and time of last update.

The host reads local state again at create, at Revive, at turn end, after each Git pane operation,
on the `refresh_git` command, at each 30 s poll tick for a Scope that a client watches, and after
each tool call during a turn. Tool calls cause at most one read each 3 s, with one trailing read.
The host does not watch the file system.

The daemon groups Live and Dormant Agent Sessions by head repository and branch, and polls the Pull
Request of each group. One GraphQL query asks for up to 10 due groups of one head repository, and so
of one base repository, with one alias for each branch. A branch that GitHub does not answer keeps
its last value and does not affect the others. The host reads the local state of at most 6 Scopes at
a time, and then queries all repositories at the same time. A tick does not wait for the queries of
an earlier tick, and does not ask again for a group whose query still runs, so a `gh` call that
hangs delays only its own repository. A group is due each 30 s when a client
has the stream of one of its sessions open, and each 5 min otherwise. The due test allows 5 s for
timer delay, so each 30 s tick polls a watched group. A Scope that no client watches reads its
branch and remote again only when its 5 min interval is due, when a poll is forced for it, or when
a local read finds a new branch. Settled and Ended sessions are not polled and keep the last value.
A failed poll keeps the last value.

A write to a Pull Request forces a poll of its Scope only. The write waits for that query and no
other. All Scopes in the same group get the result, and an answer to an earlier query is dropped.

One resolver maps a Scope to its push remote, head repository, base repository and Pull Request.
The order of remotes is: branch pushRemote, `remote.pushDefault`, branch remote, `origin`, the sole
remote. For a fork, the base repository is its parent. Only github.com is supported. Repository
identity is cached for each GitHub repository that a push URL names, for 10 min, and concurrent
lookups are shared. The limit covers a new default branch, a repository replaced under the same name
and a new `gh` login. A changed remote names another repository. A failed lookup is not cached; when
an expired identity cannot be read again, the last one stays in use.

## Considered options

- **A `git_state` Agent Event in the Presentation Transcript.** The transcript is append-only and
  records what a human saw. A count that changes after each tool call would grow every transcript
  without limit, and a Dormant Agent Session has no Backend Session to append for it, but its Pull
  Request is still polled.
- **A query, as `/api/branches` is.** Each client would ask for each session, and the rail would
  need one request for each row. The rail already reads `SessionSummary` each 2 s, so the summary
  costs no new request.
- **A file system watcher.** It is costly for large Scopes and misses changes on some file systems.
  The listed read points cover the changes that Flow and its agents make.

## Consequences

Git State is lost when the Session Host stops. It is read again at create and Revive, and for a
Dormant Agent Session at the next poll. "Behind" uses the last fetched upstream ref. The unresolved
thread count uses the first 100 threads. A browser tab that is hidden keeps its stream open, so its
sessions poll each 30 s.
