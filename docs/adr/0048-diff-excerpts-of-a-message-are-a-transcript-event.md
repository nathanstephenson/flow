# The Diff Excerpts of a message are a transcript event

Builds on ADR 0001. Differs from ADR 0043 on purpose.

When an agent message is complete and has `flow-diff` references, the Session Host reads the diffs
and appends one `diff_excerpts` Agent Event to the Presentation Transcript. A Workflow appends the
same event to its activity log. The event records what the human saw when the message arrived.

ADR 0043 keeps Git State out of the transcript because it changes after each tool call and has no
end. A Diff Excerpt is different: it is read once for each message, it is small, and it must stay the
same after a later edit or commit, so that the reader can see that the current diff is not the same
(the outdated note). Replay, Revive, Rewind and Fork then keep it without new code.

## Considered options

- **Add the excerpts to the final `message` event.** The host would hold the event until git
  answers, in the path that also orders `turn_ended`.
- **Read the diff when the client shows the message.** The excerpt would change after each edit, and
  an old message would show a diff that it did not describe.
