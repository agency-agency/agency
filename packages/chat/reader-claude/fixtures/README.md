# reader-claude fixtures

No real transcript text is committed here (plan P3 §4 rule 6).

| File | What it is |
|---|---|
| `claude-api-error-2.1.321.jsonl` | Ovis's MIT fixture, byte for byte from `devswha/ovis` @ `741a7f1d` `server/fixtures/`: Claude Code 2.1.321 at an API rate limit (the answer record is the error, `isApiErrorMessage`). Licence: `third_party/ovis/LICENSE`. |
| `claude-model-2.1.311.jsonl` | Ovis's MIT fixture, byte for byte from the same commit: Claude Code 2.1.311 running `/model` and `/effort` (their `local_command` answers). |
| `claude-floor-worker-2.1.331.jsonl` | N4: a floor worker's one turn in the record shapes and with the usage numbers of a real haiku worker (Claude Code 2.1.331, `claude-haiku-5-5`, `tests/e2e/claude-worker.sh` on a private core, 26 Nov 04:4x): four responses of one record each (Bash, ToolSearch, `orchestrator_report`, a closing text), output tokens 145 + 91 + 98 + 70. Text, tool inputs, ids and paths are made up; only the record order, the stop reasons and the token counts are the recording's. |
| `golden/*.jsonl` | Eight scenarios made by `golden/gen.mjs` (made-up text, 2.1.33x shapes): an Edit then a failing Bash, a manual compact, a `/clear`, a prompt queued while working, an interrupted tool use, a Task subagent, an image block, an API error then a retry. `node golden/gen.mjs` rewrites them byte for byte; each has its projected page in `<name>.turns.json`, which `test/golden/golden.spec.ts` checks. |
| `synthetic/*.jsonl` | Hand-made records in Claude Code's 2.1.33x shapes with made-up text, one file per rule group: a basic turn, meta rows and `/clear`, prompts queued while working, notices, bash mode, stop marks, peer messages and task notifications, settings, compaction. |

The synthetic files were written by a throwaway generator and are now edited by hand. Every spec in `test/`
decodes them; `test/invariants.spec.ts` replays each one in random byte splits and resumes it from a checkpoint at
every line.
