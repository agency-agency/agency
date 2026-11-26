# Ovis Claude rule cases not ported (Y15)

Donor: devswha/ovis @741a7f1d, `server/`. Each line names the donor case, then the reason.

## claude-command-history.test.ts

Ovis's `commandHistory` / `waitCommandHistory` / `watchCommandHistory` is a shared, budgeted reader of the parent
transcript that answers "which background commands ended" for its command tracker. factory-floor has no such reader:
the follower feeds the one decoder, and an end is a `notice` event of kind `task-notification` in the journal. The
six cases about which rows count as an end are ported; the rest test the donor reader's own I/O and scheduling, which
no factory-floor export expresses:

- "reuses complete all-ID coverage for newly discovered IDs and scans only appends" : the reader's per-ID coverage cache.
- "invalidates completion authority on replacement, truncation and same-size rewrites" : file identity checks of the donor reader (the follower's own rewrite handling is chat-model's, C1).
- "invalidates completion authority on a same-size rewrite within the timestamp tick of the check" : the same, for mtime ticks.
- "times the recheck within a version's tick for a watch taken again after the last one let go" : recheck timers.
- "tells the ends whose lines it reads again within a tick, past the most it reads at once, and all to a request it checked for" : re-read budget.
- "shares one recheck within a version's tick among the requests that wait, reading only the lines of its ends" : request sharing.
- "reads the lines of ends close together at once" : read coalescing.
- "rechecks a version whose mtime is far ahead of the clock within the check interval" : clock skew of the recheck.
- "reads again no more than its budget of bytes, the gaps between lines read at once too" : re-read budget.
- "forgets every end once any byte it read is rewritten, though the transcript only grew" : rewrite detection.
- "tells no end it read before a rewrite that also grew the transcript until those bytes are checked again" : rewrite detection.
- "tells no end of a line once %s is rewritten" (both rows) : rewrite detection.
- "follows a transcript replaced while a request waits, within the same deadline" : request deadlines.
- "answers a waiting request when a read fails, and tries again after a backoff while watched" : read backoff.
- "evicts the least recently used read, never a watched one" : the reader's LRU.
- "lets a small session finish before a large one, a slice each in turn" : slice scheduling.
- "drops every read and timer once the last server lets go" : reader lifetime.
- "backs off a read the reader is too busy for without counting it a failure of the transcript" : reader load shedding.
- "keeps the chunks it read and checked when a read gives up on its stat after a chunk" : stat races.
- "lets the event loop run while a slice waits for the disk" : slice scheduling.
- "queues a session asked for while its slice reads only once" : request queue.
- "keeps what it read when a slice's stat is older than one a poll took while the slice waited" : stat races.
- "starts over on a transcript cut short in place while a slice reads it" : truncation during a slice.
- "reads on by whole chunks when every read outlasts a slice, as on slow storage" : slice scheduling.
- "takes in the rest of a window a slice ended in without reading it again" : read windows.
- "starts over on a transcript rewritten and grown while it reads a window ahead" : read windows.
- "lets a small session have its turn after each slow read of a large one" : fairness.
- "keeps a transcript open across turns while no other session waits" : file leases.
- "lets go of a transcript it keeps open at the end of the turn another session is asked for in" : file leases.
- "lets go of a transcript it keeps open well before the read's deadline" : file leases.
- "lets go of a transcript it keeps open at the end of the turn another reader waits for it in" : file leases.
- "lets go of a transcript it keeps open at the end of a turn that told a watcher of an end" : file leases.
- "reads on in the same lease when the session it reads is asked for again" : file leases.
- "gives each turn of a transcript it keeps open a slice of its own" : slice scheduling.
- "holds the event loop no longer than a slice and the call that ended it when it reads on the event loop" : event-loop timing (Linux only in the donor).
- "reads one slice for a request nobody watches or waits for" : slice scheduling.
- "reads on in one lease for a tracker's watch after it hears the first end" : file leases.
- "lets go of a transcript it keeps open at the end of the turn it started over in" : file leases.
- "reads another transcript while one transcript's read is stuck on its disk" : stuck reads.
- "reads no other session beside a transcript it keeps open that takes its turns, however long it reads" : fairness.
- "starts no more slices beside stuck ones than the reader has room for" : stuck reads.
- "gives up a read stuck in flight once the last server lets go" : reader lifetime.
- "waits out another reader's lease of the transcript, however long, and counts its own time from its lease" : file leases.
- "gives up the wait for the lease of a read let go of meanwhile, and never opens the transcript for it" : file leases.
- "drops a window read across a start over that a request made while the window waited for the disk" : read windows.
- "reads another transcript while one on a network filesystem is stuck in its native read" : stuck native reads.

## claude-incremental.test.ts

- "keeps the first line's own indentation, a report that opens with code" : needs the hand-back reader that strips the frame and dedents the report, which C2 left out (GAPS.md item 4); with no reader there is no report text to compare.
- Ovis's `parser.snapshot(nextLine)` preview: chat-model has no preview call. The port checks the nearest thing, that a record fed torn (its first half) changes no turn, after every record.
- the `noticed` and `subagents` maps the caller owns: factory-floor's decoder holds its own dedup state and checkpoints it, so there is no caller-owned state to protect. The cases are ported without those assertions.
