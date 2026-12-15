# Agent Sessions can be imported from their backends' records

Builds on ADR 0001, ADR 0003 and ADR 0028.

People come to Flow with work already under way in Claude Code or pi. Before this change, the only
way to bring that work in was to describe it again in a new Agent Session. Each tool keeps its
conversations as JSONL files keyed by the directory it ran in: Claude Code under
`<config>/projects/<scope key>/`, pi under `<agent dir>/sessions/--<cwd>--/`. So Flow can read a
conversation, and a Revive can continue it.

**The Backend Adapter owns Import.** Only an adapter knows where its tool keeps records and what
they mean. So `AgentBackend` has three optional methods, as it has `fork` and `relocate`:
`listImports`, `readImport` (translate one conversation into Agent Events) and `copyImport` (copy
its Conversation Context into an Agent Session's own records, and answer the resume token). The
Session Host does the work that is the same for every backend: it makes the record, writes the
Presentation Transcript, marks a conversation already imported, and sets the Lifecycle. Commands
name the backend (`backend: "claude" | "pi"`), and default to the host's default backend. A backend
without these methods refuses Import.

**An import is one conversation, named by the user.** The `import` command takes a Scope and a
conversation id. The adapter reads that one file, and copies only that conversation for a continue
import. It never lists or reads another Scope's conversations, and never imports in bulk. This keeps
ADR 0028's rule that Flow "never bulk imports other Agent Sessions' records". The id must be a UUID
before it is used to find a file.

**Listing is per Scope.** `list_imports` lists the conversations a backend's tool recorded in one
Scope. An Agent Session is bound to its Scope for life (ADR 0013), so a conversation from another
directory could not be continued here anyway. The list marks a conversation that was already
imported, but still offers it, because the conversation may have continued in its tool since.

**There are two modes, and neither starts a Backend Session.**
- `continue` copies the conversation into the Agent Session's own records. For Claude, this is
  `importClaudeConversation`, the same narrow copy a legacy Revive makes: one UUID, its sidecars,
  no links, and no overwrite. For pi, it is the one session file, with its header `cwd` set to the
  Scope, and no overwrite. The copy happens at import time, so the Conversation Context matches the
  Presentation Transcript, even if the tool appends to its file later. The Agent Session is Dormant
  with the adapter's resume token. Its first message Revives it through the ordinary path
  (ADR 0003).
- `view` copies nothing but the transcript. The Agent Session is Ended: readable, never Revived and
  never Reaped.

**The Presentation Transcript is translated, not copied.** The Claude importer turns Claude Code records
into ordinary Agent Events with their original times. These include `user_message`, `turn_started`,
`message`, `thinking`, `tool_started`, `tool_ended`, `compacted`, `notice` and `turn_ended`. It drops
what a human never saw: request blobs, file-history snapshots, meta caveats, the compaction summary,
redacted reasoning and Subagent sidechains. It rebuilds slash commands and `!` shell commands as
typed, and shows their output as notices. A tool call with no recorded result is closed as an error,
so it does not spin forever. Prompt images become Attachments when Flow supports their media type.

**Only the human's words are shown as the human's.** A `user` record whose `origin.kind` is not
`human` is a background task finishing or another agent reporting back. It becomes a notice and
never starts a turn. A prompt typed while a turn ran is often recorded only as a `queued_command`
attachment, so the importer shows it from there as a steer, and skips the later `user` record that
delivers the same text. A queued command whose mode is not `prompt` is a task notification and is
skipped. The `[Request interrupted by user]` marker ends its turn as `aborted` instead of appearing
as typed text. A title the owner set with `/rename` (`custom-title`) wins over Claude Code's own.

**Subagents keep their cards.** An `Agent` or `Task` call gets the same `subagent` snapshots the live
adapter emits. A backgrounded one stays running after its launch receipt until its task notification
reports how it ended. One still open at the end of the file is closed as `aborted`.

**Listing only skims.** `list_imports` runs on the Session Host's one thread whenever the picker
opens, and a Scope's files can run to a hundred megabytes. It reads files asynchronously and parses
only the lines that can change the listing: human prompts, queued commands and titles. The file's
last timestamp gives the time the conversation last moved.

**Claude Code records are read in file order.** Claude Code rebuilds a conversation by walking `parentUuid` from
the leaf. But the results of parallel tool calls hang off sibling branches, and a walk drops them. So
the importer reads the file in order and skips duplicate records. An abandoned rewind branch can then
appear in the transcript. That is a smaller error than a tool call with no result.

**A pi transcript shows only the active branch.** A pi session file is a tree, and `/tree` or a fork
leaves old branches in it. The importer walks `parentId` back from the last entry, which is the
conversation pi resumes on `continue`. Pi keeps a tool call and its result on one branch, so the
walk loses nothing. The importer parses the file itself, because the SDK's `SessionManager.open` and
`list` make directories and can rewrite the file. User, assistant and tool-result messages become
turns, messages, thinking and tool calls; a `compaction` entry becomes `compacted`; `!` commands and
displayed custom messages become notices.

**An import opens with no Capabilities.** The transcript opens with `session_started`, as every
transcript does, but its model list is empty: no Backend Session has served it yet. `create` never
returns an Agent Session without models, so an empty list on a stopped Agent Session can only mean
an import. The web composer lets such a Dormant session be sent to, since sending Revives it. On the
first Revive, the host writes `capabilities_changed` unless the adapter has already done so.

**The meta keeps the original id.** The meta records `imported: { conversationId }` apart from
`resumeToken`. The token moves when the backend forks the conversation, but `imported` keeps naming
the original. The backend is the Agent Session's own `backendName`.

In the web client, Import is a collapsed section beneath the Chat composer, not a tab of its own:
an import is another way to start a chat. It lists the conversations for the backend chosen on the
page, and shows only when it finds at least one. `flow import --backend B` does the same in the
terminal.
