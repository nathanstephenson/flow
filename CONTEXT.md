# Flow

Flow lets an engineer run and watch coding-agent sessions from a terminal or browser across agent SDKs.

## Language

### Sessions and records

**Agent Session**: The durable unit of work, bound to a Scope and owning a Presentation Transcript. Survives a Session Host restart as Dormant.
_Avoid_: session, run, job

**Parent Agent Session**: An Agent Session that has one or more Child Agent Sessions. Its Children and their descendants make one tree of at most three levels.
_Avoid_: owner, root session, orchestrator

**Child Agent Session**: An Agent Session placed under one Parent Agent Session. It is a full Agent Session: it can have its own Scope or Worktree, it gets full instructions, and a human can talk to it. It can be in a different Project from its Parent. Not a Subagent.
_Avoid_: child session, sub-session, Subagent

**Backend Session**: The execution boundary serving an Agent Session, owning its Conversation Context, Subagents and Background Calls. Several may serve one Agent Session over its life.
_Avoid_: session, process, connection

**Presentation Transcript**: The append-only record of what a human saw; never compacted.
_Avoid_: history, log, messages

**Conversation Context**: What the model can currently see, owned and compacted by the backend.
_Avoid_: history, transcript, memory

**Spend**: Cumulative billing for an Agent Session across models, including Subagents and Workflow Executions; not Conversation Context occupancy. Summary Model naming and commit and Pull Request text are excluded. A Fork's Spend counts only its own work.
_Avoid_: usage, cost, tokens, context

**Plan Limit**: A subscription's share of model use in a rolling window, as a Backend Adapter reports it. Not Spend.
_Avoid_: quota, rate limit

**Spend Ledger**: The durable record of all billed model use on the Session Host, by Spend Source and model. It outlives Reaping.
_Avoid_: usage log, cost history

**Spend Source**: What a Spend Ledger entry paid for: Agent Session, Workflow Execution, Summary Model naming, commit and Pull Request text, Pull Request Tour or Workflow Builder.
_Avoid_: category, kind

**Subagent**: Delegated work with its own conversation, owned by a Backend Session and identified by its spawning tool call or Workflow Step attempt, not its name. Backgrounded work can outlive a turn, but not the Backend Session, and does not occupy the Agent Session. Work started by backgrounded work is backgrounded too.
_Avoid_: task, sidechain, agent

**Background Call**: A tool call continuing past its turn, owned by its Backend Session and identified by the call. Unlike a Subagent, it has no conversation; it does not occupy the Agent Session.
_Avoid_: background task, async tool, Subagent

**Todo List**: The agent's own checklist for an Agent Session's work, as reported by the Backend Adapter. Each item is pending, in progress or completed. Each report replaces the whole list. Subagents' lists are not included. Not a Plan Limit or plan mode.
_Avoid_: plan, tasks, todos

**Session Host**: The daemon owning Agent Sessions, scheduled work and the Steering Queue.
_Avoid_: server, manager, supervisor

**Backend Adapter**: The translation of an agent SDK into Agent Events and session commands.
_Avoid_: driver, provider, runtime, plugin

**Workflow Definition**: A saved graph of typed Workflow Steps, copied when a Workflow Execution starts.
_Avoid_: script, pipeline

**Workflow Execution**: Work owned by an Agent Session or a scheduled Workflow Occurrence, with a retained Workflow Definition and an independent execution slot. Scheduled work acquires an Agent Session only for agent work, human input or recovery. Its requests do not occupy the parent turn.
_Avoid_: parent turn, Background Call

**Workflow Schedule**: A saved recurrence and launch configuration for a Workflow Definition, admitted while the Session Host runs.
_Avoid_: cron, timer, job

**Workflow Occurrence**: One due time of a Workflow Schedule, retaining its launch configuration and outcome independently of any Agent Session.
_Avoid_: Agent Session, job

**Workflow Invocation**: One awaited call of a Workflow Definition, owned by a calling Workflow Step within its Workflow Execution. It has its own inputs, attempts, results and recovery checkpoint.
_Avoid_: child Agent Session, detached execution

**Workflow Step**: One typed operation in a Workflow Definition. Each attempt owns its work until it stops.
_Avoid_: turn, node

**Workflow Loop**: A group of Workflow Steps that repeats until a check selects an exit, subject to a maximum number of tries. The first pass counts as a try; nested loops have separate limits.
_Avoid_: retry, loop step

### Human interaction

**Attachment**: A file added to a message, stored with its Presentation Transcript and carried into Conversation Context. Only images are supported today; output markdown images, Shown Images and Artifacts are distinct.
_Avoid_: upload, blob, paste, image

**Shown Image**: An image the agent shows the human through a tool call, copied from its Scope and stored beside the Presentation Transcript. It is not an Attachment or an Artifact and is not added to the Conversation Context.
_Avoid_: attachment, sent image, output image, screenshot

**Artifact**: An interactive HTML document the agent shows the human through a tool call. It is copied from the Scope with the assets it references, stored beside the Presentation Transcript, and revised under a stable id. It is not a Shown Image or an Attachment, and it is not added to the Conversation Context.
_Avoid_: document, page, report, canvas

**Artifact Revision**: One frozen copy of an Artifact, from one `show_artifact` call.
_Avoid_: version, draft, snapshot

**Artifact Kit**: Flow's theme, Tailwind and Flow's own UI components, added to an Artifact that asks for them. The agent can use the classes alone in plain HTML or also render the components.
_Avoid_: design system, component library, template

**Artifact Comment**: A human or agent remark on an Artifact, anchored to a text selection or an element of a revision, or left general. Comments are threaded and can be resolved; they are mutable and are not part of the Presentation Transcript.
_Avoid_: annotation, note, review

**Draft**: Unsent message text and Attachments held only in the browser, per Agent Session or for one not yet created. Not a Steering Queue entry or a selected Scope.
_Avoid_: composer state, buffer, autosave, pending message

**Dictation**: Speech that becomes Draft text before it is sent, by the browser or by the Session Host. It is not an Attachment and is not stored.
_Avoid_: voice input, speech mode, transcription

**Steering Queue**: Sent messages held by the Session Host until the current turn ends.
_Avoid_: inbox, buffer, backlog

**Command**: A named composer operation performed by Flow, not a model prompt or tool. It occupies the Agent Session but is not a user turn in the Presentation Transcript.
_Avoid_: slash command, action, tool

**Skill**: A named prompt expanded by the backend at the start of a message. Unlike a Command, it enters both records as an ordinary user turn.
_Avoid_: command, prompt template, macro

**Tour**: A read-only, markdown walk through a branch's committed changes, started from the Git pane or the Pull Requests page. For a branch without a Pull Request, a Subagent writes it from the Git pane on the Agent Session's Backend Session, and its Spend counts on the Agent Session. A branch with a Pull Request has only the Pull Request Tour, which the Git pane and the Pull Requests page share: a Backend Session of the Session Host writes it from a read-only copy of the Pull Request head, and its Spend is a Pull Request Tour. Unlike a Command, it does not occupy the Agent Session and does not enter the Presentation Transcript. The Session Host keeps only the latest Tour per Agent Session and per Pull Request, in memory.
_Avoid_: review, summary, walkthrough

**Diff Excerpt**: The hunks a Tour or an agent message shows for one file and line range that it names. The Session Host reads them from git; the model does not write diff text. A Tour reads the branch's committed changes at its head. A message reads the uncommitted changes when the file has them, else the branch's committed changes, when the message is complete. A Diff Excerpt is outdated when the current diff no longer contains its hunks unchanged.
_Avoid_: snippet, diff block

**Enquiry**: A tool call asking the human one to four Questions, answered once as a whole within its turn. It requests input, not authorisation. Only an Enquiry from the parent turn occupies the Agent Session.
_Avoid_: prompt, dialog, poll, permission

**Question**: One part of an Enquiry, with a header, selection mode and two to four Options. An **Option** has a label and description; an **Answer** contains selected labels or the human's own words.
_Avoid_: choice, poll, option for a whole Question

**Permission Prompt**: A tool call awaiting authorisation within its owning turn. Only a prompt from the parent turn occupies the Agent Session. The human allows it, refuses it, or grants Standing Authorisation.
_Avoid_: approval, confirmation, gate, enquiry

**Standing Authorisation**: A machine-wide tool grant held in Settings, applied when a Backend Session opens. It covers the tool, not particular arguments, and is distinct from adapter pre-approval.
_Avoid_: permission, allowlist, trust

### Lifecycle and activity

**Lifecycle**: Stored Agent Session state: Live, Dormant, Settled or Ended. Live activity is derived: Idle, Running or Awaiting.
_Avoid_: state, phase, mode

**Live**: An Agent Session with a Backend Session attached; reports its activity rather than Live as its status.
_Avoid_: active, open, running

**Idle**: Live activity with no turn in flight. Backgrounded Subagents or Background Calls may still be working.
_Avoid_: ready, waiting, dormant

**Running**: Live activity with the model holding the turn, not merely background work in progress.
_Avoid_: busy, working, thinking

**Awaiting**: Live activity with a turn held open on an Enquiry or Permission Prompt. Unlike Idle, it occupies the Agent Session.
_Avoid_: blocked, paused, idle

**Resting**: The time an Agent Session last became Idle, used to order rows within a Band. Streaming and Awaiting do not update it.
_Avoid_: last activity, updated, touched

**Band**: Rail ordering tier beneath attention: working, Idle, Dormant, then Settled and Ended together. Working includes Idle Agent Sessions with background work or a running full Workflow Execution.
_Avoid_: group, tier, section, bucket

**Attention**: Durable machine-wide inbox state, separate from activity and Lifecycle. Needs input contains unresolved Enquiries and Permission Prompts; Unread contains qualifying unseen outcomes. An acknowledgement names the version actually observed so a delayed client cannot consume newer output. The rail orders Needs input, Unread, then the existing Bands.
_Avoid_: activity, occupancy, per-client read state

**Needs you**: Rail section that holds every Agent Session with Attention: Needs input first, then Unread.
_Avoid_: inbox, attention section

**Notification**: Browser alert for a new Attention raise. Shows the response when a turn completes, or "Input needed" with the question or tool. Shown only while the Flow tab is hidden, and only in a browser where the user turned it on.

**Dormant**: No Backend Session is running; the Presentation Transcript is readable and the Agent Session can be Revived.
_Avoid_: idle, stopped, dead

**Idle Timeout**: How long an Agent Session can Rest with no work in progress before the Session Host makes it Dormant. By default it spares an Agent Session with a Sandbox of its own.
_Avoid_: expiry, retention, sleep

**Settled**: Declared done by its owner, with no Backend Session running. Remains readable and can be Revived, but is eligible for Reaping. To settle an Agent Session also settles all of its descendants.
_Avoid_: closed, archived, ended

**Reap**: Delete a Settled Agent Session and its Presentation Transcript after its retention window.
_Avoid_: cleanup, purge, expire

**Revive**: Attach a fresh Backend Session to a Dormant Agent Session, continuing its Presentation Transcript; also un-settles a Settled Agent Session.
_Avoid_: resume, restart, reconnect

**Rewind**: Return an Agent Session's Conversation Context, and optionally its Scope's files, to just before one of its user messages. The Presentation Transcript records it and keeps the rewound entries.
_Avoid_: undo, revert, reset

**Fork**: A new Agent Session started from just before a user message of another Agent Session, with a copy of that session's Presentation Transcript up to that point. The source session does not change.
_Avoid_: branch, clone, copy

**Ended**: Deliberately disposed of, with no Backend Session running. Its Presentation Transcript remains readable, but it cannot be Revived and is never Reaped.
_Avoid_: closed, deleted, settled

**Import**: Create an Agent Session from one conversation that the tool behind a Backend Adapter (Claude Code or pi) recorded in its Scope (ADR 0047). A continue import copies that conversation's Conversation Context and starts Dormant. A view import brings only the Presentation Transcript and starts Ended. Neither starts a Backend Session.
_Avoid_: migrate, sync, adopt

### Directories and shells

**Scope**: The working directory an Agent Session is bound to; under a restricted Isolation Mode, local model work may write there and in private execution state, not elsewhere on the host. In Sandbox mode it is mounted at the same path in the Agent Session's Sandbox. In unrestricted mode it is only a working directory, not a filesystem boundary. If the Scope folder no longer exists, a stopped Agent Session can relocate to a new folder (ADR 0036). A Scope can be a Read-only Scope.
_Avoid_: workspace, project, repo

**Read-only Scope**: A Scope that its Agent Session can read but not write, fixed when the Agent Session is created. Only the Project Root can be one. A Fork keeps it. Under Bubblewrap and a per-session Sandbox it is enforced; elsewhere it is best effort, not a boundary (ADR 0046).
_Avoid_: scopeless, sandbox

**Project**: A directory its owner has opted into as a candidate Scope, independent of any Agent Session.
_Avoid_: scope, workspace, repo

**Candidate**: A discovered repository beneath the Project Root that is not yet a Project or offered as a Scope.
_Avoid_: project, suggestion

**Worktree**: A Scope created and owned by the Session Host from a Project for an Agent Session or scheduled Workflow Occurrence. Removed only when safe; scheduled work can transfer its existing Worktree to an Agent Session.
_Avoid_: checkout, clone, workspace

**Project Root**: The configured directory beneath which Candidates are discovered; does not restrict Project locations.
_Avoid_: workspace root, home, cwd

**Entry Document**: The HTML document served for the web client's root and deep links.
_Avoid_: shell, app shell, index

**Shell**: An ephemeral shell process serving an Agent Session in its Scope, inside the Sandbox in Sandbox mode; never Revived.
_Avoid_: terminal, pty, console, session

**Scrollback**: Bounded recent Shell output retained for reconnecting clients; lossy and never written to disk.
_Avoid_: transcript, history, log

### Git

**Pull Request**: A GitHub pull request into the base repository of a Project. The Pull Request of a Scope is the one from its branch, in the repository that the branch pushes to, into the Base Branch. The base repository is that repository, or its parent when it is a fork.
_Avoid_: merge request, review, change

**Review**: A verdict submitted on a Pull Request: Approve, Request changes or Comment.
_Avoid_: Tour, approval, check

**Pending Review**: The viewer's Review on GitHub that is not submitted yet. Line comments go into it. Only the viewer sees them until a Review submits it; Discard deletes it.
_Avoid_: draft review, Draft

**Base Branch**: The branch a Pull Request merges into: the parent branch when the branch is in a Stack, otherwise the default branch of the base repository.
_Avoid_: target branch, trunk, upstream

**Source Branch**: The Project branch a Worktree is cut from.
_Avoid_: base branch, main worktree

**Stack**: An ordered list of branches on a trunk, registered in the repository of a Scope. Each branch builds on the branch below it, and the lowest branch builds on the trunk. The branch below is the Base Branch of its Pull Request. A chain of Pull Request bases or of commits that is not registered is not a Stack.
_Avoid_: inferred stack, stack graph, candidate

**Git State**: The summary of a Scope that the Session Host holds and shows with each Agent Session in it: changed files, commits ahead of and behind the upstream, and the status of its Pull Request. It is derived again when needed. It is not stored and is not part of the Presentation Transcript.
_Avoid_: git status, branch state, repository state

### Settings and models

**Settings**: Session Host values governing all Agent Sessions on the machine, not one Scope.
_Avoid_: config, preferences, profile

**Setup**: The stepped first-run walk-through of the key Settings, shown until it is finished or skipped.
_Avoid_: onboarding, wizard

**Isolation Mode**: The machine-wide filesystem policy for new work: none (unrestricted), Bubblewrap, or Sandbox. Automatic selection never chooses Sandbox.
_Avoid_: isolation on/off, enabled

**Sandbox**: The Docker Sandboxes (sbx) microVM serving an Agent Session or scheduled Workflow Execution in Sandbox mode, or shared work when it is the Shared Sandbox. Its Backend Sessions, MCP clients and Workflow code run in it. Never restarted: a per-session Sandbox is removed when its owned work stops, and replaced on Revive.
_Avoid_: container, VM (alone)

**Sandbox Sharing**: The setting that selects one Sandbox for each Agent Session, or one Shared Sandbox for all of them.
_Avoid_: VM reuse, pooling

**Shared Sandbox**: The one Sandbox that serves all Agent Sessions in Sandbox mode when Sandbox Sharing is shared. It lives while the Session Host runs. It accepts only Scopes under the Project Root, a Worktree or a Workflow builder.
_Avoid_: global VM, pool

**Sandbox Provider**: The file naming the sbx commands, guest paths and an optional host Claude path that Flow uses to create, run in and remove Sandboxes. Read once at Session Host startup.
_Avoid_: harness (the harness only supplies a base environment)

**MCP Connection**: A machine-wide definition of an external tool service. Selected for an Agent Session and inherited by its Subagents and Workflow Steps. Its identity survives edits.
_Avoid_: Provider, extension, plugin

**Provider**: An inference endpoint serving models through a Backend Adapter, not an agent harness.
_Avoid_: backend, adapter, vendor

**Default Backend**: Machine-wide Backend Adapter choice for new Agent Sessions when none is specified.
_Avoid_: default provider, preferred harness

**Default Model**: Per-Backend Adapter model choice for new Agent Sessions when none is specified; never reapplied on Revive.
_Avoid_: preferred model, fallback model

**Default Effort**: Per-Backend Adapter Effort choice for new Agent Sessions when none is specified; never reapplied on Revive or inherited by a Summary Model.
_Avoid_: default thinking, reasoning budget

**Summary Model**: Per-Backend Adapter model used to name Agent Sessions and suggest editable commit and Pull Request text through a throwaway Backend Session, outside their Spend.
_Avoid_: naming model, title model, small model

**Tour Model**: Per-Backend Adapter model and Effort used to write a Tour. When none is set, the Tour uses the Agent Session's current model and Effort, or the Default Model of the Default Backend for a Pull Request Tour.
_Avoid_: review model

**Effort**: How hard a model is asked to think, with available levels declared per model.
_Avoid_: thinking, reasoning, budget

**Capabilities**: What a Backend Adapter can do for an Agent Session, used by clients to expose supported controls.
_Avoid_: features, flags, support
