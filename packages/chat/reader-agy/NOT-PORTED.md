# reader-agy: what Ovis does for agy that this decoder does not

Ovis `server/agy.ts`, `server/agy-store.ts` and their specs at `devswha/ovis@741a7f1d` (MIT). This package ports
`parseAgyTranscript`'s step rules, `agyEnvelope`, the trailing settings block and `stepModel` into a journal decoder
(`src/decoder.ts`). The rest stays in Ovis, for the reasons below.

| Ovis | What it does | Here |
|---|---|---|
| SQLite snapshot catalog (`agyCatalog`, `readAgyDatabase`, `sqlite-snapshot.ts`, `AGY_CATALOG_BYTES`) | copies the session's `conversations/<id>.db` and its WAL, reads which step indices are live, and keeps only those steps | not ported. The decoder reads the ledger alone. A step the catalog has dropped (an idle rewind) is still decoded. |
| Rewinds (`agyReduce` retired steps, `step_index` regressions popping earlier steps, a new `revision`) | hides rewound steps and changes the history id so the page reloads | not ported. A repeated `step_index` is decoded again with ids suffixed `@<line>` so they stay unique, and counted in `stats.extra['step-index-rewind']`. Nothing earlier is retracted. A later binding that watches the catalog could answer with a journal `replace`. |
| Pending steps (`agyPendingSteps`, step type 132 status 9, `dialogs/agy-record.ts`) | tool calls that wait for the user, read from the database for the approval cards | not ported. Approvals belong to the approvals package. |
| Tool output refs (`outputRef`, `agyToolOutput`, `trimOutput` with an `agy:` ref) | a long GENERIC output is cut at 4000 characters, and the whole output can be fetched later by its ref | not ported. The tool/result carries the whole text, and the shared projection trims it. |
| Skill chips (`agyInvokedSkills`, `skillDocument` on `read_file`) | a `/skill` prompt and a read of a skill file show a skill part | not ported. The prompt text drops the expanded metadata as Ovis does, but no skill part is made. |
| Store binding (`agy-store.ts`: presence locks, the Windows Restart Manager scan and backoff, `resolveAgyStore`, `agyFreshSession`, the pane's process identity checks) | finds which ledger a pane's agy holds | not ported. `locate()` returns undefined; binding is a later task. `detect()` reads the probe's argv0 basename or app word (Ovis matched herdr's process name, `agy` only, so a full path did not match there). |
| Activity (`activity` working or idle per step, `AgyProjection.activity`) | the card status from the last planner step | not ported as a field. A tool-free answer journals turn/end `completed`, and the chat status comes from OSC 7501 (status package). |
| Ledger scan guards (`MAX_ENTRIES`, `MAX_LINE`, `SCAN_BYTES`, prefix hash, realpath and inode checks, `AgyUnavailable`) | refuses a ledger that is too big, rewritten in place or not well formed | not ported. A line that is not JSON, or has no numeric `step_index` or string `type`, counts as one malformed record and decoding goes on. |
| Card shaping (`appendAssistant`, `end_ts` while idle or woken, "Tool output · Step N" parts) | merges steps into Ovis cards | the shared projection (`chat-model` `project.ts`) draws cards from the journal. An unpaired result shows as a tool part summarised "an earlier call", not as "Tool output". |

## Decisions where the journal differs from Ovis's cards

- **Wake.** Ovis set `woken` on a SYSTEM_MESSAGE after an idle answer and opened its new card at the next planner
  step. Here the SYSTEM_MESSAGE opens a turn at once: turn/start with origin `task-notification`, then a user/message
  that carries the notice text without its `<SYSTEM_MESSAGE>` tag. A GENERIC between the wake and the next planner step
  is an unpaired result of the woken turn. In Ovis it stayed in the earlier reply.
- **Late results.** A GENERIC after an idle answer with no wake is an unpaired tool/result of the ended turn. Ovis
  appended it to that reply without moving its end.
- **Unpaired results** are tool/results with call id `${step_index}:out`, counted in `stats.toolResults` and
  `stats.orphanResults` (and, when they come from a batch, in `stats.extra['unpaired-in-batch']`). An empty unpaired
  GENERIC is skipped, as Ovis skips it. An empty paired GENERIC is a tool/result with no content, so its call settles.
- **Batches wait.** Pairing needs the whole batch, so the held GENERIC steps are journalled when the next DONE step
  that is not GENERIC arrives, or at `finish()`. While agy runs the calls, a follower sees the tool calls before their
  results. The batch is plain JSON in the checkpoint (`state.batch`).
- **Turn without a prompt.** A planner step before any prompt, or after an idle answer with no wake, opens a turn with
  origin `unknown`. Ovis appended it to the previous reply.
- **Model.** assistant/message `model` is the effective model as Ovis's metadata names it: the settings block's display
  name while the planner id normalises to it, else the planner id without its effort suffix. settings/change `model` and
  `reasoning_effort` are journalled only when the effective value changes. A cleared effort is journalled as `null`.
- **Tool input** keeps the recorded args and adds the keys the shared `toolSummary` reads: `command` from `CommandLine`,
  and `file_path` from `Path`, `AbsolutePath` or `TargetFile`. Ovis mapped these for the summary only.
