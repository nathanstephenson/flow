# An idle Agent Session becomes Dormant after a timeout

Amends ADR 0003: Dormant is no longer only the result of a restart or a failure.

A Live Agent Session holds a worker, its agent process and, in Sandbox mode, a supervisor: about
150 MB, for as long as the Session Host runs. Many Agent Sessions wait on their owner for days.
The Session Host now stops the Backend Session of one that has Rested for the Idle Timeout. The next
message Revives it (ADR 0003). The default is 4 hours, and `never` turns it off.

- **A Sandbox that serves one Agent Session is spared by default.** To stop its work removes the VM,
  with everything installed outside the Scope. Flow does not delete state on a timer that its owner
  did not choose (ADR 0006). A timeout that is set applies to every isolation mode. The Shared
  Sandbox stays when one of its Agent Sessions stops, so the default applies there.
- **Only at rest.** A turn, queued message, Subagent, Background Call, Enquiry, Permission Prompt,
  occupied Workflow slot, open Shell or Git operation keeps the Agent Session Live. So does a wake-up
  that the backend scheduled for itself, because its timer is in the agent process. Claude Code
  reports these to its Stop hook. An Agent Session with messages but no resume token also stays Live,
  because a Revive would lose its Conversation Context.
- **Commands wait for the stop.** Flow refuses commands in a Scope while a Backend Session there
  stops. Nobody asked for this stop, so commands wait for it instead.
- **It is not an outcome.** It raises no Attention and does not change Resting.

A process that the agent detached from its tool call is not visible to Flow, and stops with the
Backend Session, as it does on Settle.
