# An index stands in for a transcript at load

At start, the Session Host read every Presentation Transcript in full and kept all events in memory.
It listened only after that, so start time and memory grew with the history. Most Agent Sessions are
at rest and nobody opens them.

Each Agent Session directory can now hold `index.json`: the few facts that `SessionHost.load` derives
from the transcript (event count, last event type, backend epoch, output preview, branch,
Capabilities, Spend, Workflow Spend). With a usable index, load does not read the transcript. The events are read on
first use.

The index is derived. The transcript stays the only record (ADR 0001), and an index can be deleted
at any time.

- **Validity.** The index holds a version, and the size and modification time of the transcript it
  was made from. If any of them differs, or the file is missing or damaged, load reads the transcript
  in full. Increase the version when a fact or its derivation changes. A copy that does not keep file
  times costs one slow load.
- **Only at rest.** An index is not written while a turn, Subagent, Background Call, Enquiry or
  Permission Prompt is open. Load also reads in full when it must append an event. So closing a torn
  turn always works from the events.
- **When it is written.** After a full read at load, and at shutdown. Appends do not touch it. A
  crash costs a full read of the Agent Sessions that changed since the last start.
- **Damaged transcripts are never indexed.** After a torn line, the events in memory and in the file
  can differ. These transcripts are read in full on every load, as before.
- **The Spend Ledger backfill** (ADR 0043) needs all events and ignores the index.

A read on first use must return the number of events that the index promised. If it does not, the
request fails and the next one tries again. An empty transcript would hide the problem and give new
events the wrong sequence numbers.

Events stay in memory after first use. Releasing them again needs care with the presentation cache
(ADR 0029) and with code that holds a log, and is not part of this decision.
