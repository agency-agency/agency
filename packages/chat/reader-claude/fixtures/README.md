# reader-claude fixtures

No real transcript text is committed here (plan P3 §4 rule 6).

| File | What it is |
|---|---|
| `claude-api-error-2.1.321.jsonl` | Ovis's MIT fixture, byte for byte from `devswha/ovis` @ `741a7f1d` `server/fixtures/`: Claude Code 2.1.321 at an API rate limit (the answer record is the error, `isApiErrorMessage`). Licence: `third_party/ovis/LICENSE`. |
| `claude-model-2.1.311.jsonl` | Ovis's MIT fixture, byte for byte from the same commit: Claude Code 2.1.311 running `/model` and `/effort` (their `local_command` answers). |
| `synthetic/*.jsonl` | Hand-made records in Claude Code's 2.1.33x shapes with made-up text, one file per rule group: a basic turn, meta rows and `/clear`, prompts queued while working, notices, bash mode, stop marks, peer messages and task notifications, settings, compaction. |

The synthetic files were written by a throwaway generator and are now edited by hand. Every spec in `test/`
decodes them; `test/invariants.spec.ts` replays each one in random byte splits and resumes it from a checkpoint at
every line.
