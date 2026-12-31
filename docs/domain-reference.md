# Domain reference

Detailed rules and distinctions for the terms in [CONTEXT.md](../CONTEXT.md).
Read only the sections relevant to the task. Decision history is in [adr/](adr/).
Keep short definitions in CONTEXT.md; keep detailed behaviour here.

## Terms

**Agent Session**:
The durable unit of work Flow owns. Bound to a Scope, owns a Presentation Transcript, and
survives a daemon restart as Dormant.
_Avoid_: session, run, job

**Backend Session**:
The ephemeral execution boundary serving an Agent Session, holding its Conversation Context and
owning its Subagents and Background Calls. One Agent Session may be served by several Backend
Sessions over its life.
_Avoid_: session, process, connection

**Subagent**:
One unit of work a model handed off to be done apart from its own conversation, wholly inside one
Backend Session. Identified by the tool call that spawned it, so it is addressable without a new id
space — its **name is not its identity**, and two Subagents of the same kind routinely run at once.
It owns no Presentation Transcript and is never Revived. One the model backgrounds outlives the turn
that spawned it and reports back into a later one, so a running Subagent is not occupancy and does
not hold the Steering Queue; what it cannot outlive is its Backend Session, and one left running by
an unclean shutdown is closed as aborted, the way a torn turn is. Its conversation never enters the
parent's Conversation Context, so it costs Spend without costing occupancy. Because it is not
occupancy it never shows as Running: an Agent Session whose only work is backgrounded Subagents is
Idle, and how many are working travels beside the status as a count, so a rail can say work is
happening without saying the model is busy.
_Avoid_: subagent session, child session, sub-session, task, sidechain, delegation; and `agent` in
code, which collides with Agent Session — "Agents" is the label a reader sees, not the term.

**Background Call**:
A tool call the Backend Session goes on running past the turn that made it, reporting back into a
later one. Identified by that call, so it needs no id space of its own, and named by it — a reader
sees the tool. It owns no conversation and produces no work of its own, which is what separates it
from a Subagent: there is nothing to read, only something to wait for, so it is watched rather than
opened. Like a Subagent it is not occupancy and holds nothing, so an Agent Session whose only work
is Background Calls is Idle and steering into it dispatches; and like a Subagent it cannot outlive
its Backend Session, so one left running by an unclean shutdown is closed as aborted. What a reader
sees is two rows sharing one identity: the call, which carries what was asked for, and the Call,
which carries how it is going.
_Avoid_: background task, background job, async tool, deferred call; and Subagent, which is the
other thing that outlives a turn and the one this is most often mistaken for.

**Spend**:
Everything billed for an Agent Session so far, across every model, Subagents included. Distinct
from how full the Conversation Context is: Spend is cumulative and unbounded, occupancy is a
fraction of a window, and a session routinely bills many times what its window holds. One known
exception, stated rather than fixed (ADR 0020): naming an Agent Session or suggesting commit and
Pull Request text bills the Summary Model in a Backend Session that is thrown away, so those calls
appear in no Agent Session's Spend.
_Avoid_: usage, cost, tokens, context

**Presentation Transcript**:
The append-only, sequence-numbered record of what a human saw. Never rewritten, never compacted.
_Avoid_: history, log, messages

**Conversation Context**:
What the model can currently see. Compacted and owned by the backend, not by Flow.
_Avoid_: history, transcript, memory

**Attachment**:
A file the human added to a message, held beside the Presentation Transcript and carried into the
Conversation Context. Images are the only kind carried today. Addressed under the Agent Session it
was sent to, because it has no life apart from the transcript naming it: it is Reaped with that
transcript and is never reachable without it.
_Avoid_: upload, file, blob, paste, and above all **image** — a markdown image in model output is
already a different thing, and the one kind Flow refuses to fetch (ADR 0012).

**Shown Image**:
An image the agent puts in front of the human with the `show_image` tool. The Session Host copies the
file out of the Scope when the tool is called — so it stays as it was shown, even if the file later
changes — and keeps it beside the Presentation Transcript under an Attachment-style id, where it is
Reaped with the transcript and copied by a Fork. It is shown in the transcript on the call's row. It
is never added to the Conversation Context: the agent already has the file, and the human is the one
being shown it.
_Avoid_: attachment (a human adds those to a message), sent image, output image, and **markdown image**,
which a model writes and Flow refuses to fetch (ADR 0012).

**Artifact**:
An interactive HTML document the agent puts in front of the human with the `show_artifact` tool —
a plan, an exploration, a chart with controls. The Session Host copies the HTML out of the Scope when
the tool is called, together with the images, stylesheets and scripts it references by relative
path, so each copy stays as it was shown. It is kept beside the Presentation Transcript under a
stable id, Reaped with the transcript and copied by a Fork. It renders in a sandboxed frame with no
network and no access to Flow (ADR 0051), and it can be printed to PDF from the browser. It is never
added to the Conversation Context: the agent wrote it, and the human is the one being shown it.
_Avoid_: document, page, report, canvas, and **Shown Image** — an Artifact is interactive and has
revisions and comments; a Shown Image is a picture on one transcript row.

**Artifact Revision**:
One frozen copy of an Artifact, made by one `show_artifact` call. A call that names an existing
Artifact by id adds a revision to it; a call without one starts a new Artifact. Artifacts are never
matched by path, so writing the same file twice does not merge two Artifacts. Earlier revisions stay
viewable and unchanged. Each revision is a host-owned `shown_artifact` event in the Presentation
Transcript.
_Avoid_: version, draft, snapshot

**Artifact Comment**:
A remark on an Artifact, by the human or the agent. It anchors to a text selection (the quote and
some text either side), to a clicked element (a CSS path, with its text as a fallback), or to
nothing, which makes it general. Comments are threaded, either side can reply, and a thread can be
resolved and reopened. They belong to the Artifact rather than one revision and record the revision
they were made on; an anchor that cannot be found in a later revision is shown as outdated, never
moved, with a link to the revision it was made on. Unlike the revisions, they are mutable, so they are kept in a file beside the Artifact rather
than in the Presentation Transcript, and they reach the Conversation Context only when the agent
reads them with `artifact_comments` — usually because the human said they had left some.
_Avoid_: annotation, note, review

**Draft**:
A message a reader has typed into a composer and not sent — the text and any Attachments, held for
the life of the page and never written to disk. Distinct from a Steering Queue message, which **has**
been sent: the Session Host owns that one and its Attachment bytes are already on disk, while a Draft
has been committed to nothing and exists only in the browser holding it. One per Agent Session, plus
one bound to none, for the Agent Session not yet created. It is the message alone — the Scope the New
Agent Session view remembers beside it is a form field, not part of the Draft.
_Avoid_: composer state, unsaved message, buffer, autosave, and **pending message**, which is the one
that matters: it reads equally as a Steering Queue entry, and the difference between the two is
whether anything durable exists yet.

**Command**:
Something a human triggers by name from the composer and **Flow itself performs** — compacting
the Conversation Context today. Never reaches a model and is the whole of the message it appears in,
so it enters no Presentation Transcript as a user turn. It does **occupy the Agent Session** while it
runs, and shows as a turn: a Command may spend money and hold the backend for minutes, and the
Steering Queue can only order what comes next if it knows the session is busy.
_Note_: `Command` in `src/protocol/commands.ts` is the wider union of every client→host message,
`send` and `create` included, and only some of its members are typeable. When both are in play, say
"a typed Command" for this one.
_Avoid_: slash command, action, tool — **tool** especially, which is what a model calls.

**Enquiry**:
The whole of one tool call asking its human — one to four Questions, held open **inside the turn that
asked it**. It occupies the Agent Session while it waits, is answered once and wholly, and cannot
outlive its turn: one left open by an unclean shutdown is closed as aborted, the way a torn turn and
its Subagents are. Identified by the tool call that asked it, so it is addressable without a new id
space. It is not a Command (nobody triggered it), not a message (it never becomes a user turn), and
not a Permission Prompt (nothing is being authorised — the tool is already allowed to run; the human
is supplying its input). Only a backend with a channel to ask through has them: `Capabilities.enquiries`
says which.
_Avoid_: ask, prompt, dialog, poll, permission.

**Question**:
One of an Enquiry's parts: a sentence asked, a short header naming the decision, whether several
Options may be chosen, and two to four Options. An **Option** has a label and a description; an
**Answer** is the labels chosen for one Question, or the human's own words where none fitted — which
the vocabulary does not distinguish, because the Options sit in the transcript beside the Answer and a
reader can see for themselves.
_Avoid_: choice, poll, and `option` for the whole of one.

**Permission Prompt**:
One tool call held open on a human's authorisation, inside the turn that made it. Identified by that
call, so it is addressable without a new id space, and answered once with one of three decisions —
allow it, refuse it, or authorise the tool for good. It occupies the Agent Session while it waits and
cannot outlive its turn: one left open by an unclean shutdown is closed as refused, the way a torn
turn, its Subagents and an open Enquiry are. Only raised for a tool nothing has already authorised,
which is what makes it rare. It is what CONTEXT.md's Enquiry entry says an Enquiry is not: here
something *is* being authorised, and the human is not supplying a tool's input but deciding whether
it runs at all. Only a backend that can be asked before it acts has them: `Capabilities.permissions`
says which, and pi has none — so a pi Agent Session runs whatever pi runs.
_Avoid_: approval, confirmation, gate, dialog; and **enquiry**, which is the other thing a turn can
wait on a person for.

**Standing Authorisation**:
A tool a human has authorised for every Agent Session on the machine, so no Permission Prompt is
raised for it again. A fact about the Settings rather than about any Agent Session: granted by
answering a Permission Prompt with Always, listed and revoked in the Settings, and read by a Backend
Session when it opens rather than watched — so one granted now reaches an older session on its next
Revive. A name and not a rule, which is the whole of its coarseness: it cannot say "this tool with
these arguments", so one grant covers every future call.
_Avoid_: permission, allowlist, trust, whitelist — and note the *pre-approved* set a Backend Adapter
ships with is not one of these: nobody was asked for it.

**Skill**:
A named prompt the **backend** expands when a message begins with it — `/tdd`, `/code-review`. Unlike
a Command it is ordinary text all the way down: it enters the Presentation Transcript and the
Conversation Context as the user turn it is, and may carry arguments after the name. A fact about the
Scope rather than the Agent Session, read off disk on request and never written down, because it is
stale the moment someone edits the file behind it.
_Avoid_: command, prompt template, macro; and note the two backends disagree underneath — pi splits
this into a Skill and a PromptTemplate, and the adapter offers both as Skills.

**Backend Adapter**:
The translation of one agent SDK into Agent Events and session commands.
_Avoid_: driver, provider, runtime, plugin

**Provider**:
An inference endpoint a Backend Adapter can reach — Anthropic, OpenAI, Google. A Provider serves
models; it is not an agent harness. The Settings section named for them is the one place the word
stretches: it is keyed by Backend Adapter, because a model id is only reachable through the adapter
that serves it.
_Avoid_: backend, adapter, vendor

**Default Backend**:
The Backend Adapter a new Agent Session uses when its creator named none, chosen for the machine
across web and terminal clients. An explicit choice wins; existing Agent Sessions never change adapters.
_Avoid_: default provider, preferred harness

**Default Model**:
The model a new Agent Session starts on when its creator named none. A Setting, and so machine-wide,
but declared per Backend Adapter, because a model id only means anything through the adapter that
serves it. Read when the session is created and never on a Revive, so it can never move an existing
Agent Session off the model it has been running on.
_Avoid_: preferred model, fallback model

**Default Effort**:
The Effort a new Agent Session starts with when its creator named none, chosen per Backend Adapter.
Never reapplied on Revive and never inherited by a Summary Model.
_Avoid_: default thinking, reasoning budget

**Summary Model**:
The model the Session Host uses to name an Agent Session and suggest commit and Pull Request text,
chosen per Backend Adapter for the machine. An Agent Session uses only its own Backend Adapter's
Summary Model, without the Default Effort. Reached through an ordinary Backend Adapter, in a
throwaway Backend Session that holds no Presentation Transcript, runs no tools, and is disposed of
when it answers — so it is not an Agent Session and is never Revived (ADR 0020). It writes a commit
message, a branch name, or a Pull Request title and body only when its owner clicks Suggest, and the
text fills only empty fields. The owner commits, pushes, and creates the Pull Request as three
separate steps; the model never renames branches, commits, or pushes changes.
_Avoid_: naming model, title model, small model, haiku

**Session Host**:
The daemon process owning every Agent Session and the Steering Queue.
_Avoid_: server, manager, supervisor

**Steering Queue**:
Messages held by the Session Host awaiting the end of the current turn.
_Avoid_: inbox, buffer, backlog

**Lifecycle**:
The half of an Agent Session's state the Session Host writes down: Live, Dormant, Settled or Ended.
The other half — Idle, Running, Awaiting — is derived, because a restart destroys all three of them
and a stored copy could only be wrong. The cut is what a wrong answer costs: a wrong activity draws
a wrong dot until the next event, while a wrong Lifecycle reaps a transcript on a timer.
_Avoid_: state, phase, mode

**Live**:
The Lifecycle of an Agent Session with a Backend Session attached. Never reported as a status on its
own — a Live Agent Session reports which of the three activities it is in instead.
_Avoid_: active, open, attached, running

**Idle**:
The activity of a Live Agent Session with no turn in flight: its owner's turn, to type. Its
Backend Session is attached, which is what separates it from Dormant. Says nothing about whether
work is happening — a backgrounded Subagent or a Background Call leaves it Idle, which is the point.
_Avoid_: ready, waiting, free, dormant

**Running**:
The activity of a Live Agent Session whose model holds the turn. This is occupancy, and nothing
else: a backgrounded Subagent or a Background Call working is not Running, because the model is not.
_Avoid_: busy, working, active, thinking

**Awaiting**:
The activity of a Live Agent Session whose turn is held open on a person rather than on a model —
an open Enquiry or an open Permission Prompt. The reader's turn, to decide, and the one state that
will sit there until they come back. It is occupancy like Running: nothing offered mid-turn may be
offered while it holds.
_Avoid_: blocked, waiting, paused, stuck; and idle, which is the other way it can be your turn.

**Resting**:
The moment an Agent Session last came to rest, by going Idle. What the rail prints beside a row and
orders rows by *within* a Band, in place of a last-activity time that every streamed token
restamped — which floated whichever Agent Session was busiest to the top of the list and reordered
it under anyone trying to read it. Awaiting does not restamp it, though it is equally its owner's
turn: the Band already surfaces it, and a stamp would let a turn that hit two un-authorised tools
jump the working Band on its way back out.
_Avoid_: last activity, updated, touched, modified

**Attention**:
Durable, machine-wide inbox state, separate from activity and Lifecycle. **Needs input** means an
unresolved parent, Subagent, or Workflow Enquiry or Permission Prompt. **Unread** means a qualifying
parent/Workflow outcome or standalone independent-work failure has not been observed. Successful
standalone completions, streaming snapshots and ordinary tool chatter do not qualify. Opening a
visible transcript at its bottom acknowledges only the attention version actually observed; the
request carries that version so a delayed client cannot consume a newer event. Reading never resolves
an input request. A later input request temporarily takes precedence over Unread; resolving or
canceling it does not erase an unacknowledged outcome. Settle and End acknowledge without changing
Resting or their Lifecycle effects.
_Avoid_: activity, occupancy, per-client read state, notification

**Band**:
Which ordinary tier of the rail an Agent Session sits in, ordered by how alive it is: working, then
Idle, then Dormant, then Settled and Ended together. Needs input and Unread are attention groups above
these Bands. A row moves when its group changes and at no other time, which is what lets a turn stream
for an hour without reordering the list. Working is the one Band that is not simply a status — an
Agent Session whose only work is backgrounded Subagents, Background Calls, or a Workflow Execution is
Idle and sits there anyway, because sinking it below something that finished yesterday would hide the
thing its owner wanted to watch. It is the one question that does not care which kind of work it is.
_Avoid_: group, tier, section, bucket

**Dormant**:
The state of an Agent Session with no Backend Session running. Its transcript is readable and it can
be Revived.
_Avoid_: idle — which is now a Live Agent Session with no turn in flight, and the difference is
whether reviving costs anything — and stopped, paused, dead

**Idle Timeout**:
How long an Agent Session can Rest with no work in progress before the Session Host makes it Dormant.
The default spares an Agent Session with a Sandbox of its own, because its VM would be removed.
_Avoid_: expiry, retention, sleep

**Settled**:
The state of an Agent Session its owner has declared themselves done with. No Backend Session runs,
the transcript stays readable, and a Revive un-settles it — but left alone it is Reaped.
_Avoid_: closed, archived, done, finished, ended

**Reap**:
Deleting a Settled Agent Session and its Presentation Transcript from disk once its retention window
has passed.
_Avoid_: cleanup, purge, expire, prune, garbage collection

**Revive**:
Attaching a fresh Backend Session to a Dormant Agent Session, continuing the same Presentation
Transcript.
_Avoid_: resume, restart, reconnect

**Ended**:
The state of an Agent Session disposed of deliberately. No Backend Session runs and the Presentation
Transcript stays readable, but it refuses a Revive. Unlike Settled it is never Reaped, so it stays on
disk until removed by hand.
_Avoid_: closed, deleted, terminated, killed, settled

**Import**:
Creating an Agent Session from one conversation that the tool behind a Backend Adapter recorded in
a Scope: Claude Code for `claude`, pi for `pi` (ADR 0047). A continue import copies that conversation's Conversation
Context into the Agent Session's own records and starts Dormant, so its first message Revives it
onto that conversation. A view import brings only the Presentation Transcript and starts Ended.
Neither starts a Backend Session, and neither reads any conversation but the one named.
_Avoid_: migrate, sync, adopt, bulk import

**Scope**:
The working directory an Agent Session is bound to. When machine-wide filesystem isolation is
enabled, local Backend Sessions, their Subagents and Background Calls, local Workflow code and
stdio MCP servers have an OS-enforced writable boundary: that Scope plus dedicated backend state
and private scratch. Other host files are read-only or masked. Linux Bubblewrap enforcement uses
pinned mount sources; an enabled launch refuses unavailable enforcement or an unsafe Scope without
an unrestricted fallback. Backend worker process separation remains on in both modes.

With isolation disabled, Scope is only a working directory: agent tools, Shell commands and local
stdio MCP servers can read, write or delete elsewhere with the host user's authority, exposing
credentials and host state. Process-group cleanup still operates, but detached descendants lack
PID-namespace containment. The TypeScript closed compiler, QuickJS guest and scoped filesystem API
still restrict direct guest access; they do not OS-enforce restrictions on Shell or the trusted Node
supervisor's host authority. Local Workflow Shell and TypeScript work requires host Node 24 or
later. When isolation is enabled, one boundary covers the supervisor, QuickJS worker and all Shell
descendants, with inherited PID namespace cleanup. Neither mode changes HTTP MCP or network access,
or protects against damage inside Scope or pre-existing hard-link/data aliases; see ADR 0028.
Explicit human Shells and host-owned Git operations remain distinct.
_Avoid_: workspace, project, repo — a Project is a distinct thing, defined below, and calling a
Scope one confuses a binding with a candidate for it.

**Read-only Scope**:
A Scope that its Agent Session can read but not write. It is fixed when the Agent Session is
created, and only the Project Root can be one. A Fork keeps it. It refuses a Worktree, Git writes,
a Tour and a file Rewind. Under Bubblewrap and a per-session Sandbox the Scope is mounted read-only.
Under unrestricted mode and a Shared Sandbox it is best effort: the agent loses its file-writing
tools and Bash, and the UI says that this is not a boundary. A read-only Agent Session that creates
an Agent Session outside a Project gives it a Read-only Scope too. Human Shells are unchanged. See
ADR 0046.
_Avoid_: scopeless, sandbox

**Project**:
A directory its owner has opted into starting Agent Sessions from. A *candidate* Scope, not a Scope:
it exists before any Agent Session, outlives every one bound to it, and may have several at once.
Opted into rather than merely found — a repository Flow can see is a Candidate until it is
listed — and it need not be a repository at all, because someone chose it deliberately.
_Avoid_: scope, workspace, folder, repo

**Candidate**:
A repository Flow found beneath the Project Root that is not a Project yet. Offered only so
that opting in is a click rather than a typed path. Discovered, never configured, and never offered
as a Scope.
_Avoid_: project, suggestion, available project

**Workflow Schedule**:
A saved Workflow Definition ID, fixed typed inputs, opted-in Project, MCP selection, optional fresh
Worktree policy, recurrence and overlap limit. Enabling waits a full interval or until the next future
local daily time in its saved IANA timezone. Re-enabling resets the interval anchor, so pausing and
re-enabling shifts its timing; unrelated edits preserve it. Intervals measure elapsed time; daily
times skip gaps and choose the first fold occurrence. Startup admits only future due times, with no
catch-up even one second after a due time. Pausing or deleting affects only future admission.
_Avoid_: cron, timer, job

**Workflow Occurrence**:
One due time and immutable launch configuration, whether admitted, missed, capacity-skipped or failed
before execution. Each admitted occurrence retains the latest root and reachable called definitions.
Before scheduled effects, all agent steps in those definitions, including unreached branches, must
pass model and Effort catalog validation. A cold catalog permits a metadata-only Backend Session
probe, never an Agent Session, Presentation Transcript, Summary Model or paid inference. Definitions
without agent steps need no backend. The Session Host owns execution independently of Agent Sessions. Agent work, human input or
recovery attaches one Agent Session; successful code/MCP work needs none and requests no model summary.
Code/MCP retain their captured runtime isolation. Newly attached or Revived Backend Sessions use
current Settings: a change from Sandbox to none makes agent work unrestricted while code/MCP remain
in their captured Sandbox environment.
Terminal history lasts seven days after completion; active/input/recovery work does not expire.
Agent Session transcripts and Spend follow their own lifecycle, not occurrence history retention.
_Avoid_: Agent Session, job

**Workflow Execution**:
An independent execution slot owned by one Agent Session for manual work or one Workflow Occurrence
for scheduled work. Optional Agent Session association never relocates a scheduled checkpoint.
Retained definitions, nested invocations, attempts and explicit recovery rules apply to both owners.
_Avoid_: parent turn, Background Call

**Worktree**:
A Scope the Session Host made, by cutting a branch from a Project. Owned by the host rather than by
whoever asked for it. It is chosen before work starts, and is removed on Agent Session Reap or
sessionless occurrence history expiry only when clean and safe. Lazy Agent Session attachment adopts
the existing Scope, never creates another Worktree. Uncommitted work survives.
Unmerged branches survive Reaping; merged local branches may be removed with the Worktree.
_Avoid_: checkout, copy, clone, workspace — and note it is a *kind of* Scope, not an alternative to
one, so an Agent Session bound to a Worktree is bound for its whole life like any other.

**Project Root**:
The single directory Candidates are looked for beneath, and the one Flow reports itself as
open on. Configured, never discovered. It bounds what is suggested, not what a Project may be: a
Project outside it is named by its own path.
_Avoid_: workspace, workspace root, home, cwd

**Entry Document**:
The HTML document the Session Host serves for `/` and for every deep-linked Agent Session. Served
`no-store`, which is what lets every asset it names be cached forever. A build may embed none, in
which case that deployment serves no web client at all.
_Avoid_: shell, app shell, index, page

**Shell**:
A shell process serving an Agent Session, started in its Scope. Ephemeral: unlike a Backend Session
it is never Revived, and it does not survive a daemon restart. An Agent Session may own several, and
they exit when it is Settled, Ended or Reaped.
_Avoid_: terminal, pty, console, session — and note it is unrelated to the Entry Document, which
older prose also called a shell.

**Scrollback**:
The bounded ring of recent Shell output the Session Host keeps so a reattaching client sees a
populated screen. Lossy by design — it is not a Presentation Transcript, and it is never written to
disk.
_Avoid_: transcript, history, log, buffer

**Stack**:
An ordered list of branches on a trunk that `gh stack` registers in the repository of a Scope. The
registration is in the common Git directory, so all worktrees of a clone share it. Flow shows only
the Stack that `gh stack view` reports for the current branch. It does not infer a Stack from Pull
Request bases, from commit ancestry or from stacks on GitHub, and it does not show a Stack that is
registered only in another clone (ADR 0044). Each shown Stack permits every Stack action. To create
a Stack, the owner chooses a trunk and an ordered list of local branches that are not in another
Stack; the trunk cannot also be a branch of the Stack.
_Avoid_: inferred stack, stack graph, candidate

**Settings**:
Values the Session Host reads from its state root, governing every Agent Session on the machine
rather than one Scope. Read leniently and written strictly: a value it cannot use costs only its own
default on the way up, but one offered by a client is refused. Machine-wide is the fact most easily
got wrong from a browser window showing one Scope, and the Standing Authorisations are where getting
it wrong costs the most.

Filesystem isolation is a machine-wide policy in **Settings → General → Filesystem isolation**.
`filesystemIsolation?: "none" | "bubblewrap" | "sandbox"` is an optional persisted override:
`"bubblewrap"` or `"sandbox"` requires that enforcement, `"none"` selects unrestricted execution, and
omission selects the capability-dependent automatic default, which never selects sandbox. Stored
booleans load as `true` → `"bubblewrap"` and `false` → `"none"`. PUT `/api/config` accepts `null` to remove the override; omitting the key in a patch leaves
it unchanged. The initial real Linux Bubblewrap capability check chooses ON when supported and
UNRESTRICTED otherwise, including missing Bubblewrap or unavailable namespaces. That automatic
choice is latched for the Session Host's lifetime, not silently reconsidered after a failed launch.
Explicit enable fails closed and never downgrades to unrestricted execution.

The config view reports isolation status as `supported`, `enabled`, `automatic`, `checking` and
`reason`. General Settings shows the support reason and a clear unrestricted warning when off;
checking is not permission to launch unrestricted work. Changes affect new Backend Sessions
(including Revive), new Workflow Executions and new local stdio MCP clients; existing work retains
its policy. Agent Workflow Steps still inherit their owning Backend Session's boundary. Worker
process separation stays enabled in both modes; HTTP MCP and network authority are unchanged.

`worktrees.always` in **Settings → Projects → Worktrees** makes the web New Agent Session page start
every Agent Session in a Worktree and hides its choice. Forks and `session_create`
still choose for themselves.

`worktrees.updateSource` fast-forwards the Source Branch from its upstream in the Project before
any Worktree is cut, for Agent Sessions and scheduled Workflow Occurrences. If that fails, the
Worktree is cut from the local branch: an Agent Session gets a `warn` notice with git's message, and
a Workflow Occurrence gets a generic `warning`.

`setup.completed` records that Setup was finished or skipped. While it is absent, the web UI shows
Setup on each load. Closing Setup without Finish or Skip does not set it. **Settings → General →
Setup** opens Setup again and does not clear the value.
_Avoid_: config, preferences, options, profile

**Effort**:
How hard a model is asked to think on a turn. Declared per model rather than per Agent Session,
because not every model offers it.
_Avoid_: thinking, reasoning, budget, thinking level

**Capabilities**:
What a Backend Adapter can be asked to do, declared per Agent Session so clients hide controls
rather than break on them.
_Avoid_: features, flags, support
