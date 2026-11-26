# Gaps found by the reader invariants (Y17)

1. **grok's compaction records are unknown kinds** (`reader-grok: native-replay.jsonl: no unknown record kind`, an
   `it.fails`). Ovis's native-replay capture holds one `compaction_checkpoint` and one `auto_compact_completed`
   update; reader-grok counts both as unknown and maps neither, as its own `NOT-PORTED.md` says. The page shows no
   compaction for a grok session. For the Y4 owner: map them to `compaction/summary` and `compaction/end`, or mark
   them skipped on purpose, and then this case passes.

Every other fixture of reader-claude (11), reader-codex (1), reader-dsh (3) and reader-grok (2), and the synthetic pi
and opencode transcripts, hold all four invariants. reader-agy is not on main and is not covered.
