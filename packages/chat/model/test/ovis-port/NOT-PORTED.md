# Ovis card and history cases not ported (Y13)

Donor: devswha/ovis @741a7f1d, `server/`. Each line names the donor file and case, then the reason.

## conversation-shared.test.ts

- "holds a file past 2^63 to its inode whether a stat gives it as a number, unsigned or signed (#4089)" : file identity (`readBound`, `checkBoundFile`) is not in chat-model, which is node-free; the Projector only takes a `historyBase` string. See GAPS.md item 4 for what the service has to do.
- "keeps two interleaved lookups' bindings of one path apart, through their awaits and a rejected one, and none after them" : the bound-read step runner (`boundSteps`) belongs to Ovis's transcript lookup; chat-model reads no file.

## conversation-history.test.ts

- "Pi variants normalize visible text, tool aliases and nested/string results consistently" : Pi/omp record parsing (`parseOmpTranscript`); that is a reader's job (reader-pi, Y1).
- "hidden Pi users never become page boundaries, including spaced JSON" : Pi `display: false` records; reader-level.
- the omp, omo and gjc variants of "clear invalidates held/cached cursors and metadata" : one journal-level port covers them; the `context_clear` record is reader-level.
- the torn half-line part of "clear invalidates ..." (a /clear record written without its closing brace keeps the history id) : line framing is the decoder's (decoder-base), not the projection's.
- the omo and gjc variants of "a thinking-level change between the metadata head and the newest page" : one port covers the rule.
- the "an answer" variant and the rewind half of "claude-transcript: the model and effort ... set past the metadata head stay ..." : the branch (parentUuid) a rewind leaves is reader-level.
- "claude-transcript: a setting every rewind left off the branch is not replayed past the metadata head, and a long answer's is" : rewound branches; reader-level.

## conversation-metadata.test.ts

- "recognizes collaboration-mode settings and explicit effort overrides" : Codex turn_context shapes; reader-codex.
- "reads omp's own model change, which names provider/id in one field" : omp record shape; reader-level.
- "names the provider an omp, omo, gjc or pi conversation runs at, by the rules of its model" : provider guessing from model names; not in chat-model.
- "takes the model and effort Claude's /model and /effort set, before the next answer" : parses Claude's recorded /model printouts (fixture claude-model-2.1.311.jsonl); reader-claude owns it (Y14/Y15 cover the reader).
- "reads the forms other Claude Code versions print, and keeps the old value for anything else" : the same printout parsing; reader-claude.
- "reads omp's usage shape, with no window to go by" : omp usage field names; reader-level.
- "reads pi's usage shape, which names the same fields omp does" : pi usage; reader-level.
- "adds up a pi request itself when it states no total" : pi usage; reader-level.
- "draws pi's ring against the window its own catalog states, and not against a guess" : pi model catalog on disk.
- "stats pi's catalog once per fold, not once per answer" : pi model catalog on disk.
- "reads pi's window from the pane's own agent dir, not the bridge's" : pi agent dir.
- the sidechain half of "leaves a subagent's mode ... out" : subagent records live in their own stream (`claude:<session>/agent-<id>`), so the main projection never sees them.
